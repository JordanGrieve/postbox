import type { PlanState } from "@/db/schema";
import { BETA_LIMITS, TRIAL_DAYS, TRIAL_LIMITS, isUnpaid, planById } from "./pricing";

/**
 * What a workspace is currently allowed to do, and why.
 *
 * Pure: no database, no Stripe, no clock of its own — `now` is always passed
 * in. Every rule here decides whether a paying customer can use something they
 * are paying for, so they are worth proving without a deployment.
 *
 * ── THE RULE THAT MATTERS MOST ──
 * An expired trial or a failed card must NEVER cost a business their
 * customers' enquiries. Inbound mail and form submissions keep being accepted
 * and recorded whatever the billing state. The person who suffers from a
 * dropped enquiry is the CUSTOMER, who has no idea a billing relationship
 * exists and no way to fix it — and the business loses a sale because of an
 * invoice they may not even have seen yet.
 *
 * What does stop is SENDING newsletters, because that costs real money and
 * real sending reputation, and the person it inconveniences is the account
 * holder, who can fix it. `mayReceive` and `maySendCampaigns` are separate
 * for exactly this reason, and no caller should ever collapse them.
 *
 * "Newsletters" includes the welcome email since 28 Nov 2026. No send path
 * reads `maySendCampaigns` directly any more: they all ask checkOutbound
 * (lib/outbound-gate-store.ts), which applies it to marketing mail only and
 * never to a reply or an acknowledgement.
 *
 * ── COMPED WORKSPACES ──
 * A paid plan with no Stripe subscription is comped: entitled to everything,
 * never expiring, nothing owed. That is how the pilot client and any workspace
 * predating billing are represented (see migration 0014), and how an operator
 * grants free access. It is a named state, not an accident of null-checking.
 *
 * ── BETA TESTERS (10 Dec 2026) ──
 * Not comped: 'beta' is its own state, free with no end date and with limits
 * (BETA_LIMITS in lib/pricing.ts). Reaching the subscriber limit stops
 * marketing mail, as a trial's does. The monthly newsletter cap is NOT a
 * blocked reason here, because a blocked reason also stops welcome emails and
 * the cap must not: lib/newsletter-cap.ts applies it where a campaign is
 * armed.
 */

export type Entitlement = {
  plan: PlanState;
  /** True while the workspace is on a trial that has not ended. */
  onTrial: boolean;
  /** Paid plan with no Stripe subscription — free forever, by decision. */
  comped: boolean;
  /**
   * Customer enquiries are accepted. ALWAYS TRUE. Present as a field so the
   * intent is visible at every call site rather than implied by absence.
   */
  mayReceive: true;
  /** Newsletters may be sent. */
  maySendCampaigns: boolean;
  /** Whole days left of the trial, floored at 0. Null when not on trial. */
  daysLeft: number | null;
  /** Why sending is blocked, for the UI. Null when it is not. */
  blockedReason: BlockedReason | null;
};

export type BlockedReason =
  | "trial_expired"
  | "trial_ticket_limit"
  | "trial_subscriber_limit"
  | "beta_subscriber_limit"
  | "subscription_lapsed"
  | "subscription_paused"
  | "subscription_unmapped"
  | "plan_excludes_newsletters";

export type WorkspaceBilling = {
  plan: PlanState;
  trialStartedAt: Date;
  stripeSubscriptionId: string | null;
  /** Latest Stripe status, retained even when its price cannot be mapped. */
  subscriptionStatus: string | null;
  /** End of the period actually paid for. Null when there is no subscription. */
  currentPeriodEnd: Date | null;
};

