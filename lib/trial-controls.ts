import "server-only";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { workspaces, type PlanState } from "@/db/schema";
import type { PlanId } from "./pricing";

/**
 * The console's hand on a workspace's trial and plan, for beta testers and
 * pilots (28 Nov 2026). Until this existed a comped plan could only be set in
 * SQL and a trial could not be extended at all.
 *
 * Every write is conditional in its own WHERE, never read-then-write, because
 * the Stripe webhook writes the same columns and can land at any moment:
 *
 *  • extend: only while the workspace is ON the trial plan. A paid workspace
 *    has no trial to extend, and moving its trialStartedAt would quietly
 *    hand it a fresh trial the day its subscription ends.
 *  • comp: only while there is NO Stripe subscription. lib/trial.ts defines
 *    comped as a paid plan with no subscription, and comping over a live one
 *    would leave the customer charged for one plan and entitled to another.
 *    Also how a workspace becomes a beta tester (10 Dec 2026), and why one
 *    that is paying cannot.
 *  • return to trial: only a comped workspace (a paid plan, no subscription)
 *    or a beta tester with none. A paying customer leaves through Stripe, which the webhook follows.
 *
 * Each returns the row as it now is, or null when the condition did not hold;
 * the caller re-reads to say which.
 */

type Changed = { id: number; name: string; plan: PlanState; trialStartedAt: Date };

const CHANGED = {
  id: workspaces.id,
  name: workspaces.name,
  plan: workspaces.plan,
  trialStartedAt: workspaces.trialStartedAt,
};

export async function setTrialStart(
  workspaceId: number,
  trialStartedAt: Date,
): Promise<Changed | null> {
  const [row] = await db
    .update(workspaces)
    .set({ trialStartedAt })
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.plan, "trial")))
    .returning(CHANGED);
  return row ?? null;
}

/** What an operator can give away: a plan, or the beta tester's allowances. */
export async function compPlan(
  workspaceId: number,
  plan: PlanId | "beta",
): Promise<Changed | null> {
  const [row] = await db
    .update(workspaces)
    .set({ plan })
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.stripeSubscriptionId)))
    .returning(CHANGED);
  return row ?? null;
}

/**
 * Back to trial, with the trial clock left where it was. A workspace comped
 * for months comes back to a trial that has long ended, which is the honest
 * state; Extend trial is the button for giving it time. Same rule the Stripe
 * webhook keeps when a subscription ends.
 */
export async function returnToTrial(workspaceId: number): Promise<Changed | null> {
  const [row] = await db
    .update(workspaces)
    .set({ plan: "trial" })
    .where(
      and(
        eq(workspaces.id, workspaceId),
        isNull(workspaces.stripeSubscriptionId),
        ne(workspaces.plan, "trial"),
      ),
    )
    .returning(CHANGED);
  return row ?? null;
}
