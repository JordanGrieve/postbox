import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveViewer } from "@/lib/viewer";
import { getWorkspaceEntitlement } from "@/lib/billing-query";
import {
  BETA_LIMITS,
  PLANS,
  TRIAL_DAYS,
  TRIAL_LIMITS,
  TRIAL_SEATS,
  formatPrice,
  planById,
} from "@/lib/pricing";
import { capResets } from "@/lib/newsletter-cap";
import { newsletterUsage } from "@/lib/newsletter-cap-store";
import { describeBlock } from "@/lib/trial";
import { liveSubscription } from "@/lib/checkout-session";
import { OPERATOR_BILLING_REFUSAL, stripeClient, stripeConfigured } from "@/lib/stripe";
import { InfoRow, RowGroup, SettingsHeader } from "../rows";
import { listTeam } from "../team/queries";
import {
  CheckAgainButton,
  ChoosePlanButton,
  CloseWorkspaceRow,
  ManageBillingButton,
} from "./BillingActions";
import PlanCards, { type PlanCard } from "./PlanCards";

export const metadata = { title: "Billing · Settings" };

const count = (n: number) => n.toLocaleString("en-GB");

/**
 * Does Stripe have a subscription we have not been told about? If it cannot
 * say, the plans are offered as usual: checkout asks again, and opens nothing
 * without an answer (lib/checkout-session.ts).
 */
async function paidAtStripe(customer: string): Promise<boolean> {
  const stripe = stripeClient();
  if (!stripe) return false;
  try {
    // Short, because the page waits for this: three seconds of silence, and
    // no retry but the SDK's own one for a dropped connection.
    const live = await liveSubscription(stripe, customer, {
      timeout: 3_000,
      maxNetworkRetries: 0,
    });
    return live !== null;
  } catch (err) {
    console.error("[billing] could not ask Stripe for a subscription:", err);
    return false;
  }
}

/**
 * Settings → Billing: what the workspace is on, how it pays, and how to
 * leave. The plans are cards since 23 Dec 2026 (PlanCards.tsx).
 *
 * Every state is derived, never written: the plan from lib/trial.ts
 * entitlement, payments from whether Stripe is configured and whether this
 * workspace has a subscription.
 *
 * The cards only describe the limits. What holds a workspace to them runs on
 * the server: seats in lib/team-store.ts, sending in lib/outbound-gate.ts,
 * newsletters in lib/newsletter-cap-store.ts, imports in
 * lib/subscriber-import.ts.
 *
 * Cancelling stays one click away for a paying client (Manage opens the Stripe
 * portal): a subscription that can only be cancelled by emailing us is, for a
 * UK consumer, a regulatory problem rather than a design one.
 */
