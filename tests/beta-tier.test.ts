import { describe, expect, it } from "vitest";
import { billingState, describePlan, planRollup } from "@/app/(admin)/admin/billing-rollup";
import {
  decideOutbound,
  dailyCapFor,
  OUTBOUND_POLICY,
  TRIAL_DAILY_OUTBOUND_CAP,
  type OutboundKind,
} from "@/lib/outbound-gate";
import {
  BETA_LIMITS,
  GRANTABLE,
  PLANS,
  TRIAL_LIMITS,
  TRIAL_SEATS,
  hasNewsletters,
  isUnpaid,
  seatsForPlan,
} from "@/lib/pricing";
import { importRefusal } from "@/lib/subscriber-import";
import {
  describeBlock,
  entitlement,
  planCard,
  trialNotice,
  type WorkspaceBilling,
} from "@/lib/trial";
import { dueTrialReminder } from "@/lib/trial-reminder";
import { emailAllowance } from "@/lib/usage";

/**
 * Beta testers (10 Dec 2026): free, a little more than a trial, and no end
 * date. The newsletter cap has its own file, tests/newsletter-cap.test.ts, and
 * what Stripe does to one is in tests/db/stripe-webhook.test.ts.
 */

const NOW = new Date("2026-12-10T12:00:00Z");
const YEARS_AGO = new Date("2020-01-01T00:00:00Z");

const beta = (over: Partial<WorkspaceBilling> = {}): WorkspaceBilling => ({
  plan: "beta",
  // Long past any trial, and it must not matter.
  trialStartedAt: YEARS_AGO,
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  currentPeriodEnd: null,
  ...over,
});
const ent = (subscribers = 0, tickets = 0) => entitlement(beta(), { subscribers, tickets }, NOW);

describe("what a beta tester has", () => {
  it("is more than a trial, number for number", () => {
    expect(BETA_LIMITS.subscribers).toBeGreaterThan(TRIAL_LIMITS.subscribers);
    expect(BETA_LIMITS.emails).toBeGreaterThan(TRIAL_LIMITS.emails);
    expect(BETA_LIMITS.seats).toBeGreaterThan(TRIAL_SEATS);
    expect(emailAllowance("beta")).toBe(BETA_LIMITS.emails);
    expect(seatsForPlan("beta").allowed).toBe(BETA_LIMITS.seats);
    expect(seatsForPlan("beta").upgradeTo?.name).toBe("Business");
    expect(hasNewsletters("beta")).toBe(true);
    expect(isUnpaid("beta")).toBe(true);
  });

  it("is never for sale: not in PLANS, so not on the pricing page or in checkout", () => {
    expect(PLANS.map((p) => p.id)).not.toContain("beta");
    expect(GRANTABLE.map((p) => p.id)).toContain("beta");
  });

  it("never runs out, however old the workspace or busy its inbox", () => {
    const e = ent(0, 99_999);
    expect(e).toMatchObject({
      onTrial: false,
      comped: false,
      maySendCampaigns: true,
      daysLeft: null,
      blockedReason: null,
    });
    expect(trialNotice(e)).toBeNull();
  });

  it("stops newsletters at the subscriber limit, in words of its own", () => {
    expect(ent(BETA_LIMITS.subscribers - 1).maySendCampaigns).toBe(true);
    const full = ent(BETA_LIMITS.subscribers);
    expect(full.blockedReason).toBe("beta_subscriber_limit");
    expect(full.mayReceive).toBe(true);
    expect(describeBlock("beta_subscriber_limit")).toContain(String(BETA_LIMITS.subscribers));
    expect(describeBlock("beta_subscriber_limit")).not.toMatch(/trial/i);
  });

  it("holding a subscription we cannot match to a plan is not read as more beta", () => {
    const e = entitlement(
      beta({ stripeSubscriptionId: "sub_1", subscriptionStatus: "active" }),
      { subscribers: 0, tickets: 0 },
      NOW,
    );
    expect(e.blockedReason).toBe("subscription_unmapped");
  });

  it("the plan card says beta, not comped and not a countdown", () => {
    const card = planCard(ent());
    expect(card.title).toBe("Beta tester");
    expect(card.urgent).toBe(false);
    expect(card.body).not.toMatch(/days? left|trial|full access/i);
    expect(planCard(ent(BETA_LIMITS.subscribers)).urgent).toBe(true);
  });

  it("is never emailed about a trial ending", () => {
    const c = {
      id: 3,
      name: "Tester",
      plan: "beta",
      // Would be the last day of a trial.
      trialStartedAt: new Date(NOW.getTime() - 29.5 * 86_400_000),
      ownerEmail: "a@example.com",
      pending: false,
      memberCount: 1,
    } as const;
    expect(dueTrialReminder(c, NOW)).toBeNull();
    // The same workspace on a trial would be, or this proves nothing.
    expect(dueTrialReminder({ ...c, plan: "trial" }, NOW)).not.toBeNull();
  });
});

describe("sending", () => {
  it("has the trial's daily cap, on the kinds that have one", () => {
    expect(dailyCapFor(ent())).toBe(TRIAL_DAILY_OUTBOUND_CAP);
  });

  it("at the subscriber limit, stops marketing mail only", () => {
    const full = ent(BETA_LIMITS.subscribers);
    for (const kind of Object.keys(OUTBOUND_POLICY) as OutboundKind[]) {
      const d = decideOutbound({ kind, paused: false, entitlement: full, usedThisMonth: 0 });
      expect(d.ok, kind).toBe(!OUTBOUND_POLICY[kind].billing);
    }
  });
});

describe("importing a list", () => {
  const base = {
    plan: "beta",
    trialEnded: false,
    subscribedNow: 50,
    selfServeImportedToday: 0,
    asOperator: false,
    contactEmail: "hello@postbox.help",
  } as const;

  it("may come up to the limit and not reach it, as on a trial", () => {
    const room = BETA_LIMITS.subscribers - base.subscribedNow;
    expect(importRefusal({ ...base, newCount: room - 1 })).toBeNull();
    const refused = importRefusal({ ...base, newCount: room });
    expect(refused).toContain(`at ${BETA_LIMITS.subscribers}`);
    expect(refused).not.toMatch(/trial/i);
  });
});

describe("the console", () => {
  const row = { plan: "beta", stripeSubscriptionId: null, currentPeriodEnd: null } as const;

  it("calls it Beta, not comped", () => {
    expect(billingState(row, NOW)).toBe("beta");
    expect(describePlan(row, NOW)).toBe("Beta");
  });

  it("counts it on its own line and never as money", () => {
    const out = planRollup([row, row], NOW);
    expect(out.rows.find((r) => r.plan === "beta")).toMatchObject({ workspaces: 2, mrr: 0, comped: 0 });
    expect(out.comped).toBe(0);
    expect(out.trials).toBe(0);
  });
});
