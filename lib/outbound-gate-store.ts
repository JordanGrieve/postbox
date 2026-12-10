import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getWorkspaceEntitlement } from "./billing-query";
import { PUBLIC_CONTACT_EMAIL } from "./config";
import {
  OUTBOUND_POLICY,
  dailyCapFor,
  decideOutbound,
  describeOutboundRefusal,
  outboundDayBucket,
  refusalStatus,
  type OutboundKind,
  type OutboundRefusal,
} from "./outbound-gate";
import { rateLimitDurable } from "./rate-limit-store";
import { isSendingPaused } from "./sending-pause";
import type { Entitlement } from "./trial";
import { usedThisMonth } from "./usage-store";

/**
 * May this workspace send mail it authors, right now? The ONE place that
 * answers. lib/outbound-gate.ts holds the rules; this reads the numbers.
 *
 * Every path a tenant can cause mail to leave by asks `checkOutbound` with
 * its kind, immediately before the provider call:
 *
 *   reply         app/api/tickets/[id]/reply
 *   auto_reply    lib/auto-reply-send.ts (immediate and the deferred sweep)
 *   confirmation  lib/subscribe-store.ts sendConfirmationEmail
 *   welcome       lib/welcome-store.ts sendWelcomeEmail (and /api/welcome/test)
 *   test_send     app/api/campaigns/[id]/test-send
 *   campaign      lib/campaign-send.ts sendCampaignBatch (Send now and the sweep)
 *   team_invite   app/(dashboard)/settings/team/actions.ts
 *
 * Not here, on purpose: notifications to the workspace's own team
 * (lib/notify.ts), which tell a business an enquiry arrived and so are part of
 * RECEIVING; and mail operators send from the console.
 *
 * ── THE DAY'S COUNT IS CLAIMED, NOT READ ──
 * For a kind that counts toward the day, a slot is taken in rate_limits by
 * rateLimitDurable's one atomic upsert before the answer comes back, so two
 * replies racing cannot both see "24 of 25" and both go. A send that then
 * fails at the provider has still spent its slot; that errs toward sending
 * less, which is the direction this exists for. Paid and comped workspaces
 * take a slot too, with no ceiling — counted, never refused.
 *
 * rateLimitDurable falls back to a per-instance count if the table cannot be
 * written. Accepted here, unlike the auto-reply loop guard: what this caps is
 * a trial's volume across a day, and refusing every reply through a database
 * blip would stop genuine support far more surely than it would stop abuse.
 *
 * ── IT NEVER THROWS ──
 * Anything that fails while deciding is a refusal with reason "unavailable",
 * so a caller that forgot a try/catch still cannot send on an unknown answer.
 */

export type OutboundVerdict =
  | {
      ok: true;
      /** Emails left this month for a billing kind; null otherwise. */
      monthlyRemaining: number | null;
    }
  | {
      ok: false;
      refusal: OutboundRefusal;
      /** For the person who pressed the button. */
      message: string;
      /** For a route to answer with. */
      status: number;
    };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The IO, injectable so the wiring is testable without a database. */
export type OutboundGateDeps = {
  isPaused: (workspaceId: number) => Promise<boolean>;
  entitlement: (workspaceId: number) => Promise<Entitlement | null>;
  usedThisMonth: (workspaceId: number) => Promise<number>;
  /** Take one slot of today's count; ok is false once `max` is passed. */
  claimDaily: (bucket: string, max: number) => Promise<{ ok: boolean }>;
  /** Today's count, without taking a slot. */
  peekDaily: (bucket: string) => Promise<number>;
  /** Tell the operators a trial hit its cap. Once per workspace per day. */
  alertDailyCap: (input: {
    workspaceId: number;
    kind: OutboundKind;
    cap: number;
    bucket: string;
  }) => Promise<void>;
  now: () => Date;
};

function realDeps(): OutboundGateDeps {
  return {
    isPaused: isSendingPaused,
    entitlement: getWorkspaceEntitlement,
    usedThisMonth: (id) => usedThisMonth(id, "emails_sent"),
    claimDaily: (bucket, max) => rateLimitDurable(bucket, { max, windowMs: DAY_MS }),
    peekDaily: async (bucket) => {
      const res = await db.execute(sql`
        SELECT count FROM rate_limits WHERE bucket = ${bucket}
      `);
      const row = res.rows[0] as { count: number } | undefined;
      return row ? Number(row.count) : 0;
    },
    alertDailyCap,
    now: () => new Date(),
  };
}

