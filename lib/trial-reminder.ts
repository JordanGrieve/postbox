import type { PlanState } from "@/db/schema";
import { trialEndsAt } from "./trial";

/**
 * When a client is emailed that their trial is ending — the rules half.
 *
 * Pure: no database, no clock of its own. lib/trial-reminder-store.ts claims
 * and sends; the daily health job (app/api/cron/health) calls it.
 *
 * ── WHY ──
 * Until 28 Nov 2026 the only warning was the in-app banner in the last seven
 * days, which reaches nobody who did not happen to sign in that week. Two
 * emails now: seven days before the end, and one day before.
 *
 * ── WHO GETS ONE ──
 * A workspace on the trial plan, with somebody signed in to it, and an owner
 * address to write to. Never a paid plan, never a comped one (both have a
 * plan other than "trial"), and never a workspace nobody has signed in to:
 * its clock restarts at the first sign-in (lib/workspace.ts), so the end
 * date it would quote is not real yet.
 *
 * ── AT MOST ONCE PER MILESTONE, AND RIGHT AFTER AN EXTENSION ──
 * The trial is measured from `trialStartedAt`, which an operator's extension
 * moves (lib/trial.ts, extendedTrialStart). So the once-only key names the
 * END DATE the notice is about: a 7-day notice for a trial ending 28 Dec is
 * one key, and the same trial extended to 4 Jan has a new end, a new key,
 * and gets told again when that date comes near. The record is a row in
 * usage_counters (lib/trial-reminder-store.ts says why that table).
 *
 * The job runs once a day, and best effort (GitHub's scheduler can drop a
 * run). So a milestone is a window, not a day: seven days or fewer left is
 * the 7-day notice, one or fewer the 1-day notice, and the most urgent one
 * due is the one sent. A missed day is a day late, never a skipped notice —
 * except that a trial already inside its last day gets only the last-day
 * notice, rather than two in one morning.
 */

export const TRIAL_REMINDER_DAYS = [7, 1] as const;
export type TrialMilestone = (typeof TRIAL_REMINDER_DAYS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

export type TrialReminderCandidate = {
  id: number;
  name: string;
  plan: PlanState;
  trialStartedAt: Date;
  /** The owner's (or invited client's) address. */
  ownerEmail: string | null;
  /** Nobody has signed in yet: the trial clock has not really started. */
  pending: boolean;
  /** People who have signed in. Zero means nobody can get in to read it. */
  memberCount: number;
};

export type DueTrialReminder = {
  workspaceId: number;
  businessName: string;
  to: string;
  milestone: TrialMilestone;
  /** Whole days left, rounded up, as the banner and the plan card say it. */
  daysLeft: number;
  endsAt: Date;
  /** The once-only key: usage_counters.metric and .period. */
  metric: `trial_notice_${TrialMilestone}d`;
  period: string;
};

/** The notice due for this workspace today, or null. */
export function dueTrialReminder(
  c: TrialReminderCandidate,
  now: Date,
): DueTrialReminder | null {
  if (c.plan !== "trial") return null;
  if (c.pending || c.memberCount < 1 || !c.ownerEmail) return null;

  const endsAt = trialEndsAt(c.trialStartedAt);
  const msLeft = endsAt.getTime() - now.getTime();
  if (msLeft <= 0) return null;
  // Rounded up, like lib/trial.ts: eight hours to go is "1 day left".
  const daysLeft = Math.ceil(msLeft / DAY_MS);

  const milestone: TrialMilestone | null =
    daysLeft <= 1 ? 1 : daysLeft <= 7 ? 7 : null;
  if (milestone === null) return null;

  return {
    workspaceId: c.id,
    businessName: c.name,
    to: c.ownerEmail,
    milestone,
    daysLeft,
    endsAt,
    metric: `trial_notice_${milestone}d`,
    // The end date, UTC. A new end (an extension) is a new key.
    period: endsAt.toISOString().slice(0, 10),
  };
}
