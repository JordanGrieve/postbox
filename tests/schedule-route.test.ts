import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Campaign, Workspace } from "@/db/schema";
import type { SweepSummary } from "@/lib/campaign-cron";

/**
 * POST /api/campaigns/[id]/schedule, called with a real Request.
 *
 * "Send now" means now (Jordan, 14 Sep 2026: "so wait, when I send it out,
 * it's not straight away, but a set time?"), so the route runs one pass of the
 * send loop itself: for the campaign just armed and no other, for less time
 * than the hourly sweep takes, and never for one booked for later. By then the
 * campaign is armed and the sweep will finish it, so a pass that fails must
 * not be reported as a send that failed.
 *
 * And while Postbox has paused the workspace's sending (28 Nov 2026) nothing
 * is armed: the send loop would refuse every batch, leaving a campaign that
 * says "Scheduled" and can never go. Billing is deliberately NOT refused here,
 * because a campaign armed for next week may be sendable by then.
 *
 * Replaces campaign-send-now.test.ts, which looked for these rules in the
 * route's source text, and schedule-while-paused.test.ts, whose two tests are
 * the last two here.
 */

const h = vi.hoisted(() => ({
  outboundStatus: vi.fn(),
  scheduleCampaign: vi.fn(),
  getCampaign: vi.fn(),
  runCampaignSweep: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_1" }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () =>
    ({
      id: 3,
      name: "Open Door Bakery",
      legalName: "Open Door Bakery Ltd",
      postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
    }) satisfies Partial<Workspace>,
}));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: async () => null }));
vi.mock("@/lib/outbound-gate-store", () => ({ outboundStatus: h.outboundStatus }));
vi.mock("@/lib/campaign-send", () => ({
  scheduleCampaign: h.scheduleCampaign,
  cancelCampaignSchedule: vi.fn(),
  getCampaign: h.getCampaign,
}));
vi.mock("@/lib/campaign-sweep-run", () => ({ runCampaignSweep: h.runCampaignSweep }));

const { POST } = await import("@/app/api/campaigns/[id]/schedule/route");

type Verdict = Awaited<ReturnType<typeof import("@/lib/outbound-gate-store").outboundStatus>>;
type Run = Awaited<ReturnType<typeof import("@/lib/campaign-sweep-run").runCampaignSweep>>;

/** What the hourly sweep allows itself; a button must answer sooner. */
const { SWEEP_DEADLINE_MS } = await import("@/lib/campaign-cron");

const armed = { id: 9, status: "scheduled" } satisfies Partial<Campaign>;
const finished = { id: 9, status: "sent" } satisfies Partial<Campaign>;
const summary = {
  campaigns: 1,
  claimed: 3,
  delivered: 3,
  failed: 0,
  suppressed: 0,
  completed: 1,
  errored: 0,
  putBack: 0,
  more: false,
} satisfies SweepSummary;

async function schedule(scheduledAt?: string) {
  const res = await POST(
    new Request("http://postbox.test/api/campaigns/9/schedule", {
      method: "POST",
      body: JSON.stringify({ scheduledAt }),
    }),
    { params: Promise.resolve({ id: "9" }) },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.outboundStatus.mockResolvedValue({ ok: true, monthlyRemaining: null } satisfies Verdict);
  h.scheduleCampaign.mockResolvedValue(armed);
  h.getCampaign.mockResolvedValue(finished);
  h.runCampaignSweep.mockResolvedValue({ ok: true, summary } satisfies Run);
});

describe("send now", () => {
  it("sends this campaign in the request, and no other, sooner than the sweep gives up", async () => {
    await schedule();
    expect(h.runCampaignSweep).toHaveBeenCalledTimes(1);
    const [options] = h.runCampaignSweep.mock.calls[0]!;
    expect(options.onlyCampaignId).toBe(9);
    expect(options.deadlineMs).toBeLessThan(SWEEP_DEADLINE_MS);
  });

  it("answers with the campaign as it is after the pass, and what the pass did", async () => {
    // It returned the row from before the pass, so a finished campaign showed
    // "Scheduled · Cancel" (22 Nov 2026).
    expect(await schedule()).toMatchObject({
      status: 200,
      body: { immediate: true, campaign: finished, sent: summary },
    });
  });

  it("is still a success when the pass throws, because the sweep will finish it", async () => {
    h.runCampaignSweep.mockRejectedValue(new Error("provider down"));
    expect(await schedule()).toMatchObject({ status: 200, body: { ok: true, sent: null } });
  });

  it("is still a success when the pass refuses to run, for the same reason", async () => {
    h.runCampaignSweep.mockResolvedValue({
      ok: false,
      reason: "not_configured",
      detail: "no sender",
    } satisfies Run);
    expect(await schedule()).toMatchObject({ status: 200, body: { ok: true, sent: null } });
  });

  it("falls back to the armed campaign when it cannot be read again", async () => {
    h.getCampaign.mockRejectedValue(new Error("database blinked"));
    expect(await schedule()).toMatchObject({ status: 200, body: { campaign: armed } });
  });
});

describe("a time in the future", () => {
  it("arms the campaign for then and sends nothing now", async () => {
    const when = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    expect(await schedule(when.toISOString())).toMatchObject({
      status: 200,
      body: { immediate: false, sent: null, campaign: armed },
    });
    expect(h.scheduleCampaign).toHaveBeenCalledWith(3, 9, when);
    expect(h.runCampaignSweep).not.toHaveBeenCalled();
  });
});

describe("a workspace that may not send", () => {
  it("is refused with the pause's words, and nothing is armed", async () => {
    const paused = {
      ok: false,
      refusal: { reason: "paused" },
      message: "Postbox has paused sending from this workspace. Email hello@postbox.test.",
      status: 403,
    } satisfies Verdict;
    h.outboundStatus.mockResolvedValue(paused);

    expect(await schedule()).toEqual({ status: 403, body: { error: paused.message } });
    expect(h.outboundStatus).toHaveBeenCalledWith(3, "campaign");
    expect(h.scheduleCampaign).not.toHaveBeenCalled();
    expect(h.runCampaignSweep).not.toHaveBeenCalled();
  });

  it("goes ahead to arming when the only refusal is billing, which the send loop holds", async () => {
    h.outboundStatus.mockResolvedValue({
      ok: false,
      refusal: { reason: "billing", blocked: "trial_expired" },
      message: "Your free trial has ended.",
      status: 402,
    } satisfies Verdict);
    await schedule();
    expect(h.scheduleCampaign).toHaveBeenCalled();
  });
});
