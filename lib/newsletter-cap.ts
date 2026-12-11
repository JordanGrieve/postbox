import type { PlanState } from "@/db/schema";
import { BETA_LIMITS } from "./pricing";

/**
 * How many newsletters a workspace may send in a month: the rules half.
 * lib/newsletter-cap-store.ts is the SQL, and lib/campaign-send.ts applies it.
 *
 * Pure: no database, no clock of its own. Only a beta tester has a cap
 * (10 Dec 2026); it is what stands in for the trial's end date.
 *
 * ── WHAT COUNTS ──
 * A newsletter is counted from the moment it is sent or scheduled:
 *
 *  - scheduled, sending and sent all count;
 *  - a failed one (somebody pressed Stop) counts only if anybody was reached;
 *  - one scheduled before the workspace became a beta tester goes back to a
 *    draft if the month is full when its time comes, and is never sent later
 *    without somebody asking;
 *  - a draft does not, so cancelling a schedule, or putting a wholly failed
 *    send back in the queue, gives the month its place back;
 *  - an imported past issue does not: Postbox never sent it;
 *  - test sends and welcome emails are not campaigns and never count.
 *
 * ── WHICH MONTH ──
 * The UTC calendar month it was scheduled FOR ("Send now" is scheduled for
 * now), not the month its last email left. So a send that runs past midnight
 * on the 31st, or is held over by the email allowance, is counted once, in
 * one month, and cannot be refused half-way through.
 */

const NEWSLETTER_CAP = {
  trial: null,
  beta: BETA_LIMITS.newslettersPerMonth,
  starter: null,
  growth: null,
  business: null,
} as const satisfies Record<PlanState, number | null>;

/** Newsletters a month in this plan state, or null for no cap. */
export function newsletterCap(plan: PlanState): number | null {
  return NEWSLETTER_CAP[plan];
}

/** The UTC calendar month `when` falls in: from inclusive, to exclusive. */
export function monthOf(when: Date): { from: Date; to: Date } {
  const y = when.getUTCFullYear();
  const m = when.getUTCMonth();
  return { from: new Date(Date.UTC(y, m, 1)), to: new Date(Date.UTC(y, m + 1, 1)) };
}

const inUtc = (d: Date, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(d);

/** The day the count goes back to nothing, in words: "1 January". */
export function capResets(when: Date): string {
  return inUtc(monthOf(when).to, { day: "numeric", month: "long" });
}

/** What the account holder is told when a send or a schedule is refused. */
export function describeNewsletterCap(i: { cap: number; used: number; when: Date }): string {
  const month = inUtc(i.when, { month: "long", year: "numeric" });
  return (
    `Beta testers can send ${i.cap} newsletters a month, and you have sent or scheduled ${i.used} for ${month}. ` +
    `The count starts again on ${capResets(i.when)}, so schedule this one for then or later, or choose a plan. ` +
    "Your inbox, replies and welcome emails carry on as normal."
  );
}
