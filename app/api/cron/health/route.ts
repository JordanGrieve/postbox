import { setTimeout } from "node:timers/promises";
import * as Sentry from "@sentry/nextjs";
import { json } from "@/lib/http";
import { authorizeCronRequest, CRON_SECRET_ENV } from "@/lib/campaign-cron";
import { withCronMonitor } from "@/lib/cron-monitor";
import { listWorkspaceSummaries } from "@/lib/data";
import {
  listSendingCampaigns,
  stampUnconfirmedRecipients,
} from "@/lib/campaign-send";
import { buildHealthReport } from "@/lib/health-report";
import { pruneRateLimits } from "@/lib/rate-limit-store";
import { pruneStagedImportRows } from "@/lib/subscriber-import-store";
import { purgeExpiredTrash } from "@/lib/trash-store";
import { TRASH_RETENTION_DAYS } from "@/lib/trash";
import { transactionalSentToday } from "@/lib/email-quota-store";
import { verifyAdminActionLog } from "@/lib/admin-audit";
import { adminChainAlert, describeAdminChain } from "@/lib/admin-actions-chain";
import type { ChainAlert } from "@/lib/hash-chain";
import { verifyImpersonationLog } from "@/lib/impersonation";
import {
  describeChainVerification,
  impersonationChainAlert,
} from "@/lib/impersonation-chain";
import { POSTBOX_CONTACT_KEY } from "@/lib/config";
import { contactFormAlert, contactFormState, type ContactFormState } from "@/lib/forms";
import { sendTrialReminders, type TrialReminderRun } from "@/lib/trial-reminder-store";
import { dropAbandonedDomains, refreshSendingDomains } from "@/lib/sending-domain-store";
import { tidyFiles } from "@/lib/attachment-store";

