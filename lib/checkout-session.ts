import "server-only";
import type Stripe from "stripe";

/**
 * Open a subscription checkout that is the only way this customer can pay.
 *
 * ── WHY (23 Dec 2026) ──
 * The one guard was `workspaces.stripe_subscription_id`, and only the webhook
 * writes that, some seconds after the payment. A checkout left open in
 * another tab, or "Choose" pressed again before the webhook landed, sold the
 * same workspace a second subscription, and both were charged. So Stripe is
 * asked, because Stripe knows first.
 *
 * ── CREATE, THEN CLEAR, THEN LOOK ──
 * The order is the whole of it.
 *
 *  1. Create this checkout. Nobody can pay it yet: its URL is not handed over
 *     until every step below has passed.
 *  2. Expire every other open one. Two requests that see each other's
 *     agree which is newest, and only that one survives. An older one
 *     that will not expire may be being paid this second: this one is
 *     withdrawn instead.
 *  3. Only then look for a subscription. Looking first would miss one bought
 *     between the look and the expiry.
 *  4. Check this one is still open. A request that began after step 2 was not
 *     seen there, and will have closed this one.
 *
 * Anything Stripe fails to answer throws, and no URL is handed over.
 */

type Session = Stripe.Checkout.Session;

/** The five Stripe calls made here, so a test can stand in for them typed. */
export type CheckoutStripe = {
  checkout: {
    sessions: {
      create(p: Stripe.Checkout.SessionCreateParams): Promise<Pick<Session, "id" | "created" | "url">>;
      list(
        p: Stripe.Checkout.SessionListParams,
      ): Promise<{ data: Pick<Session, "id" | "created" | "mode">[] }>;
      expire(id: string): Promise<unknown>;
      retrieve(id: string): Promise<Pick<Session, "status">>;
    };
  };
  subscriptions: {
    list(
      p: Stripe.SubscriptionListParams,
      options?: Stripe.RequestOptions,
    ): Promise<{ data: Pick<Stripe.Subscription, "id" | "status">[] }>;
  };
};

export type OpenedCheckout =
  | { ok: true; url: string }
  | { ok: false; status: 409 | 502; error: string };

export const ALREADY_SUBSCRIBED =
  "Stripe already has a subscription for this workspace, so you haven’t been charged again. If you’ve just paid, your plan will change here in a few minutes. If it doesn’t, please get in touch.";

export const ANOTHER_CHECKOUT =
  "Another checkout for this workspace is open or has just been paid, so we haven’t started a second. Try again in a minute.";

/** Over for good: neither can ever take another payment. */
export function hasEnded(status: Stripe.Subscription.Status): boolean {
  return status === "canceled" || status === "incomplete_expired";
}

export async function openOnlyCheckout(
  stripe: CheckoutStripe,
  params: Stripe.Checkout.SessionCreateParams & { customer: string },
): Promise<OpenedCheckout> {
  const { customer } = params;
  const mine = await stripe.checkout.sessions.create(params);
  if (!mine.url) return { ok: false, status: 502, error: "Stripe returned no URL" };

  const others = (await openCheckouts(stripe, customer)).filter((s) => s.id !== mine.id);

  let alone = !others.some((s) => isNewer(s, mine));
  if (alone) {
    const closed = await Promise.all(others.map((s) => expire(stripe, s.id)));
    alone = closed.every((status) => status === "expired");
  }

  const live = await liveSubscription(stripe, customer);
  if (alone && !live) {
    // A newer request may have closed this one while we were looking.
    const now = await stripe.checkout.sessions.retrieve(mine.id);
    if (now.status === "open") return { ok: true, url: mine.url };
  }

  // Its URL was never handed over, so one that will not expire is harmless.
  await expire(stripe, mine.id);
  if (live) {
    console.warn("[checkout] refused: subscription %s is already live at Stripe", live.id);
    return { ok: false, status: 409, error: ALREADY_SUBSCRIBED };
  }
  return { ok: false, status: 409, error: ANOTHER_CHECKOUT };
}

/**
 * The customer's subscription that has not ended, as Stripe has it now.
 * `options` is for a page, which must not wait on a slow Stripe.
 */
export async function liveSubscription(
  stripe: CheckoutStripe,
  customer: string,
  options?: Stripe.RequestOptions,
): Promise<Pick<Stripe.Subscription, "id" | "status"> | null> {
  const { data } = await stripe.subscriptions.list({ customer, limit: 100 }, options);
  return data.find((s) => !hasEnded(s.status)) ?? null;
}

/**
 * Once one checkout is paid, close whatever else is open (the webhook does
 * this). openOnlyCheckout leaves none, but one opened before it existed, or
 * by hand, could still be paid for a day.
 *
 * Throws if one is still open, so that Stripe sends the event again. One that
 * has been paid does not: trying again cannot change that, and the webhook
 * raises an alert when its subscription arrives.
 */
export async function closeOpenCheckouts(stripe: CheckoutStripe, customer: string): Promise<void> {
  const open = await openCheckouts(stripe, customer);
  const closed = await Promise.all(open.map((s) => expire(stripe, s.id)));
  const left = closed.filter((status) => status !== "expired" && status !== "complete").length;
  if (left > 0) throw new Error(`${left} checkout(s) could not be closed`);
}

async function openCheckouts(stripe: CheckoutStripe, customer: string) {
  const { data } = await stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
  return data.filter((s) => s.mode === "subscription");
}

type Ordered = Pick<Session, "id" | "created">;

/** `created` is whole seconds, so the id settles a tie the same way for both. */
function isNewer(a: Ordered, b: Ordered): boolean {
  return a.created !== b.created ? a.created > b.created : a.id > b.id;
}

/** Close it, and say what it is now: "expired" whoever did it, "complete" if it was paid. */
async function expire(stripe: CheckoutStripe, id: string): Promise<Session["status"]> {
  try {
    await stripe.checkout.sessions.expire(id);
    return "expired";
  } catch (err) {
    // Usually because it is no longer open: another request may have expired
    // it first, which is just as good.
    const now = await stripe.checkout.sessions.retrieve(id);
    if (now.status === "expired") return now.status;
    console.warn(
      "[checkout] %s would not expire (%s): %s",
      id,
      now.status,
      err instanceof Error ? err.message : "unknown",
    );
    return now.status;
  }
}
