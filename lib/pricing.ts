/**
 * The plans, in one place.
 *
 * Pure data and pure functions: no database, no Stripe SDK, no network. The
 * pricing page renders from this, and — once billing exists — the trial and
 * limit checks read the same numbers. Two copies of a plan's limits is how a
 * customer ends up paying for one thing and being allowed another.
 *
 * ── SIGNED OFF, 11 SEPTEMBER 2026 ──
 * Jordan chose "three tiers" on 23 August and confirmed these numbers on
 * 11 September against the cost model in PRICING.md. They are no longer a
 * proposal. A published price is a promise: changing one after somebody has
 * paid is a refund conversation rather than an edit, so treat the three
 * figures below as fixed until there is a reason to migrate customers.
 *
 * The margins they produce, after Stripe's 1.5% + 20p, at the usage each tier
 * is expected to generate: 96.6%, 96.0% and 89.2%. At the ceilings below,
 * the worst case is 87.4%. The working is in PRICING.md §3.
 *
 * ── LIMITS ARE PROMISES, SO KEEP THEM MODEST ──
 * Subscriber allowances cost real money at provider rates and, more
 * importantly, real sending reputation, so nothing here should sell a volume
 * the platform cannot currently deliver. The numbers below are deliberately
 * small.
 *
 * ── WE SELL SUBSCRIBERS AND WE PAY FOR EMAILS ──
 * `emailsPerMonth` exists because those are not the same thing and nothing in
 * the product noticed the difference until 11 September 2026. A thousand
 * subscribers mailed weekly is four thousand emails; mailed daily it is
 * thirty thousand, for the same price on the same plan. The subscriber cap
 * describes the audience a client may hold; this one describes what they may
 * actually spend, and it is the only limit here that corresponds to a line on
 * an invoice we receive.
 *
 * It counts EVERY email leaving on a workspace's behalf, not just campaigns:
 * auto-replies, ticket notifications, agent replies, signup confirmations and
 * the welcome. A limit that counted only the marketing half would be a limit
 * on the cheaper half.
 */

import type { PlanState } from "@/db/schema";

export type PlanId = "starter" | "growth" | "business";

export type Plan = {
  id: PlanId;
  name: string;
  /** Monthly price in whole pounds. */
  price: number;
  /** One line, for the card. Who this is for, not what it contains. */
  tagline: string;
  /** Highlighted card. Exactly one plan may set this. */
  featured: boolean;
  limits: {
    /** People who can sign in to the workspace. */
    seats: number;
    /** Tickets that may be opened per calendar month. */
    ticketsPerMonth: number;
    /**
     * Confirmed subscribers the workspace may hold.
     * 0 means the newsletter side is not included in this plan at all.
     */
    subscribers: number;
    /**
     * Emails the workspace may SEND in a calendar month, of every kind.
     * The only limit here that maps to a cost we actually pay. See the
     * header.
     */
    emailsPerMonth: number;
  };
  features: string[];
};

export const PLANS: Plan[] = [
  {
    id: "starter",
    name: "Starter",
    price: 12,
    tagline: "For a business answering its own email.",
    featured: false,
    limits: { seats: 1, ticketsPerMonth: 500, subscribers: 0, emailsPerMonth: 3_000 },
    features: [
      "Shared inbox for your contact form and support email",
      "Replies that stay in the same thread",
      "Out-of-hours auto-replies",
      "Contact history on every conversation",
      "1 person",
    ],
  },
  {
    id: "growth",
    name: "Growth",
    price: 29,
    tagline: "For a business with a team and a mailing list.",
    featured: true,
    limits: { seats: 3, ticketsPerMonth: 2000, subscribers: 1000, emailsPerMonth: 15_000 },
    features: [
      "Everything in Starter",
      "Newsletters with recorded consent",
      "Up to 1,000 subscribers",
      "Signup forms for your website",
      "Up to 3 people",
    ],
  },
  {
    id: "business",
    name: "Business",
    price: 59,
    tagline: "For a busier inbox and a bigger list.",
    featured: false,
    limits: { seats: 10, ticketsPerMonth: 10000, subscribers: 10000, emailsPerMonth: 80_000 },
    features: [
      "Everything in Growth",
      "Up to 10,000 subscribers",
      "Up to 10 people",
      "Priority support from us",
    ],
  },
];

/**
 * How long a new workspace may use Postbox before choosing a plan.
 *
 * 30 from 11 September 2026, up from 14. The cost model said a fully-used
 * trial is worth about six pence, so the old fortnight was not buying us
 * anything financially — it was only making the product harder to evaluate
 * over a month that contains a real trading cycle.
 */
export const TRIAL_DAYS = 30;

/**
 * Whether Postbox charges VAT. False: Jordan is not VAT-registered
 * (confirmed 22 Nov 2026), so the price on the page is the whole price, and
 * the pricing page says "no VAT added". Registering (the threshold is £90,000
 * of sales a year) means changing this, the copy, and Stripe in one go;
 * tests/pricing-comparison.test.tsx fails if checkout starts adding tax
 * while this still says false.
 */
export const VAT_REGISTERED = false;

/**
 * Usage ceilings during the trial, alongside TRIAL_DAYS.
 *
 * The trial ends on whichever runs out first — time or usage. Both exist for
 * different reasons: the clock stops an abandoned workspace costing us Neon
 * compute forever, and the cap stops somebody running a real business on a
 * free trial indefinitely by signing up again each fortnight.
 *
 * Deliberately generous enough to prove the product and too small to live on.
 */
