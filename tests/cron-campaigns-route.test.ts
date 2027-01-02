import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SweepSummary } from "@/lib/campaign-cron";

/**
 * GET /api/cron/campaigns: the hourly call that sends every newsletter booked
 * for later. If it stopped running the send loop nothing would fail; the
 * newsletters would just never go. The loop itself is
 * tests/db/campaign-sweep.test.ts, which always names one campaign, so that
 * this call names none is checked here.
 */

const h = vi.hoisted(() => ({
  runCampaignSweep: vi.fn(),
  domains: vi.fn<typeof import("@/lib/sending-domain-store").refreshSendingDomains>(),
  /** The timer the look at the domains races. */
  timer: vi.fn<(ms: number) => Promise<null>>(),
}));
vi.mock("@/lib/campaign-sweep-run", () => ({ runCampaignSweep: h.runCampaignSweep }));
vi.mock("@/lib/sending-domain-store", () => ({ refreshSendingDomains: h.domains }));
vi.mock("node:timers/promises", () => ({ setTimeout: h.timer }));

const { GET } = await import("@/app/api/cron/campaigns/route");

type Run = Awaited<ReturnType<typeof import("@/lib/campaign-sweep-run").runCampaignSweep>>;

const summary = {
  campaigns: 2,
  claimed: 5,
  delivered: 5,
  failed: 0,
  suppressed: 0,
  completed: 2,
  errored: 0,
  putBack: 0,
  more: false,
} satisfies SweepSummary;

const call = (authorization?: string) =>
  GET(
    new Request("https://postbox.test/api/cron/campaigns", {
      headers: authorization ? { authorization } : {},
    }),
  );

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron-test-secret");
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.runCampaignSweep.mockReset();
  h.runCampaignSweep.mockResolvedValue({ ok: true, summary } satisfies Run);
  h.domains.mockReset().mockResolvedValue({ checked: 0, changed: 0 });
  h.timer.mockReset().mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("runs one pass over everything due, and reports what it did", async () => {
  const res = await call("Bearer cron-test-secret");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, ...summary, ownDomains: { checked: 0, changed: 0 } });
  expect(h.runCampaignSweep).toHaveBeenCalledTimes(1);
  const [options] = h.runCampaignSweep.mock.calls[0]!;
  expect(options?.onlyCampaignId).toBeUndefined();
});

it("sends nothing for a caller without the secret, or with none set", async () => {
  expect((await call()).status).toBe(401);
  expect((await call("Bearer wrong")).status).toBe(401);
  vi.stubEnv("CRON_SECRET", "");
  expect((await call("Bearer ")).status).toBe(503);
  expect(h.runCampaignSweep).not.toHaveBeenCalled();
  expect(h.domains).not.toHaveBeenCalled();
});

it("fails loudly when sending is not set up, so the monitor sees it", async () => {
  h.runCampaignSweep.mockResolvedValue({
    ok: false,
    reason: "not_configured",
    detail: "no sender",
  } satisfies Run);
  expect((await call("Bearer cron-test-secret")).status).toBe(503);
});

it("looks at the domains still waiting first, so one just ready is used this hour", async () => {
  let swept = false;
  h.runCampaignSweep.mockImplementation(async () => {
    swept = true;
    return { ok: true, summary } satisfies Run;
  });
  h.domains.mockImplementation(async (which) => {
    expect(which).toBe("pending");
    await Promise.resolve();
    expect(swept, "the sweep did not wait for it").toBe(false);
    return { checked: 3, changed: 1 };
  });
  const res = await call("Bearer cron-test-secret");
  expect(await res.json()).toMatchObject({ ok: true, ownDomains: { checked: 3, changed: 1 } });
  expect(h.runCampaignSweep).toHaveBeenCalledTimes(1);
});

it("sends the newsletters whether that look fails or never ends", async () => {
  h.domains.mockRejectedValueOnce(new Error("Resend did not list the domains"));
  const failed = await call("Bearer cron-test-secret");
  expect(await failed.json()).toEqual({ ok: true, ...summary, ownDomains: "unchecked" });

  h.domains.mockReturnValueOnce(new Promise(() => {}));
  h.timer.mockResolvedValueOnce(null);
  const hung = await call("Bearer cron-test-secret");
  expect(await hung.json()).toEqual({ ok: true, ...summary, ownDomains: "unchecked" });
  // Seven of the sixty seconds are spare (lib/campaign-cron.ts).
  expect(h.timer.mock.calls.at(-1)![0]).toBeLessThan(7_000);

  expect(h.runCampaignSweep).toHaveBeenCalledTimes(2);
  expect(vi.mocked(console.error).mock.calls.map(([line]) => String(line))).toEqual([
    expect.stringContaining("[sending-domain]"),
    expect.stringContaining("[sending-domain]"),
  ]);
});