export default async function BillingSettingsPage() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const w = viewer.workspace;

  const e = await getWorkspaceEntitlement(w.id);
  if (!e) redirect("/no-access");

  const beta = e.plan === "beta";
  const plan = e.plan === "trial" || e.plan === "beta" ? null : planById(e.plan);
  const [newsletters, team] = await Promise.all([
    beta ? newsletterUsage(w.id, new Date()) : null,
    listTeam(w.id),
  ]);
  const stripe = stripeConfigured();
  const paying = !e.comped && plan !== null;
  // On the 'trial' plan while its subscription is paused (lib/trial.ts). It
  // still holds that subscription, so checkout would refuse it; the portal is
  // where it is managed.
  const paused = e.blockedReason === "subscription_paused";
  const unmapped = e.blockedReason === "subscription_unmapped";
  // Either way the workspace holds a Stripe subscription, so checkout would
  // refuse it: the portal is offered, never Choose a plan.
  const holdsSubscription = paused || unmapped;

  const getInTouch = (
    <Link prefetch={false} href="/contact" className="stg-biz-inline">
      get in touch
    </Link>
  );

  /*
    ── THE CARDS ──
    The first is what an unpaid workspace has now; it is no plan of ours, so
    PLANS does not hold it (lib/pricing.ts). A workspace on a plan has that
    plan's own card marked instead.
  */
  const people = (allowed: number) => `${team.length} of ${allowed} ${allowed === 1 ? "person" : "people"}`;
  const cards: PlanCard[] = [];
  if (holdsSubscription) {
    cards.push({
      id: "current",
      current: true,
      name: paused ? "Subscription paused" : "Subscription needs checking",
      price: paused ? "Paused in Stripe" : "Billed by Stripe",
      limits: [],
      note: paused
        ? "Update your card, see invoices or cancel — in Stripe."
        : "See invoices or cancel — in Stripe.",
      action: stripe && !viewer.isAdmin ? <ManageBillingButton /> : undefined,
    });
  } else if (beta) {
    cards.push({
      id: "current",
      current: true,
      name: "Beta tester",
      price: "Free",
      limits: [
        people(BETA_LIMITS.seats),
        `Up to ${count(BETA_LIMITS.subscribers)} subscribers`,
        `${newsletters?.used ?? 0} of ${BETA_LIMITS.newslettersPerMonth} newsletters this month`,
        `${count(BETA_LIMITS.emails)} emails a month`,
      ],
      note: `No end date. Newsletters start again on ${capResets(new Date())}.`,
    });
  } else if (!plan) {
    const left = e.daysLeft ?? 0;
    cards.push({
      id: "current",
      current: true,
      name: left > 0 ? "Free trial" : "Free trial — ended",
      price: "Free",
      limits: [
        people(TRIAL_SEATS),
        `Up to ${count(TRIAL_LIMITS.subscribers)} subscribers`,
        `${count(TRIAL_LIMITS.tickets)} conversations`,
        `${count(TRIAL_LIMITS.emails)} emails a month`,
      ],
      note:
        left > 1
          ? `${left} days left of your ${TRIAL_DAYS}-day free trial.`
          : left === 1
            ? "Last day of your free trial."
            : undefined,
    });
  }
  const mayBuy = !plan && !holdsSubscription && stripe && !viewer.isAdmin;
  /*
    ── PAID, BEFORE THE WEBHOOK (23 Dec 2026) ──
    Stripe sends them back here seconds before it tells us, so this page still
    showed the trial and three Choose buttons: it looked as if the payment had
    failed, and invited a second one. Stripe is asked, rather than the
    ?checkout=done it returns with being believed: that stays in a bookmark
    after the subscription has ended. Only a workspace that has started a
    checkout has a customer, so nobody else waits for this.
  */
  const updating =
    mayBuy && w.stripeCustomerId ? await paidAtStripe(w.stripeCustomerId) : false;
  const mayChoose = mayBuy && !updating;
  for (const p of PLANS) {
    const current = p.id === plan?.id;
    cards.push({
      id: p.id,
      name: p.name,
      price: current && e.comped ? "Free" : `${formatPrice(p.price)} a month`,
      current,
      limits: [
        current
          ? people(p.limits.seats)
          : p.limits.seats === 1
            ? "1 person"
            : `Up to ${p.limits.seats} people`,
        p.limits.subscribers === 0
          ? "No newsletters"
          : `Up to ${count(p.limits.subscribers)} subscribers`,
        `${count(p.limits.emailsPerMonth)} emails a month`,
      ],
      note: !current ? undefined : e.comped ? (
        <>Nothing to pay. If that’s a surprise, {getInTouch} and we’ll explain.</>
      ) : (
        "Paid monthly by card. Change plan, update your card, see invoices or cancel — in Stripe."
      ),
      action:
        current && paying && stripe && !viewer.isAdmin ? (
          <ManageBillingButton />
        ) : mayChoose ? (
          <ChoosePlanButton id={p.id} name={p.name} />
        ) : undefined,
    });
  }

  return (
    <div className="stg-wrap">
      <SettingsHeader title="Billing" sub="What you’re on, and how to pay." />

      <section className="stg-biz-group">
        <h2 className="stg-biz-heading">Your plan</h2>
        {updating && (
          <div className="stg-plan-updating">
            <p>
              Stripe has your subscription, and your plan here is updating. It can
              take a minute. If it hasn’t changed in ten, {getInTouch}.
            </p>
            <CheckAgainButton />
          </div>
        )}
        <PlanCards cards={cards} />
        {/* An operator inside the workspace: the billing routes refuse them
            (operatorBillingRefusal), so no card has a button that would fail. */}
        {viewer.isAdmin ? (
          <p className="stg-biz-note stg-biz-note--quiet">{OPERATOR_BILLING_REFUSAL}</p>
        ) : !stripe && !e.comped ? (
          <p className="stg-biz-note stg-biz-note--quiet">
            We don’t take card payments just now. If you’d like to pay, {getInTouch} and
            we’ll sort it out with you directly.
          </p>
        ) : null}
        {/*
          What is blocked, stated plainly — and describeBlock always goes on to
          say what still works, because somebody reading this is worried about
          their customer mail, and the true answer is that it is unaffected.
        */}
        {e.blockedReason && !updating && (
          <dl className="stg-biz">
            <InfoRow
              label="Right now"
              value="Newsletter sending is paused"
              note={describeBlock(e.blockedReason)}
              warn
            />
          </dl>
        )}
      </section>

      {/* The close request refuses operators too; they close from the console. */}
      {!viewer.isAdmin && (
        <RowGroup title="Leaving">
          <CloseWorkspaceRow workspaceName={w.name} email={viewer.email} />
        </RowGroup>
      )}
    </div>
  );
}
