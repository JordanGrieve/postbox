import type Stripe from "stripe";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { workspaces, type PlanState } from "@/db/schema";
import { stripeClient } from "@/lib/stripe";
import { planForPriceId } from "@/lib/stripe";
import { closeOpenCheckouts, hasEnded } from "@/lib/checkout-session";
import {
  claimStripeEvent,
  markStripeEventDone,
  releaseStripeEvent,
  type StripeEventClaim,
} from "@/lib/stripe-events";

/**
 * Stripe webhooks: the only thing that grants a paid plan.
 *
 * ── THE SIGNATURE IS THE WHOLE OF THE AUTHORISATION ──
 * This endpoint is public and it upgrades accounts. Without signature
 * verification it is a free-upgrade button that anybody who can read the URL
 * may press. Same discipline as app/api/webhooks/resend: verify first, parse
 * second, and never trust a field from an unverified body.
 *
 * It FAILS CLOSED. With no STRIPE_WEBHOOK_SECRET set, every request is
 * refused — an unconfigured deployment must not process billing events on
 * trust. That is the same choice the Resend webhook makes about its signing
 * secret.
 *
 * ── WHY THE PLAN IS DERIVED FROM THE PRICE, NOT SENT ──
 * The event says which Price was bought. planForPriceId maps that to one of
 * ours, and returns null for anything unrecognised. On null we grant nothing
 * and log loudly: granting a plan on an unknown price is how a £12
 * subscription becomes Business access. The subscription's id and status are
 * still kept on a trial workspace, so checkout cannot bill it a second time.
 *
 * ── ONCE, AND IN ANY ORDER ──
 * Stripe retries, and delivers events out of order. Two rules, since
 * 28 Nov 2026:
 *
 *  1. Each event id is applied once, and different events for one subscription
 *     are serialized until its state is re-read and applied.
 *     lib/stripe-events.ts claims the event and subscription ids before the
 *     handler runs and stamps the event after; a failure releases the claim
 *     and answers 500, so Stripe's retry applies it then.
 *  2. The event is a NOTIFICATION, not the data. Every event re-reads the
 *     subscription from Stripe and applies what Stripe holds now — the
 *     subscription events used to apply their own payload, so a delayed
 *     "active" arriving after "canceled" re-activated an ended plan. Re-reading
 *     over comparing `created`: created is whole seconds, and two updates in
 *     one second would still be a coin toss.
 *
 * Every write is a full overwrite of the billing columns, never an increment
 * or an extension, so even a re-run converges. There is no "add a month"
 * anywhere, deliberately.
 *
 * ── NO INVOICE EVENTS ──
 * The app reads plan, subscription status and current_period_end, all of
 * them from the subscription. A renewal that moves the period, or a failed
 * payment that makes it past_due, also sends customer.subscription.updated,
 * which re-reads all three. An invoice handler would write the same columns
 * from a second source and add a second ordering problem for nothing.
 *
 * ── PAUSED AND RESUMED (5 Dec 2026) ──
 * Stripe sends customer.subscription.paused and .resumed when the status
 * moves into and out of `paused`, and says to revoke and restore access on
 * them. It documents an accompanying .updated only for a pause or resume in
 * the customer portal, not for the pause endpoint, a trial ending without a
 * card, or the automatic pause after failed payments. So both are handled
 * here, and like every other event they only prompt a re-read. Each must
 * also be ticked on the endpoint in the Stripe dashboard, or Stripe never
 * sends them.
 */

export const dynamic = "force-dynamic";

