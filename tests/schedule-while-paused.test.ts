import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/db/schema";

/**
 * "Send now" and scheduling while Postbox has paused the workspace's sending
 * (28 Nov 2026). The send loop refuses every batch of a paused workspace
 * anyway (sendCampaignBatch asks checkOutbound), so arming one would leave a
 * campaign showing "Scheduled" that can never go — the silent failure the
 * pause is meant not to have. The route refuses with the pause's own words.
 *
 * Billing is deliberately NOT refused here: a campaign armed for next week
 * may well be sendable by then, and the send loop holds it until it is.
 */

const h = vi.hoisted(() => ({
  outboundStatus: vi.fn(),
  scheduleCampaign: vi.fn(),
  runCampaignSweep: vi.fn(),
  recordOperatorAction: vi.fn(),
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
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: h.recordOperatorAction }));
vi.mock("@/lib/outbound-gate-store", () => ({ outboundStatus: h.outboundStatus }));
vi.mock("@/lib/campaign-send", () => ({
  scheduleCampaign: h.scheduleCampaign,
  cancelCampaignSchedule: vi.fn(),
  getCampaign: vi.fn(async () => null),
}));
vi.mock("@/lib/campaign-sweep-run", () => ({ runCampaignSweep: h.runCampaignSweep }));

const { POST } = await import("@/app/api/campaigns/[id]/schedule/route");

type Verdict = Awaited<ReturnType<typeof import("@/lib/outbound-gate-store").outboundStatus>>;

function sendNow(): Promise<Response> {
  return POST(
    new Request("http://postbox.test/api/campaigns/9/schedule", {
      method: "POST",
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ id: "9" }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.recordOperatorAction.mockResolvedValue(null);
  h.scheduleCampaign.mockResolvedValue({ error: "no_recipients" });
});

describe("arming a campaign", () => {
  it("is refused with the pause's words while sending is paused, and nothing is armed", async () => {
    const paused = {
      ok: false,
      refusal: { reason: "paused" },
      message: "Postbox has paused sending from this workspace. Email hello@postbox.test.",
      status: 403,
    } satisfies Verdict;
    h.outboundStatus.mockResolvedValue(paused);

    const res = await sendNow();
    const body = (await res.json()) as { error?: string };

    expect(h.outboundStatus).toHaveBeenCalledWith(3, "campaign");
    expect(res.status).toBe(403);
    expect(body.error).toBe(paused.message);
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

    await sendNow();

    expect(h.scheduleCampaign).toHaveBeenCalled();
  });
});