/**
 * GET /api/cron/health — the daily "is anything broken?" sweep.
 *
 * ── WHY THIS IS A SEPARATE JOB ──
 * It would have been cheaper to bolt onto the campaign sweep, which already
 * runs hourly and already authenticates. Two reasons not to:
 * a health check running 24 times a day either spams Sentry or needs a
 * throttle built out of clock arithmetic, and coupling the two means an
 * outage in sending takes the monitoring down with it. The thing that tells
 * you the pipeline is broken should not share a failure mode with the
 * pipeline.
 *
 * ── WHAT IT IS FOR ──
 * lib/workspace-health.ts and lib/campaign-health.ts can both say something is
 * wrong, and both are PULL — they render when a human opens the right screen.
 * Open Door Bakery's contact form was broken for six weeks precisely because
 * nothing pushed. This is the push.
 *
 * Same secret as the campaign sweep, so there is one credential to rotate
 * rather than two, and the same fail-closed behaviour: no secret, no callers.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(req: Request) {
  const auth = authorizeCronRequest(
    req.headers.get("authorization"),
    process.env[CRON_SECRET_ENV],
  );
  if (!auth.ok) {
    console.error(auth.log);
    return json({ error: auth.error }, { status: auth.status });
  }

  // A Sentry check-in around the check, after the secret and never before:
  // a stranger's request must not count as a run. The monitoring job is the
  // one that most needs watching — nothing else would say it had stopped.
  // lib/cron-monitor.ts.
  return withCronMonitor("health", runHealthCheck);
}

async function runHealthCheck(): Promise<Response> {
  const now = new Date();
  const [workspaces, sending, unconfirmed, purgedTrash, pruned, prunedStaged] = await Promise.all([
    listWorkspaceSummaries(),
    listSendingCampaigns(),
    // Both a read and a WRITE: it stamps the rows it finds so they explain
    // themselves in the database, and returns only what it newly stamped.
    // Idempotent — a row already annotated is neither rewritten nor reported
    // again, so this alert fires the day the residue appears rather than every
    // day forever about something nothing can resolve.
    stampUnconfirmedRecipients(now),
    // The ONLY thing in the product that destroys customer correspondence.
    // Runs here because it is retention, not health — but it belongs on a
    // daily job rather than a five-minute one, and this is the daily job.
    purgeExpiredTrash(),
    // Housekeeping, not health: rate_limits gains a row per distinct bucket,
    // and the IP-keyed buckets on the public endpoints mean that is one row
    // per distinct visitor. Nothing else deletes them.
    pruneRateLimits(),
    // A stopped import's held rows, kept for an operator to look at, then
    // deleted: they are copies of people's addresses.
    pruneStagedImportRows(),
  ]);

  const report = buildHealthReport({
    workspaces: workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      pending: w.pending,
      createdAt: w.createdAt,
      totalCount: w.totalCount,
      firstTicketAt: w.firstTicketAt,
      lastTicketAt: w.lastTicketAt,
    })),
    unconfirmed: unconfirmed.groups,
    sendingCampaigns: sending.map((c) => ({
      campaignId: c.campaignId,
      campaignName: c.campaignName,
      workspaceId: c.workspaceId,
      workspaceName: c.workspaceName,
      queued: c.queued,
      sendingSinceDays: Math.floor(
        (now.getTime() - c.since.getTime()) / DAY_MS,
      ),
    })),
    now,
  });

  /*
    ── THE SHARED PROVIDER'S DAILY CEILING ──
    Every tenant's transactional mail leaves through one Resend account,
    and the free plan stops at 100 a day. PRICING.md: "the daily cap
    breaks first, and it breaks silently for the client." This is the
    un-silencing — one line a day, said the morning BEFORE it bites.

    A read that throws is its own alert rather than a zero. "Nobody sent
    anything today" and "the counter could not be read" are opposite
    facts, and reporting the second as the first is how a check comes back
    healthy every day it is broken.
  */
  try {
    const quota = await transactionalSentToday(now);
    if (quota.warn) {
      const message =
        "Transactional email is near the provider's daily cap: " +
        quota.used +
        " of " +
        quota.cap +
        " sent today, " +
        quota.remaining +
        " left";
      console.error("[cron/health] %s", message);
      Sentry.withScope((scope) => {
        // One issue whose count rises, not one per day — the same
        // fingerprint discipline as the alerts below.
        scope.setFingerprint(["email-daily-cap"]);
        scope.setLevel(quota.exhausted ? "error" : "warning");
        scope.setTag("alert_kind", "email_daily_cap");
        scope.setContext("quota", quota);
        Sentry.captureMessage(
          quota.exhausted
            ? "Transactional email has spent the provider's daily cap"
            : "Transactional email is near the provider's daily cap",
          quota.exhausted ? "error" : "warning",
        );
      });
    } else {
      console.info(
        "[cron/health] transactional email today: %d of %d",
        quota.used,
        quota.cap,
      );
    }
  } catch (err) {
    console.error("[cron/health] could not read the daily email count:", err);
    Sentry.captureMessage(
      "Could not read the transactional email day counter",
      "warning",
    );
  }

  /*
    ── THE ADMIN ACTION LOG ──
    Hash-chained on every write, and until 21 Nov 2026 verified by nothing,
    so an edited or deleted row went unnoticed. adminChainAlert decides what
    is worth an alert; verifyAdminActionLog already turns a failed read into
    an unverified result rather than a throw.
  */
  const chain = await verifyAdminActionLog();
  const chainAlert = adminChainAlert(chain);
  if (chainAlert) raiseChainAlert("admin_action_chain", chainAlert);
  else console.info("[cron/health] admin action log: %s", describeAdminChain(chain));

  /*
    ── THE STAFF ACCESS LOG (28 Dec 2026) ──
    The other chained log: who from Postbox went into which client's
    workspace. /privacy has told clients all along that a check runs over it.
    verifyImpersonationLog was written for that and nothing called it.
  */
  const accessChain = await verifyImpersonationLog();
  const accessAlert = impersonationChainAlert(accessChain);
  if (accessAlert) raiseChainAlert("impersonation_chain", accessAlert);
  else console.info("[cron/health] staff access log: %s", describeChainVerification(accessChain));

  /*
    ── THE WAY IN ──
    On 25 Nov 2026 Postbox's own workspace was deleted from the console while
    POSTBOX_CONTACT_KEY still named it, so /contact showed a form whose every
    post was refused and nothing said so. Asked the way the endpoint answers
    (contactFormState), and a failed lookup is its own alert, not "live".
  */
  let contactForm: ContactFormState | "unchecked" = "unchecked";
  try {
    contactForm = await contactFormState(POSTBOX_CONTACT_KEY);
    const contactAlert = contactFormAlert(contactForm);
    if (contactAlert) {
      console.error("[cron/health] %s", contactAlert.title);
      Sentry.withScope((scope) => {
        scope.setFingerprint([contactAlert.fingerprint]);
        scope.setLevel(contactAlert.level);
        scope.setTag("alert_kind", "contact_form");
        scope.setContext("contact_form", { detail: contactAlert.detail });
        Sentry.captureMessage(contactAlert.title, contactAlert.level);
      });
    } else {
      console.info("[cron/health] contact form: live");
    }
  } catch (err) {
    console.error("[cron/health] could not check the contact form:", err);
    Sentry.captureMessage("Could not check whether /contact can deliver", "warning");
  }

  /*
    ── TRIAL-ENDING NOTICES (28 Nov 2026) ──
    Seven days and one day before a trial ends, the client is emailed; until
    then only the in-app banner said so. On this job because it is the daily
    one, so no new schedule. Once per milestone per trial end date, never to
    a paid or comped workspace (lib/trial-reminder.ts). A failure here is
    logged and reported, and never stops the health check.
  */
  let trialReminders: TrialReminderRun | "unchecked" = "unchecked";
  try {
    trialReminders = await sendTrialReminders(workspaces, now);
    console.info(
      "[cron/health] trial notices: %d due, %d sent, %d failed",
      trialReminders.due,
      trialReminders.sent,
      trialReminders.failed,
    );
    if (trialReminders.failed > 0) {
      Sentry.captureMessage("Some trial-ending notices could not be sent", "warning");
    }
  } catch (err) {
    console.error("[cron/health] could not send trial notices:", err);
    Sentry.captureMessage("Could not send trial-ending notices", "warning");
  }

  for (const alert of report.alerts) {
    // withScope, not setTag on the global scope: these run in a loop, and a
    // tag set globally would leak from one alert onto the next.
    Sentry.withScope((scope) => {
      // The fingerprint is the whole reason this is useful. Sentry groups on
      // it, so a workspace that has been quiet for thirty days is ONE issue
      // whose count rises rather than thirty separate issues — which is the
      // difference between an alert and a channel the operator mutes.
      scope.setFingerprint([alert.fingerprint]);
      scope.setLevel(alert.level);
      scope.setTag("alert_kind", alert.kind);
      scope.setTag("workspace_id", String(alert.workspaceId));
      // Detail as context, not as part of the message: the message is the
      // grouping title and must stay stable while the day counts move.
      scope.setContext("health", { detail: alert.detail });
      Sentry.captureMessage(alert.title, alert.level);
    });
  }

  // Logged as well as captured. If the DSN is unset the SDK is a no-op and
  // sends nothing — which is the deliberate state until it is configured — and
  // without this line a run in that state is indistinguishable from a run that
  // found nothing wrong.
  console.info(
    "[cron/health] checked %d workspace(s), %d sending campaign(s), raised %d alert(s)",
    report.checked.workspaces,
    report.checked.sendingCampaigns,
    report.alerts.length,
  );
  if (unconfirmed.stamped > 0) {
    console.info(
      "[cron/health] annotated %d recipient(s) with no delivery confirmation",
      unconfirmed.stamped,
    );
  }
  if (purgedTrash.purged > 0) {
    console.info(
      "[cron/health] purged %d ticket(s) past the %d-day trash retention, across %d workspace(s)",
      purgedTrash.purged,
      TRASH_RETENTION_DAYS,
      purgedTrash.workspaceIds.length,
    );
  }
  if (pruned > 0) {
    console.info("[cron/health] pruned %d expired rate-limit window(s)", pruned);
  }

  // Last, because both wait on somebody else, and every alert above is
  // already raised.
  const [ownDomains, files] = await Promise.all([
    inTime("looking after clients' own domains", lookAfterDomains),
    inTime("tidying files", tidyFiles),
  ]);

  /*
    ── COUNTS ONLY: THIS IS PRINTED IN PUBLIC ──
    .github/workflows/health-check.yml echoes this body, and the repository is
    public, so its Actions log is too. Until 28 Dec 2026 the alerts went out
    whole, naming a client's workspace and saying how quiet it was. Sentry has
    the detail. Nothing here may name or number a workspace.
  */
  const alerts: Record<string, number> = {};
  for (const a of report.alerts) alerts[a.kind] = (alerts[a.kind] ?? 0) + 1;

  return json({
    ok: true,
    checked: report.checked,
    prunedRateLimits: pruned,
    prunedStagedImportRows: prunedStaged,
    unconfirmedStamped: unconfirmed.stamped,
    purgedFromTrash: purgedTrash.purged,
    contactForm,
    trialReminders,
    ownDomains,
    files,
    alerts,
  });
}