export type Usage = {
  /** Tickets opened this billing period. */
  tickets: number;
  /** Confirmed subscribers currently held. */
  subscribers: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** When a trial that started at `from` runs out. */
export function trialEndsAt(from: Date): Date {
  return new Date(from.getTime() + TRIAL_DAYS * DAY_MS);
}

/**
 * What an operator can give a trial from the console: more days, or a fresh
 * start today.
 */
export const TRIAL_EXTENSIONS = [7, 14, 30] as const;
export type TrialExtension = (typeof TRIAL_EXTENSIONS)[number] | "restart";

export function isTrialExtension(raw: string): TrialExtension | null {
  if (raw === "restart") return "restart";
  const n = Number(raw);
  return (TRIAL_EXTENSIONS as readonly number[]).includes(n)
    ? (n as TrialExtension)
    : null;
}

/**
 * The `trialStartedAt` that gives the trial the end an operator asked for.
 *
 * ── WHY IT MOVES THE START, NOT A NEW COLUMN ──
 * The trial is measured from `trialStartedAt` and nothing else, so sliding
 * that start forward IS an extension, with no second number for every reader
 * to remember to add. It means "the start of the trial window" from here on,
 * which may be later than the day the workspace was created — or, for a long
 * extension of a running trial, a date that has not happened yet.
 *
 * ── WHAT IT DOES TO THE TRIAL'S OTHER LIMITS ──
 * The ticket ceiling (TRIAL_LIMITS.tickets) counts conversations opened since
 * the start (lib/billing-query.ts), so moving the start ALSO gives back the
 * tickets that fall before it, and "restart" counts from today. Said plainly,
 * because a review on 28 Nov 2026 found the old wording ("+7 stops counting
 * the first week's") understated it: when the extension pushes the start
 * into the FUTURE — "+30" with ten days left puts it 26 days ahead — nothing
 * is counted at all until that date arrives. Accepted rather than fixed with
 * a second column: the ticket ceiling only ever stops newsletter sending on a
 * trial (inbound and replies never stop), and an operator extending a trial
 * is choosing to be generous with it. The subscriber ceiling counts
 * subscribers held now, so no extension can lift it; a tester past it is the
 * case for comping a plan.
 *
 * Days are added to the CURRENT end, or to today if the trial has already
 * run out: "+7" never means less than seven days from now, and never shortens
 * a trial that has longer left.
 */
export function extendedTrialStart(
  currentStart: Date,
  extension: TrialExtension,
  now: Date,
): Date {
  if (extension === "restart") return now;
  const end = trialEndsAt(currentStart).getTime();
  const from = Math.max(end, now.getTime());
  return new Date(from + extension * DAY_MS - TRIAL_DAYS * DAY_MS);
}

export function entitlement(
  workspace: WorkspaceBilling,
  usage: Usage,
  now: Date,
): Entitlement {
  const base = {
    plan: workspace.plan,
    mayReceive: true as const,
  };

  /*
    ── A PAUSED SUBSCRIPTION (5 Dec 2026) ──
    A paused subscription returns to 'trial' and keeps its id and status so
    sending stays blocked while it can still resume. An active subscription
    with an unmapped price also stays on 'trial' and keeps its id, but must not
    be described as paused: a later recognized subscription event can reconcile
    it without granting access to an unknown price.

    A beta tester who buys at an unmapped price is held the same way: still
    'beta', with the subscription's id kept so they cannot be charged twice.
  */
  if (isUnpaid(workspace.plan) && workspace.stripeSubscriptionId !== null) {
    const paused = workspace.subscriptionStatus === "paused";
    return {
      ...base,
      onTrial: false,
      comped: false,
      maySendCampaigns: false,
      daysLeft: null,
      blockedReason: paused ? "subscription_paused" : "subscription_unmapped",
    };
  }

  if (workspace.plan === "trial") {
    const endsAt = trialEndsAt(workspace.trialStartedAt);
    const msLeft = endsAt.getTime() - now.getTime();
    // Floor at 0 rather than reporting negative days. Ceil, not floor, of the
    // remainder: with eight hours to go a person has "1 day left", not "0",
    // and telling them 0 while the thing still works reads as a bug.
    const daysLeft = msLeft <= 0 ? 0 : Math.ceil(msLeft / DAY_MS);

    // Order matters: report the limit that actually bit. "Your trial ended"
    // when they in fact hit the subscriber cap on day three sends somebody to
    // wait for a date that is not the problem.
    let blockedReason: BlockedReason | null = null;
    if (msLeft <= 0) blockedReason = "trial_expired";
    else if (usage.tickets >= TRIAL_LIMITS.tickets)
      blockedReason = "trial_ticket_limit";
    else if (usage.subscribers >= TRIAL_LIMITS.subscribers)
      blockedReason = "trial_subscriber_limit";

    return {
      ...base,
      onTrial: blockedReason === null,
      comped: false,
      maySendCampaigns: blockedReason === null,
      daysLeft,
      blockedReason,
    };
  }

  // No clock and no ticket ceiling: nothing about a beta tester runs out but
  // the room for subscribers.
  if (workspace.plan === "beta") {
    const full = usage.subscribers >= BETA_LIMITS.subscribers;
    return {
      ...base,
      onTrial: false,
      comped: false,
      maySendCampaigns: !full,
      daysLeft: null,
      blockedReason: full ? "beta_subscriber_limit" : null,
    };
  }

  // A paid plan with no Stripe subscription is comped.
  const comped = workspace.stripeSubscriptionId === null;

  // Judged on the period PAID FOR, not on Stripe's status string. Stripe
  // retries a failed card for days; throughout that window the status is
  // past_due but the customer has paid for the current period and is entitled
  // to it. Cutting them off early takes something they bought.
  const paidThrough = workspace.currentPeriodEnd;
  const lapsed =
    !comped && (paidThrough === null || paidThrough.getTime() <= now.getTime());

  // Narrowed to the paid ids by the early return above, so no 'trial' fallback
  // is needed here — TypeScript rejects one as dead code, correctly.
  const plan = planById(workspace.plan);
  const planHasNewsletters = (plan?.limits.subscribers ?? 0) > 0;

  let blockedReason: BlockedReason | null = null;
  if (lapsed) blockedReason = "subscription_lapsed";
  else if (!planHasNewsletters) blockedReason = "plan_excludes_newsletters";

  return {
    ...base,
    onTrial: false,
    comped,
    maySendCampaigns: blockedReason === null,
    daysLeft: null,
    blockedReason,
  };
}

/**
 * What to tell the account holder. Addressed to them, never to their customer,
 * and it always names the thing they can do about it.
 */
export function describeBlock(reason: BlockedReason): string {
  switch (reason) {
    case "trial_expired":
      return "Your free trial has ended. Choose a plan to start sending newsletters again — your inbox and everything in it is untouched.";
    case "trial_ticket_limit":
      return `Your trial covers ${TRIAL_LIMITS.tickets} conversations and you have reached that. Your customers' messages are still arriving and still safe; choose a plan to send newsletters again.`;
    case "trial_subscriber_limit":
      return `Your trial covers ${TRIAL_LIMITS.subscribers} subscribers and you have reached that. New signups are still being confirmed and kept; choose a plan to send to them.`;
    case "beta_subscriber_limit":
      return `Beta testing covers ${BETA_LIMITS.subscribers} subscribers and you have reached that. New signups are still being confirmed and kept; choose a plan to send to them.`;
    case "subscription_lapsed":
      return "We could not renew your subscription, so newsletter sending is paused. Your inbox is working normally and nothing has been deleted. Update your card to start sending again.";
    case "subscription_paused":
      return "Your subscription is paused, so newsletter sending is paused too. Your inbox is working normally and nothing has been deleted. Sending starts again when the subscription resumes.";
    case "subscription_unmapped":
      return "We could not match your subscription to a plan, so newsletter sending is paused until we have checked it. Your inbox is working normally and nothing has been deleted. Manage billing or contact Postbox support.";
    case "plan_excludes_newsletters":
      return "Newsletters are not part of your current plan. Upgrade to Growth to send them.";
  }
}

/**
 * Should the dashboard nag, and how loudly?
 *
 * Deliberately gradual. A trial that ends without warning and then simply
 * refuses to work is how somebody finds out they have lost a fortnight — so
 * the banner appears with a week to go and gets more prominent, rather than
 * appearing for the first time on the day it breaks.
 */
export function trialNotice(
  e: Entitlement,
): { tone: "info" | "warn" | "block"; message: string } | null {
  if (e.blockedReason) {
    return { tone: "block", message: describeBlock(e.blockedReason) };
  }
  if (!e.onTrial || e.daysLeft === null) return null;
  if (e.daysLeft > 7) return null;

  return {
    tone: e.daysLeft <= 3 ? "warn" : "info",
    message:
      e.daysLeft === 1
        ? "Last day of your free trial. Choose a plan to keep sending newsletters."
        : `${e.daysLeft} days left of your free trial.`,
  };
}

/**
 * The sidebar's plan card.
 *
 * ── THIS REPLACES A CARD THAT WAS LYING ──
 * It used to be a fixed block reading "Plans and billing aren't built yet, so
 * there is nothing to upgrade to", above a permanently disabled button. That
 * was true when it was written and had been false for some time: checkout, the
 * customer portal, the Stripe webhook, the `plan` column and /settings/billing
 * all exist. So the one component every signed-in person sees on every screen
 * was telling them they could not pay for a product they may already be paying
 * for — and the control that would have taken them to billing was dead.
 *
 * Hard-coded copy about what does not exist yet is a claim with an expiry date
 * and nothing to remind anybody when it passes. Deriving the card from
 * entitlement means it cannot go stale again: if the plan changes, this
 * changes.
 *
 * ── QUIET, BECAUSE THE BANNER IS THE LOUD ONE ──
 * TrialBanner already interrupts across the top when a trial is nearly out or
 * sending has stopped. This card is permanent furniture, so it states the plan
 * and offers a way to billing without arguing. The one case it raises its
 * voice for is a lapsed subscription, because that is somebody's card having
 * failed — they want to see it wherever they are, not only on the days the
 * banner happens to fire.
 */
export function planCard(e: Entitlement): {
  title: string;
  body: string;
  cta: string;
  /** Draws attention. Only ever set when there is something to act on. */
  urgent: boolean;
} {
  if (e.comped) {
    return {
      title: "Postbox",
      body: "Your workspace has full access with nothing to pay.",
      cta: "See plans",
      urgent: false,
    };
  }

  // Before the trial: a paused subscription is on the 'trial' plan, and
  // "Trial ended, choose a plan" would send them to a checkout that refuses
  // them for holding a subscription already.
  if (e.blockedReason === "subscription_paused") {
    return {
      title: "Subscription paused",
      body: "Newsletter sending is paused until it resumes. Your inbox is unaffected.",
      cta: "Manage billing",
      urgent: false,
    };
  }
  if (e.blockedReason === "subscription_unmapped") {
    return {
      title: "Subscription needs checking",
      body: "Newsletter sending is paused until we confirm your plan.",
      cta: "Manage billing",
      urgent: true,
    };
  }

  if (e.plan === "trial") {
    // daysLeft is null only when the trial is over, so onTrial carries it.
    if (e.onTrial) {
      const days = e.daysLeft ?? 0;
      return {
        title: "Free trial",
        body:
          days === 1
            ? "Last day of your trial. Your inbox keeps working either way."
            : `${days} days left. Your inbox keeps working either way.`,
        cta: "See plans",
        urgent: false,
      };
    }
    return {
      title: "Trial ended",
      body: "Choose a plan to send newsletters again. Your inbox is unaffected.",
      cta: "Choose a plan",
      urgent: true,
    };
  }

  if (e.plan === "beta") {
    return e.blockedReason === null
      ? {
          title: "Beta tester",
          body: "Free while you test Postbox, with no end date.",
          cta: "See plans",
          urgent: false,
        }
      : {
          title: "Beta tester",
          body: `You have reached ${BETA_LIMITS.subscribers} subscribers, so newsletters are paused. Your inbox is unaffected.`,
          cta: "Choose a plan",
          urgent: true,
        };
  }

  const plan = planById(e.plan);
  if (e.blockedReason === "subscription_lapsed") {
    return {
      title: plan ? `Postbox ${plan.name}` : "Postbox",
      body: "We could not take your last payment, so sending is paused.",
      cta: "Update your card",
      urgent: true,
    };
  }

  return {
    title: plan ? `Postbox ${plan.name}` : "Postbox",
    body: plan
      ? plan.tagline
      : "Your subscription is active.",
    cta: "Manage billing",
    urgent: false,
  };
}
