import "server-only";
import Stripe from "stripe";
import type { PlanId } from "./pricing";

/**
 * Stripe, and the mapping between its ids and ours.
 *
 * ── EVERYTHING HERE IS OPTIONAL AT BOOT ──
 * The keys are read lazily, never at module scope. Reading them at import time
 * would mean any route that transitively touches billing fails to build
 * without a Stripe account — which is how a missing env var takes down the
 * inbox rather than just the checkout button. `stripeClient()` returns null
 * when unconfigured and every caller is expected to handle that, exactly like
 * the campaign deliverer treats an unset delivery mode as "log only" rather
 * than as consent to send.
 */

let cached: Stripe | null = null;

export function stripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function stripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (!cached) {
    cached = new Stripe(key, {
      // Pinned. An unpinned version means Stripe can change the shape of the
      // subscription the webhook re-fetches under a running deployment, and
      // the first anybody knows is a subscription that silently stops being
      // renewed. The webhook payload's own version is set on the endpoint in
      // the Stripe dashboard, not here; the webhook reads only ids from it.
      //
      // Endive since 3 Dec 2026, with stripe 23. Of its breaking release
      // (2026-09-30), the billing items are: Checkout's payment_method_types
      // removed (never sent here), billing_cycle_anchor changed on
      // subscription update and resume (never called here), and a
      // failed_tax_calculation error on subscription create and update. That
      // one only happens with automatic_tax, which checkout does not set:
      // turning it on means handling that error. The rest are Connect,
      // Treasury, Radar and Stripe.js changes.
      apiVersion: "2026-10-28.endive",
      typescript: true,
      // The defaults are 80 seconds and two retries, so a Stripe that hangs
      // would hold a request for four minutes (23 Dec 2026). For each call and
      // each try, not for a whole request, which may make several.
      timeout: 10_000,
      maxNetworkRetries: 1,
    });
  }
  return cached;
}

/**
 * Our plan id → the Stripe Price id, from the environment.
 *
 * Env vars rather than hardcoded ids because test and live mode have entirely
 * different price ids, and hardcoding either guarantees that one of the two
 * environments charges nothing or charges wrongly.
 */
export function stripePriceId(plan: PlanId): string | null {
  const map: Record<PlanId, string | undefined> = {
    starter: process.env.STRIPE_PRICE_STARTER,
    growth: process.env.STRIPE_PRICE_GROWTH,
    business: process.env.STRIPE_PRICE_BUSINESS,
  };
  return map[plan] ?? null;
}

/**
 * Stripe Price id → our plan id.
 *
 * The webhook receives a price, not a plan, so this is what turns "they paid
 * for something" into "they are entitled to Growth". If it returns null the
 * webhook must NOT guess: granting a plan on an unrecognised price is how a
 * £12 subscription becomes Business access.
 */
export function planForPriceId(priceId: string): PlanId | null {
  const pairs: Array<[PlanId, string | undefined]> = [
    ["starter", process.env.STRIPE_PRICE_STARTER],
    ["growth", process.env.STRIPE_PRICE_GROWTH],
    ["business", process.env.STRIPE_PRICE_BUSINESS],
  ];
  for (const [plan, id] of pairs) {
    if (id && id === priceId) return plan;
  }
  return null;
}

/**
 * Postbox operators never touch a client's billing (Jordan's call, 21 Nov
 * 2026). An operator inside a workspace is impersonating, and a checkout
 * started there created the client's Stripe customer with the OPERATOR's
 * email, so receipts and failed-payment notices went to Postbox staff; the
 * portal let them change the card or cancel. Both routes refuse instead.
 *
 * An admin only ever has a workspace through impersonation, so isAdmin is
 * the whole test.
 */
export const OPERATOR_BILLING_REFUSAL =
  "Billing can only be changed by the client. Ask them to do it from their own account.";

export function operatorBillingRefusal(viewer: { isAdmin: boolean }): string | null {
  return viewer.isAdmin ? OPERATOR_BILLING_REFUSAL : null;
}

/**
 * Why a workspace must not open a NEW checkout, or null if it may.
 *
 * Checkout always creates a new subscription. For a workspace that already has
 * one, that is a second, concurrent subscription: billed for both plans, and
 * cancelling either in the portal sends a `deleted` event that drops the
 * workspace to trial while the other is still being paid for. A paying client
 * changes plan in the Stripe portal instead, which updates the one they have.
 *
 * `stripeSubscriptionId` is the signal because the webhook clears it the
 * moment a subscription ends (app/api/webhooks/stripe/route.ts), so non-null
 * means a subscription that has not ended. Null does NOT mean there is none:
 * the webhook lands seconds after the payment. lib/checkout-session.ts asks
 * Stripe for that.
 */
export function checkoutRefusal(ws: {
  stripeSubscriptionId: string | null;
}): string | null {
  if (!ws.stripeSubscriptionId) return null;
  return "You already have a subscription. Change plan from Manage billing, so you are not charged twice.";
}