/** The events this endpoint acts on. Everything else is acknowledged. */
const HANDLED = new Set<string>([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

export async function POST(req: Request): Promise<Response> {
  const stripe = stripeClient();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!stripe || !secret) {
    console.error(
      "[stripe-webhook] refusing: %s not configured",
      !stripe ? "STRIPE_SECRET_KEY" : "STRIPE_WEBHOOK_SECRET",
    );
    return new Response("Not configured", { status: 503 });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });

  // The RAW body. Stripe signs the exact bytes, so anything that re-serialises
  // the payload — req.json() and back — invalidates a perfectly good signature
  // and produces a mystery 400.
  const raw = await req.text();

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(raw, signature, secret);
  } catch (err) {
    console.warn(
      "[stripe-webhook] bad signature: %s",
      err instanceof Error ? err.message : "unknown",
    );
    return new Response("Bad signature", { status: 400 });
  }

  // Everything else is acknowledged and ignored, and not recorded. Returning
  // a non-2xx for an event we simply do not handle makes Stripe retry it
  // forever and eventually disable the endpoint — taking the events we DO
  // handle down with it.
  if (!HANDLED.has(event.type)) return new Response("ok", { status: 200 });

  let claim: StripeEventClaim;
  try {
    claim = await claimStripeEvent(
      event.id,
      event.type,
      subscriptionIdForEvent(event),
    );
  } catch (err) {
    console.error(
      "[stripe-webhook] could not record %s: %s",
      event.id,
      err instanceof Error ? err.message : "unknown",
    );
    return new Response("Handler error", { status: 500 });
  }
  if (claim === "done") return new Response("duplicate", { status: 200 });
  // Another delivery is applying it right now. Not a 200: that one could
  // still fail, and Stripe may take a 200 on any delivery as the event done.
  if (claim === "busy") return new Response("In progress", { status: 409 });

  try {
    await applyEvent(stripe, event);
  } catch (err) {
    // 500 so Stripe retries, and the claim released so the retry is not
    // mistaken for a duplicate. A transient database failure must not
    // silently lose somebody's upgrade.
    console.error(
      "[stripe-webhook] handler failed for %s: %s",
      event.type,
      err instanceof Error ? err.message : "unknown",
    );
    await releaseStripeEvent(event.id).catch((releaseErr: unknown) => {
      // The claim goes stale on its own and the next delivery takes it over.
      console.error("[stripe-webhook] could not release %s:", event.id, releaseErr);
    });
    return new Response("Handler error", { status: 500 });
  }

  try {
    await markStripeEventDone(event.id);
  } catch (err) {
    // Applied, just not stamped. 200 all the same: a redelivery after the
    // claim goes stale re-reads the subscription and writes the same thing.
    console.error("[stripe-webhook] applied %s but could not stamp it:", event.id, err);
  }
  return new Response("ok", { status: 200 });
}

/** The id is enough to serialize every event path before re-reading Stripe. */
function subscriptionIdForEvent(event: Stripe.Event): string | null {
  switch (event.type) {
    case "checkout.session.completed": {
      const subscription = event.data.object.subscription;
      return typeof subscription === "string"
        ? subscription
        : subscription?.id ?? null;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      return event.data.object.id;
    default:
      return null;
  }
}

/**
 * Apply one handled event: find the workspace and the subscription it names,
 * then write that subscription AS STRIPE HOLDS IT NOW. Throws to have the
 * event retried.
 */
async function applyEvent(stripe: Stripe, event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const workspaceId = Number(session.client_reference_id);
      const subscriptionId =
        typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id;

      if (!Number.isInteger(workspaceId) || !subscriptionId) {
        console.warn(
          "[stripe-webhook] checkout.session.completed with no workspace or subscription",
        );
        return;
      }

      // Re-fetch rather than trusting the session's expanded shape: the
      // subscription is the source of truth for period end and status, and
      // a session can complete before the subscription is fully settled.
      const sub = await currentSubscription(stripe, subscriptionId);
      if (!sub) return;
      await applySubscription(workspaceId, sub);
      // After the plan is granted, so a failure here cannot hold it back. It
      // throws if one is left open, and the retry writes the same plan again.
      // Not for one that has since ended: a late retry would close the
      // checkout of somebody buying again.
      const customer =
        typeof session.customer === "string" ? session.customer : session.customer?.id;
      if (customer && !hasEnded(sub.status)) await closeOpenCheckouts(stripe, customer);
      return;
    }

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed": {
      // The payload is a snapshot from when the event was created, which may
      // be older than one already applied. Only its id is used.
      const sub = await currentSubscription(stripe, event.data.object.id);
      if (!sub) return;
      // These arrive with no checkout session, which is why the workspace id
      // is written into subscription metadata at checkout time.
      const workspaceId = Number(sub.metadata?.workspaceId);
      if (!Number.isInteger(workspaceId)) {
        console.warn(
          "[stripe-webhook] %s with no workspaceId in metadata (sub %s)",
          event.type,
          sub.id,
        );
        return;
      }
      await applySubscription(workspaceId, sub);
      return;
    }

    default:
      return;
  }
}

/**
 * The subscription as Stripe holds it now. A canceled subscription is still
 * returned (status "canceled"), which is how an ending is applied. Null only
 * when Stripe has no such subscription at all, which retrying cannot change;
 * anything else throws so the event is retried.
 */
async function currentSubscription(
  stripe: Stripe,
  id: string,
): Promise<Stripe.Subscription | null> {
  try {
    return await stripe.subscriptions.retrieve(id);
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "resource_missing") {
      console.warn("[stripe-webhook] subscription %s no longer exists at Stripe", id);
      return null;
    }
    throw err;
  }
}

/**
 * Write a subscription's current state onto the workspace.
 *
 * A full overwrite, always. See the idempotency note above.
 */
