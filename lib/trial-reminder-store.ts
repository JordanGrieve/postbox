import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { usageCounters } from "@/db/schema";
import { APP_URL, EMAIL_FROM_ADDRESS, PUBLIC_CONTACT_EMAIL } from "./config";
import { sendTrialEndingEmail } from "./email";
import {
  dueTrialReminder,
  type DueTrialReminder,
  type TrialReminderCandidate,
} from "./trial-reminder";

/**
 * Sending the trial-ending notices — the IO half. lib/trial-reminder.ts
 * decides who is due; this makes sure each goes once.
 *
 * ── WHERE "ALREADY SENT" IS KEPT ──
 * A row in usage_counters: (workspace, metric "trial_notice_7d" or
 * "trial_notice_1d", period = the trial's end date). No new table and no
 * migration. That table already has exactly the property needed — a unique
 * index on (workspace_id, metric, period), so claiming is one INSERT that
 * either lands or finds the row there — and its rows are never deleted on a
 * schedule. rate_limits, the other candidate, is pruned after 24 hours by the
 * same daily job, which would forget a 7-day notice the next morning and send
 * it six times. Nothing that reads usage_counters is confused by the extra
 * metrics: every reader filters by metric ("emails_sent", "tickets_opened").
 *
 * ── CLAIM, SEND, AND GIVE BACK ON FAILURE ──
 * The claim is written BEFORE the send, so two overlapping runs cannot both
 * send. A send the provider refuses gives the claim back, so tomorrow's run
 * tries again (still inside the milestone's window); a claim that cannot be
 * given back means one missed notice, which is the safe way round.
 *
 * Postbox's own mail to its client, not a tenant's: it does not ask
 * checkOutbound (tests/outbound-gate-callers.test.ts lists why), so a
 * workspace whose sending Postbox has paused is still told its trial ends.
 */

/** Claim the right to send this notice. True when this run claimed it. */
export async function claimTrialReminder(r: DueTrialReminder): Promise<boolean> {
  const rows = await db
    .insert(usageCounters)
    .values({ workspaceId: r.workspaceId, metric: r.metric, period: r.period, count: 1 })
    .onConflictDoNothing({
      target: [usageCounters.workspaceId, usageCounters.metric, usageCounters.period],
    })
    .returning({ id: usageCounters.id });
  return rows.length > 0;
}

/** Give a claim back after a failed send, so the next run tries again. */
export async function releaseTrialReminder(r: DueTrialReminder): Promise<void> {
  await db
    .delete(usageCounters)
    .where(
      and(
        eq(usageCounters.workspaceId, r.workspaceId),
        eq(usageCounters.metric, r.metric),
        eq(usageCounters.period, r.period),
      ),
    );
}

export type TrialReminderRun = { due: number; sent: number; failed: number };

/**
 * Send every notice due today. Each workspace is handled on its own: one
 * failure is logged and counted, and never stops the rest.
 */
export async function sendTrialReminders(
  workspaces: TrialReminderCandidate[],
  now: Date,
): Promise<TrialReminderRun> {
  const run: TrialReminderRun = { due: 0, sent: 0, failed: 0 };
  const billingUrl = `${APP_URL.replace(/\/$/, "")}/settings/billing`;

  for (const w of workspaces) {
    const due = dueTrialReminder(w, now);
    if (!due) continue;
    run.due++;
    let claimed = false;
    try {
      claimed = await claimTrialReminder(due);
      if (!claimed) continue; // already sent for this end date
      const result = await sendTrialEndingEmail({
        to: due.to,
        businessName: due.businessName,
        daysLeft: due.daysLeft,
        endsAt: due.endsAt,
        billingUrl,
        from: EMAIL_FROM_ADDRESS,
        replyTo: PUBLIC_CONTACT_EMAIL,
      });
      if (result.sent) {
        run.sent++;
        continue;
      }
      run.failed++;
    } catch (err) {
      run.failed++;
      console.error("[trial-reminder] workspace %d: %s", due.workspaceId, err);
    }
    // Not sent: give the claim back so tomorrow's run tries again.
    if (claimed) {
      await releaseTrialReminder(due).catch((err) =>
        console.error("[trial-reminder] could not release a failed claim:", err),
      );
    }
  }
  return run;
}
