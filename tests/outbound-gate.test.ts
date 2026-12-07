import { describe, expect, it, vi } from "vitest";
import {
  OUTBOUND_POLICY,
  TRIAL_DAILY_OUTBOUND_CAP,
  DAILY_LANES,
  dailyCapFor,
  decideOutbound,
  describeOutboundRefusal,
  outboundDayBucket,
  refusalStatus,
  welcomeHeldNote,
  type OutboundKind,
} from "@/lib/outbound-gate";
import { checkOutbound, outboundStatus, type OutboundGateDeps } from "@/lib/outbound-gate-store";
import { PROVIDER_DAILY_CAP } from "@/lib/email-quota";
import { TRIAL_LIMITS } from "@/lib/pricing";
import { entitlement, type WorkspaceBilling } from "@/lib/trial";

/**
 * "May this workspace send mail it authors, right now?" — the one question
 * every send asks since 28 Nov 2026 (lib/outbound-gate.ts, and its IO half
 * lib/outbound-gate-store.ts).
 *
 * The entitlements are made by the REAL entitlement() from billing rows, so
 * none of them is a state the product cannot produce.
 */

const NOW = new Date("2026-11-28T15:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const noUsage = { tickets: 0, subscribers: 0 };

const trialRow = {
  plan: "trial",
  trialStartedAt: new Date(NOW.getTime() - 3 * DAY),
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  currentPeriodEnd: null,
} satisfies WorkspaceBilling;

const onTrial = entitlement(trialRow, noUsage, NOW);
const trialEnded = entitlement(
  { ...trialRow, trialStartedAt: new Date(NOW.getTime() - 90 * DAY) },
  noUsage,
  NOW,
);
const starterPaying = entitlement(
  {
    plan: "starter",
    trialStartedAt: new Date(NOW.getTime() - 200 * DAY),
    stripeSubscriptionId: "sub_1",
    subscriptionStatus: "active",
    currentPeriodEnd: new Date(NOW.getTime() + 10 * DAY),
  },
  noUsage,
  NOW,
);
const growthComped = entitlement(
  {
    plan: "growth",
    trialStartedAt: new Date(NOW.getTime() - 200 * DAY),
    stripeSubscriptionId: null,
    subscriptionStatus: null,
    currentPeriodEnd: null,
  },
  noUsage,
  NOW,
);

const ALL_KINDS = Object.keys(OUTBOUND_POLICY) as OutboundKind[];

describe("the fixtures are the states they claim to be", () => {
  it("one live trial, one ended, one paying Starter, one comped Growth", () => {
    expect(onTrial.maySendCampaigns).toBe(true);
    expect(trialEnded.blockedReason).toBe("trial_expired");
    expect(starterPaying.blockedReason).toBe("plan_excludes_newsletters");
    expect(growthComped.comped).toBe(true);
    expect(growthComped.maySendCampaigns).toBe(true);
  });
});

describe("decideOutbound", () => {
  it("an operator's pause refuses every kind of mail", () => {
    for (const kind of ALL_KINDS) {
      const d = decideOutbound({ kind, paused: true, entitlement: growthComped, usedThisMonth: 0 });
      expect(d, kind).toEqual({ ok: false, refusal: { reason: "paused" } });
    }
  });

  it("never stops a reply, acknowledgement, confirmation or invite for billing", () => {
    // THE RULE THAT MATTERS MOST (lib/trial.ts): an ended trial must not stop
    // a business answering the customer in front of it.
    for (const kind of ["reply", "auto_reply", "confirmation", "team_invite"] as const) {
      for (const e of [trialEnded, starterPaying]) {
        const d = decideOutbound({ kind, paused: false, entitlement: e, usedThisMonth: null });
        expect(d, `${kind} / ${e.plan}`).toEqual({ ok: true, monthlyRemaining: null });
      }
    }
  });

  it("stops the welcome when the trial has ended", () => {
    const d = decideOutbound({ kind: "welcome", paused: false, entitlement: trialEnded, usedThisMonth: 0 });
    expect(d).toEqual({ ok: false, refusal: { reason: "billing", blocked: "trial_expired" } });
  });

  it("stops the welcome on a plan without newsletters", () => {
    const d = decideOutbound({ kind: "welcome", paused: false, entitlement: starterPaying, usedThisMonth: 0 });
    expect(d).toEqual({
      ok: false,
      refusal: { reason: "billing", blocked: "plan_excludes_newsletters" },
    });
  });

  it("stops the welcome when the trial's monthly emails are spent, and not one before", () => {
    const at = (used: number) =>
      decideOutbound({ kind: "welcome", paused: false, entitlement: onTrial, usedThisMonth: used });
    expect(at(TRIAL_LIMITS.emails - 1)).toEqual({ ok: true, monthlyRemaining: 1 });
    expect(at(TRIAL_LIMITS.emails)).toEqual({
      ok: false,
      refusal: { reason: "allowance_spent", allowance: TRIAL_LIMITS.emails },
    });
  });

  it("refuses a billing kind whose usage could not be read, rather than calling it unlimited", () => {
    for (const kind of ["welcome", "test_send", "campaign"] as const) {
      const d = decideOutbound({ kind, paused: false, entitlement: growthComped, usedThisMonth: "unreadable" });
      expect(d, kind).toEqual({ ok: false, refusal: { reason: "unavailable" } });
    }
  });

  it("judges a missing entitlement by the trial's allowance, as the campaign path always has", () => {
    const d = decideOutbound({ kind: "campaign", paused: false, entitlement: null, usedThisMonth: 499 });
    expect(d).toEqual({ ok: true, monthlyRemaining: TRIAL_LIMITS.emails - 499 });
  });
});

describe("the daily cap", () => {
  it("caps a trial, counts but never caps a paid or comped workspace", () => {
    expect(dailyCapFor(onTrial)).toBe(TRIAL_DAILY_OUTBOUND_CAP);
    // An ended trial is still a trial: its replies keep working, up to the cap.
    expect(dailyCapFor(trialEnded)).toBe(TRIAL_DAILY_OUTBOUND_CAP);
    expect(dailyCapFor(starterPaying)).toBeNull();
    expect(dailyCapFor(growthComped)).toBeNull();
    expect(dailyCapFor(null)).toBeNull();
  });

  it("lets one trial spend at most half the shared provider's day, across both lanes", () => {
    expect(TRIAL_DAILY_OUTBOUND_CAP * DAILY_LANES.length * 2).toBeLessThanOrEqual(PROVIDER_DAILY_CAP);
  });

  it("covers the tenant-authored kinds, not campaigns or invites", () => {
    const daily = ALL_KINDS.filter((k) => OUTBOUND_POLICY[k].daily).sort();
    expect(daily).toEqual(["auto_reply", "confirmation", "reply", "test_send", "welcome"]);
  });

  it("keeps what a stranger can trigger out of the replies' count", () => {
    // Welcome, confirmation and auto-reply are set off by anybody posting to
    // the workspace's public keys. Sharing a count with replies, 25 scripted
    // signups would refuse every reply the business wrote until midnight.
    const lane = (k: (typeof ALL_KINDS)[number]) => OUTBOUND_POLICY[k].daily;
    expect([lane("reply"), lane("test_send")]).toEqual(["replies", "replies"]);
    expect([lane("welcome"), lane("confirmation"), lane("auto_reply")]).toEqual([
      "automatic",
      "automatic",
      "automatic",
    ]);
  });

  it("is keyed by workspace, lane and UTC day, so it resets at midnight UTC", () => {
    const before = outboundDayBucket(7, "replies", new Date("2026-11-28T23:59:59Z"));
    const after = outboundDayBucket(7, "replies", new Date("2026-11-29T00:00:00Z"));
    expect(before).toBe("outbound:ws:7:replies:2026-11-28");
    expect(after).toBe("outbound:ws:7:replies:2026-11-29");
    expect(outboundDayBucket(8, "replies", NOW)).not.toBe(outboundDayBucket(7, "replies", NOW));
    expect(outboundDayBucket(7, "automatic", NOW)).not.toBe(outboundDayBucket(7, "replies", NOW));
  });
});

describe("what the account holder is told", () => {
  it("a pause names Postbox's address and never an operator's reason", () => {
    const text = describeOutboundRefusal({ reason: "paused" }, "hello@postbox.test");
    expect(text).toContain("hello@postbox.test");
    expect(text).toMatch(/inbox is still receiving/i);
    expect(refusalStatus({ reason: "paused" })).toBe(403);
  });

  it("the cap says when it resets and how to lift it", () => {
    const text = describeOutboundRefusal({ reason: "daily_cap", cap: 25 }, "x@y.z");
    expect(text).toContain("25");
    expect(text).toMatch(/midnight UTC/);
    expect(text).toMatch(/choose a plan/i);
    expect(refusalStatus({ reason: "daily_cap", cap: 25 })).toBe(429);
  });

  it("the welcome's held note says new subscribers are still added", () => {
    for (const refusal of [
      { reason: "paused" } as const,
      { reason: "billing", blocked: "trial_expired" } as const,
      { reason: "daily_cap", cap: 25 } as const,
    ]) {
      expect(welcomeHeldNote(refusal)).toMatch(/New subscribers are still added\.$/);
    }
  });
});

/* ── The IO half, with its IO handed in ─────────────────────────────── */

type Fake = OutboundGateDeps & {
  claimed: { bucket: string; max: number }[];
  alerts: Parameters<OutboundGateDeps["alertDailyCap"]>[0][];
};

function deps(over: {
  paused?: boolean;
  entitlement?: ReturnType<typeof entitlement> | null;
  used?: number | Error;
  /** The count AFTER this claim. */
  countAfterClaim?: number;
  peek?: number;
  pausedThrows?: boolean;
} = {}): Fake {
  const claimed: Fake["claimed"] = [];
  const alerts: Fake["alerts"] = [];
  return {
    claimed,
    alerts,
    isPaused: async () => {
      if (over.pausedThrows) throw new Error("database unreachable");
      return over.paused ?? false;
    },
    entitlement: async () => (over.entitlement === undefined ? onTrial : over.entitlement),
    usedThisMonth: async () => {
      if (over.used instanceof Error) throw over.used;
      return over.used ?? 0;
    },
    claimDaily: async (bucket, max) => {
      claimed.push({ bucket, max });
      return { ok: (over.countAfterClaim ?? 1) <= max };
    },
    peekDaily: async () => over.peek ?? 0,
    alertDailyCap: async (input) => {
      alerts.push(input);
    },
    now: () => NOW,
  };
}

describe("checkOutbound", () => {
  it("takes a slot of a trial's day, capped at the trial figure, for a reply", async () => {
    const d = deps();
    const v = await checkOutbound(42, "reply", d);
    expect(v).toEqual({ ok: true, monthlyRemaining: null });
    expect(d.claimed).toEqual([
      { bucket: outboundDayBucket(42, "replies", NOW), max: TRIAL_DAILY_OUTBOUND_CAP },
    ]);
  });

  it("counts a welcome in the automatic lane, never the replies'", async () => {
    const d = deps();
    await checkOutbound(42, "welcome", d);
    expect(d.claimed).toEqual([
      { bucket: outboundDayBucket(42, "automatic", NOW), max: TRIAL_DAILY_OUTBOUND_CAP },
    ]);
  });

  it("refuses the twenty-sixth, tells the operators, and says why", async () => {
    const d = deps({ countAfterClaim: TRIAL_DAILY_OUTBOUND_CAP + 1 });
    const v = await checkOutbound(42, "auto_reply", d);
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("allowed past the cap");
    expect(v.refusal).toEqual({ reason: "daily_cap", cap: TRIAL_DAILY_OUTBOUND_CAP });
    expect(v.status).toBe(429);
    expect(d.alerts).toEqual([
      {
        workspaceId: 42,
        kind: "auto_reply",
        cap: TRIAL_DAILY_OUTBOUND_CAP,
        bucket: outboundDayBucket(42, "automatic", NOW),
      },
    ]);
  });

  it("counts a paid workspace's sends and never refuses one", async () => {
    // A count past anything plausible, and still allowed: counted, not capped.
    const d = deps({ entitlement: growthComped, countAfterClaim: 10_000 });
    const v = await checkOutbound(42, "reply", d);
    expect(v.ok).toBe(true);
    expect(d.claimed).toHaveLength(1);
    expect(d.claimed[0].max).toBe(Number.MAX_SAFE_INTEGER);
    expect(d.alerts).toEqual([]);
  });

  it("a paused workspace is refused before any slot of the day is spent", async () => {
    const d = deps({ paused: true });
    const v = await checkOutbound(42, "reply", d);
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("a paused workspace was allowed to send");
    expect(v.refusal).toEqual({ reason: "paused" });
    expect(v.status).toBe(403);
    expect(d.claimed).toEqual([]);
  });

  it("a welcome refused for billing spends no slot either", async () => {
    const d = deps({ entitlement: trialEnded });
    const v = await checkOutbound(42, "welcome", d);
    expect(v.ok).toBe(false);
    expect(d.claimed).toEqual([]);
  });

  it("a campaign is not in the day's count, and gets this month's remainder", async () => {
    const d = deps({ entitlement: growthComped, used: 14_000 });
    const v = await checkOutbound(42, "campaign", d);
    expect(v).toEqual({ ok: true, monthlyRemaining: 1_000 });
    expect(d.claimed).toEqual([]);
  });

  it("fails closed when deciding throws", async () => {
    const v = await checkOutbound(42, "reply", deps({ pausedThrows: true }));
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("sent on an unknown answer");
    expect(v.refusal).toEqual({ reason: "unavailable" });
    expect(v.status).toBe(503);
  });

  it("fails closed when this month's usage cannot be read", async () => {
    const v = await checkOutbound(42, "welcome", deps({ used: new Error("timeout") }));
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("an unreadable counter meant unlimited");
    expect(v.refusal).toEqual({ reason: "unavailable" });
  });
});

describe("outboundStatus, for a screen", () => {
  it("never takes a slot", async () => {
    const d = deps({ peek: 3 });
    expect((await outboundStatus(42, "welcome", d)).ok).toBe(true);
    expect(d.claimed).toEqual([]);
  });

  it("reports a trial's spent day as the next send would find it", async () => {
    const spent = await outboundStatus(42, "welcome", deps({ peek: TRIAL_DAILY_OUTBOUND_CAP }));
    const oneLeft = await outboundStatus(42, "welcome", deps({ peek: TRIAL_DAILY_OUTBOUND_CAP - 1 }));
    expect(spent.ok).toBe(false);
    expect(oneLeft.ok).toBe(true);
  });
});

// The store logs every refusal; keep the run quiet without hiding a failure.
vi.spyOn(console, "warn").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});