async function applySubscription(
  workspaceId: number,
  sub: Stripe.Subscription,
): Promise<void> {
  /*
    ── ONLY THE WORKSPACE'S OWN SUBSCRIPTION ──
    Every write below is conditional on the workspace having no subscription
    yet, or having THIS one. Until 21 Nov 2026 any subscription event naming
    the workspace in its metadata was applied: a second subscription (opened
    by the old "Change plan" double-checkout, or by hand in the Stripe
    dashboard) ending would drop a paying workspace to trial while the first
    was still being charged. In the WHERE rather than read-then-write, so two
    events racing cannot both pass a check that was true a moment ago.

    ── AN ENDING ONLY ENDS ITS OWN ──
    "No subscription yet" lets a NEW subscription be adopted. It must not let
    an ENDED one be applied: once an ending has been written the workspace
    holds no subscription, an operator may then comp it from the console, and
    Stripe retrying any event for the old subscription would re-read it as
    canceled and put the comped workspace back on trial (review, 28 Nov
    2026). An ended subscription is written only where it is still the one
    held; anywhere else there is nothing of it left to undo. A paused one, or
    one on a price we cannot map, grants nothing, so it is adopted only by a
    workspace on 'trial' that holds no subscription: there it takes nothing
    away, and anywhere else it could only take a comp away.

    ── WHAT EACH STATUS MEANS FOR THE PLAN (5 Dec 2026) ──
    Stripe's eight statuses under the pinned API version (lib/stripe.ts,
    2026-10-28.endive). Only `paused` changed meaning on this date.

    Grants the plan. lib/trial.ts then judges access on current_period_end:
     - active: paid up.
     - trialing: a trial at Stripe. Postbox sets none (its trial is its own,
       lib/trial.ts), so this only comes from a subscription made by hand in
       the dashboard. Stripe says it is safe to provision.
     - past_due: a renewal payment failed and Stripe is retrying. Kept on
       purpose (db/schema.ts): a failed card must not lock somebody out the
       same afternoon.
     - unpaid: retries ran out and the Stripe setting says "mark unpaid"
       rather than cancel. Treated like past_due. Stripe's own advice is to
       revoke access here, and it goes on creating (and at once closing) an
       invoice each period, so the period end can keep moving and this can
       grant for as long as that setting holds (reported, not changed,
       5 Dec 2026).
     - incomplete: the first payment has not gone through yet. Stripe gives
       it 23 hours, then makes it incomplete_expired.

    Ended. Back to 'trial' (a beta tester stays one: see `granted`), and the
    subscription is let go:
     - canceled, incomplete_expired: both final.

    Paused. The plan goes the same way, but the subscription is KEPT:
     - paused: no invoices and no new periods until it resumes. Stripe pauses
       on the pause endpoint, in the customer portal (at the end of the paid
       period), when a trial ends with no card, and after failed payments if
       that is switched on. The portal and failed-payment pauses are opt-in
       and off today. Until 5 Dec 2026 a paused subscription went on granting
       its plan. Kept, not let go, because it is still this workspace's and
       can resume. Holding it refuses a second checkout (lib/stripe.ts
       checkoutRefusal), which would bill twice once it resumed, and an
       operator comp (compPlanAction) of a workspace Stripe may start
       billing again; and it is what lets the resume be applied here. A
       workspace on 'trial' that holds a subscription is how lib/trial.ts
       tells one from a lapsed trial; the stored status then says whether
       it is paused or on a price we could not map.
  */
  const ended = hasEnded(sub.status);
  const paused = sub.status === "paused";
  const grants = !ended && !paused;
  const item = sub.items.data[0];
  const priceId = item?.price?.id;
  const plan = priceId ? planForPriceId(priceId) : null;
  const canAdoptRecognizedPlan = grants && plan !== null;
  const canRetainTrialSubscription = !ended && (paused || !plan);
  // A first payment that has not gone through takes nothing from a beta tester:
  // adopted, it would end on 'trial' if the card never worked. The event that
  // makes it active adopts it.
  const unpaid = sub.status === "incomplete";
  const subscriptionOwnership = canAdoptRecognizedPlan
    ? or(
        and(
          isNull(workspaces.stripeSubscriptionId),
          ...(unpaid ? [ne(workspaces.plan, "beta")] : []),
        ),
        eq(workspaces.stripeSubscriptionId, sub.id),
      )
    : canRetainTrialSubscription
      ? or(
          eq(workspaces.stripeSubscriptionId, sub.id),
          and(isNull(workspaces.stripeSubscriptionId), eq(workspaces.plan, "trial")),
          // A beta tester who bought at a price we cannot map: they may buy,
          // so they must not be charged twice either. Never a paused one:
          // it grants nothing, and holding it would stop their newsletters.
          ...(paused
            ? []
            : [and(isNull(workspaces.stripeSubscriptionId), eq(workspaces.plan, "beta"))]),
        )
      : eq(workspaces.stripeSubscriptionId, sub.id);
  const owns = and(eq(workspaces.id, workspaceId), subscriptionOwnership);

  // An unrecognised active price is not an upgrade. Retain its id only on an
  // unowned trial or beta so checkout cannot bill them again and a later recognized
  // webhook can reconcile it; never replace an operator comp. Paused and
  // ended states still revoke access below even when the price is unknown.
  if (!plan && grants) {
    console.error(
      "[stripe-webhook] unrecognised price %s on subscription %s — plan NOT granted",
      priceId ?? "(none)",
      sub.id,
    );
    const touched = await db
      .update(workspaces)
      .set({ stripeSubscriptionId: sub.id, subscriptionStatus: sub.status })
      .where(owns)
      .returning({ id: workspaces.id });
    if (touched.length === 0) await reportNotOurs(workspaceId, sub);
    return;
  }
  if (!plan) {
    console.error(
      "[stripe-webhook] unrecognised price %s on %s subscription %s — access still revoked",
      priceId ?? "(none)",
      sub.status,
      sub.id,
    );
  }

  // A subscription that has ended, or is paused, returns the workspace to
  // 'trial'. The trial clock is NOT reset — trialStartedAt is untouched — so
  // a lapsed customer does not receive a fresh fortnight by cancelling or
  // pausing. lib/trial.ts will find that trial long expired, or the paused
  // subscription still held, and block sending, which is correct: they had
  // the trial, then they paid, then they stopped. (`grants` is decided above,
  // where it also narrows which workspace an ending or a pause may touch.)
  //
  // A beta tester stays one (10 Dec 2026). A workspace still on 'beta' here
  // holds a subscription at a price we never mapped, so it gave them nothing,
  // and losing it must not cost them what they already had. One whose price
  // we did map left 'beta' for that plan, and ends on 'trial' like anybody.
  // In the statement, so it is judged on the row being written.
  const granted =
    grants && plan
      ? plan
      : sql<PlanState>`CASE WHEN ${workspaces.plan} = 'beta' THEN 'beta' ELSE 'trial' END`;

  // `current_period_end` lives on the subscription ITEM in recent API
  // versions, not on the subscription. Reading it off the wrong object yields
  // undefined, which would look exactly like a lapsed subscription and cut off
  // a paying customer.
  const periodEnd = item?.current_period_end ?? null;

  const updated = await db
    .update(workspaces)
    .set({
      plan: granted,
      stripeSubscriptionId: ended ? null : sub.id,
      subscriptionStatus: sub.status,
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
    })
    .where(owns)
    .returning({ id: workspaces.id, plan: workspaces.plan });

  if (updated.length === 0) {
    await reportNotOurs(workspaceId, sub);
    return;
  }

  console.log(
    "[stripe-webhook] workspace %d → plan=%s status=%s",
    workspaceId,
    updated[0].plan,
    sub.status,
  );
}