/**
 * The operators' alert, the way the daily health check raises the provider
 * quota (app/api/cron/health): a Sentry message with a fixed fingerprint, so
 * repeats raise one issue's count instead of opening new ones.
 *
 * Per workspace in the fingerprint, so a second tenant hitting the cap is a
 * NEW issue — which is the alert somebody needs, since a new trial at its cap
 * on day one is the shape of a spam run. And once per workspace per day,
 * deduplicated through the same rate_limits table with a max of one, because
 * a script hammering a capped endpoint would otherwise be one Sentry event
 * per refused email.
 */
async function alertDailyCap(input: {
  workspaceId: number;
  kind: OutboundKind;
  cap: number;
  bucket: string;
}): Promise<void> {
  try {
    const first = await rateLimitDurable(`${input.bucket}:alerted`, {
      max: 1,
      windowMs: DAY_MS,
    });
    if (!first.ok) return;
    const Sentry = await import("@sentry/nextjs");
    Sentry.withScope((scope) => {
      scope.setFingerprint(["trial-daily-outbound-cap", String(input.workspaceId)]);
      scope.setLevel("warning");
      scope.setTag("alert_kind", "trial_daily_outbound_cap");
      scope.setTag("workspace_id", String(input.workspaceId));
      scope.setContext("outbound", { ...input });
      Sentry.captureMessage(
        `Trial or beta workspace ${input.workspaceId} reached its ${input.cap}-a-day sending cap`,
        "warning",
      );
    });
  } catch (err) {
    // The refusal stands whether or not anybody was told.
    console.error("[outbound] could not raise the daily-cap alert:", err);
  }
}

function refuse(
  refusal: OutboundRefusal,
  workspaceId: number,
  kind: OutboundKind,
): OutboundVerdict {
  // The log line every skipped auto-reply and welcome leaves behind.
  console.warn(
    "[outbound] refused %s for workspace %d: %s",
    kind,
    workspaceId,
    refusal.reason,
  );
  return {
    ok: false,
    refusal,
    message: describeOutboundRefusal(refusal, PUBLIC_CONTACT_EMAIL),
    status: refusalStatus(refusal),
  };
}

/**
 * Ask, and take today's slot if the answer is yes. Call it immediately before
 * the provider, after anything else that could refuse the send.
 */
export async function checkOutbound(
  workspaceId: number,
  kind: OutboundKind,
  deps: OutboundGateDeps = realDeps(),
): Promise<OutboundVerdict> {
  return decide(workspaceId, kind, deps, "claim");
}

/**
 * Ask without taking a slot, for a screen that shows whether something WOULD
 * send — the newsletter overview's line under the welcome email.
 */
export async function outboundStatus(
  workspaceId: number,
  kind: OutboundKind,
  deps: OutboundGateDeps = realDeps(),
): Promise<OutboundVerdict> {
  return decide(workspaceId, kind, deps, "peek");
}

async function decide(
  workspaceId: number,
  kind: OutboundKind,
  deps: OutboundGateDeps,
  mode: "claim" | "peek",
): Promise<OutboundVerdict> {
  const policy = OUTBOUND_POLICY[kind];
  try {
    const [paused, entitlement] = await Promise.all([
      deps.isPaused(workspaceId),
      policy.billing || policy.daily ? deps.entitlement(workspaceId) : null,
    ]);

    let used: number | "unreadable" | null = null;
    if (!paused && policy.billing) {
      try {
        used = await deps.usedThisMonth(workspaceId);
      } catch (err) {
        // Fails closed: see "unavailable" in lib/outbound-gate.ts.
        console.error(
          "[outbound] could not read this month's usage for workspace %d:",
          workspaceId,
          err,
        );
        used = "unreadable";
      }
    }

    const decision = decideOutbound({ kind, paused, entitlement, usedThisMonth: used });
    if (!decision.ok) return refuse(decision.refusal, workspaceId, kind);

    if (policy.daily) {
      const cap = dailyCapFor(entitlement);
      const bucket = outboundDayBucket(workspaceId, policy.daily, deps.now());
      if (mode === "peek") {
        if (cap !== null && (await deps.peekDaily(bucket)) >= cap) {
          return refuse({ reason: "daily_cap", cap }, workspaceId, kind);
        }
      } else {
        // No cap still claims a slot: counted, not refused. The bound is far
        // past anything a day could send, rather than Infinity, because it
        // goes into a SQL comparison.
        const claim = await deps.claimDaily(bucket, cap ?? Number.MAX_SAFE_INTEGER);
        if (!claim.ok && cap !== null) {
          await deps.alertDailyCap({ workspaceId, kind, cap, bucket });
          return refuse({ reason: "daily_cap", cap }, workspaceId, kind);
        }
      }
    }

    return { ok: true, monthlyRemaining: decision.monthlyRemaining };
  } catch (err) {
    console.error(
      "[outbound] could not decide %s for workspace %d; refusing:",
      kind,
      workspaceId,
      err,
    );
    return refuse({ reason: "unavailable" }, workspaceId, kind);
  }
}