/**
 * Clients' own sending domains: notice one that stopped or started working, then
 * give up the ones nobody finished setting up. In that order, so that one
 * finished today is normally seen before it can be given up.
 */
async function lookAfterDomains() {
  return { ...(await refreshSendingDomains("all")), dropped: await dropAbandonedDomains() };
}

/** A third of the sixty seconds. The work is not stopped after this, only no
 *  longer waited for. */
const WAIT_MS = 20_000;

/** What a job answers, or "unchecked" when it fails or takes too long. Never
 *  throws. */
async function inTime<T>(what: string, job: () => Promise<T>): Promise<T | "unchecked"> {
  const late = Symbol("late");
  try {
    const done = await Promise.race([job(), setTimeout(WAIT_MS, late, { ref: false })]);
    if (done !== late) return done as T;
    console.error("[daily-jobs] %s took too long", what);
  } catch (err) {
    console.error("[daily-jobs] %s failed:", what, err);
  }
  return "unchecked";
}

function raiseChainAlert(kind: string, alert: ChainAlert): void {
  console.error("[cron/health] %s: %s", alert.title, alert.detail);
  Sentry.withScope((scope) => {
    scope.setFingerprint([alert.fingerprint]);
    scope.setLevel(alert.level);
    scope.setTag("alert_kind", kind);
    scope.setContext("chain", { detail: alert.detail });
    Sentry.captureMessage(alert.title, alert.level);
  });
}