export const TRIAL_LIMITS = {
  tickets: 100,
  subscribers: 100,
  /**
   * ── THE ONE THAT ACTUALLY STOPS ABUSE ──
   * Added 11 September 2026. The other two caps protect our Neon bill, which
   * the cost model showed was never in danger: a trial using its whole
   * allowance costs about six pence.
   *
   * This one protects something we cannot buy back. Every tenant sends from
   * the same sending reputation, so a trial signed up to use Postbox as a sending
   * platform damages the deliverability of every paying client's mail. Five
   * hundred is comfortably more than anybody evaluating the product needs and
   * comfortably less than a spam run.
   */
  emails: 500,
} as const;

/**
 * People a workspace on trial may have, alongside TRIAL_LIMITS.
 *
 * 3, Growth's allowance, from 28 Nov 2026. It was Starter's 1, which hid the
 * invite button for every trial and made the checklist's "Invite your team"
 * a step nobody on trial could do — so the shared inbox, the thing being
 * sold, could not be tried by more than one person. Not Business's 10: the
 * trial proves the product to a small team, it is not a free Business
 * account for a month.
 *
 * Its own constant rather than a key of TRIAL_LIMITS, whose keys are usage
 * that lib/trial.ts and lib/usage.ts count against.
 */
export const TRIAL_SEATS = 3;

/**
 * A beta tester's allowances (Jordan, 10 Dec 2026): a little more than the
 * trial, no end date, nothing to pay, and a cap on newsletters instead.
 *
 * NOT in PLANS, on purpose. Beta is never sold: it must not reach the pricing
 * page, checkout or the Stripe price map, all of which read PLANS. Only an
 * operator puts a workspace on it: at creation, from the console's New account
 * form, or later (compPlan in lib/trial-controls.ts).
 *
 * No ticket ceiling: the trial's exists to end a trial, and this has no end.
 */
export const BETA_LIMITS = {
  seats: 5,
  subscribers: 250,
  /** Every kind of email, like a plan's emailsPerMonth. */
  emails: 1_500,
  /**
   * Newsletters sent or scheduled in one UTC calendar month. Reaching it
   * stops newsletters only, never welcome emails, replies or receiving. See
   * lib/newsletter-cap.ts for what counts.
   */
  newslettersPerMonth: 4,
} as const;

/**
 * Is this workspace using Postbox without a plan: on the trial, or as a beta
 * tester? A comped workspace is not: it is ON a plan, given away.
 *
 * A Record, so a new PlanState cannot be added without answering here.
 */
const UNPAID = {
  trial: true,
  beta: true,
  starter: false,
  growth: false,
  business: false,
} as const satisfies Record<PlanState, boolean>;

/**
 * What the console may give a workspace for nothing. Beta is only ever
 * offered there, so it is added here rather than to PLANS.
 */
export const GRANTABLE: readonly { id: PlanId | "beta"; name: string }[] = [
  { id: "beta", name: "Beta tester" },
  ...PLANS.map(({ id, name }) => ({ id, name })),
];

export function isUnpaid(plan: PlanState): boolean {
  return UNPAID[plan];
}

/**
 * May this workspace send from its own address? Everybody but a trial: each
 * domain takes one of the places the mail provider's plan allows. Asked when one
 * is added. One that is already working carries on, whatever happens to the plan.
 */
export function hasOwnAddress(plan: PlanState): boolean {
  return plan !== "trial";
}

/** Are newsletters part of what this workspace has? */
export function hasNewsletters(plan: PlanState): boolean {
  if (plan === "trial" || plan === "beta") return true;
  return (planById(plan)?.limits.subscribers ?? 0) > 0;
}

export function planById(id: PlanId): Plan | null {
  return PLANS.find((p) => p.id === id) ?? null;
}

/**
 * Seats a workspace in this billing state may fill, and the smallest plan
 * that would hold one more person (null when none would).
 *
 * The one answer to "how many people" for both the Team page and its invite
 * action, which until 28 Nov 2026 each worked it out — and each read a trial
 * as Starter.
 *
 * `allowed` is null for a plan id this file does not know (the column is
 * text), which seatLimit() in lib/team.ts reads as its absolute ceiling: a
 * bad row should not stop a paying customer adding their own staff.
 */
export function seatsForPlan(plan: PlanState): {
  allowed: number | null;
  upgradeTo: { name: string; seats: number } | null;
} {
  const allowed =
    plan === "trial"
      ? TRIAL_SEATS
      : plan === "beta"
        ? BETA_LIMITS.seats
        : (planById(plan)?.limits.seats ?? null);
  if (allowed === null) return { allowed: null, upgradeTo: null };
  const next = smallestPlanForSeats(allowed + 1);
  return {
    allowed,
    upgradeTo: next ? { name: next.name, seats: next.limits.seats } : null,
  };
}

/**
 * The plan a workspace on this many seats would need.
 *
 * Used when telling somebody why an invite was refused: "Growth allows 3
 * people, Business allows 10" is a more useful sentence than "limit reached".
 * Returns null when no plan is big enough, which is a sales conversation
 * rather than an error.
 */
export function smallestPlanForSeats(seats: number): Plan | null {
  return (
    [...PLANS]
      .sort((a, b) => a.price - b.price)
      .find((p) => p.limits.seats >= seats) ?? null
  );
}

/** Formats a whole-pound monthly price. No currency conversion; GBP only. */
export function formatPrice(price: number): string {
  return `£${price}`;
}