/** Statuses under which somebody is being charged, or is being asked to pay. */
const CHARGING: ReadonlySet<Stripe.Subscription.Status> = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
]);

/**
 * Acknowledged, not applied: the workspace is on a different subscription, or
 * a comped plan, or no longer exists. 200 all the same, so Stripe does not retry it.
 *
 * ── SOMEBODY MAY BE PAYING TWICE (23 Dec 2026) ──
 * If Stripe is still charging for the one ignored, a person has to cancel and
 * refund it, and until now only a warning in the log said so.
 * lib/checkout-session.ts stops Postbox selling a second; this is for one
 * that got through all the same. One made by hand in the dashboard is only
 * seen here if it was given a workspaceId in its metadata. Never cancelled here:
 * which of the two to keep is a person's call. One Sentry issue per
 * subscription, ids only.
 */
async function reportNotOurs(workspaceId: number, sub: Stripe.Subscription): Promise<void> {
  const subId = sub.id;
  console.warn(
    "[stripe-webhook] ignored subscription %s: workspace %d is on a different subscription, or gone",
    subId,
    workspaceId,
  );
  if (!CHARGING.has(sub.status)) return;
  try {
    const Sentry = await import("@sentry/nextjs");
    Sentry.withScope((scope) => {
      scope.setFingerprint(["stripe-charging-ignored-subscription", subId]);
      scope.setLevel("error");
      scope.setTag("alert_kind", "stripe_double_subscription");
      scope.setTag("workspace_id", String(workspaceId));
      scope.setContext("stripe", { subscription: subId, status: sub.status });
      Sentry.captureMessage(
        `Stripe is charging for subscription ${subId}, but workspace ${workspaceId} is not on it`,
        "error",
      );
    });
  } catch (err) {
    // The event is dealt with whether or not anybody was told.
    console.error("[stripe-webhook] could not raise the second-subscription alert:", err);
  }
}
