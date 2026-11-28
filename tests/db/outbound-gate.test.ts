import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { rateLimits, workspaces } from "@/db/schema";
import { checkOutbound, outboundStatus } from "@/lib/outbound-gate-store";
import { outboundDayBucket, TRIAL_DAILY_OUTBOUND_CAP } from "@/lib/outbound-gate";
import {
  isSendingPaused,
  pauseWorkspaceSending,
  resumeWorkspaceSending,
} from "@/lib/sending-pause";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * The outbound gate's real IO (lib/outbound-gate-store.ts): the day's count
 * claimed through rate_limits, an operator's pause read fresh from the
 * workspace row, and the trial cap. Nothing is sent — checkOutbound only
 * decides — and the suite could not send if it tried.
 */

let ws: ThrowawayWorkspace;

beforeAll(async () => {
  ws = await throwawayWorkspace("outbound");
});

afterAll(async () => {
  await ws?.remove();
});

/** Today's count in the replies lane, read straight from the table. */
async function repliesToday(): Promise<number> {
  const bucket = outboundDayBucket(ws.id, "replies", new Date());
  const [row] = await db
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(eq(rateLimits.bucket, bucket));
  return row?.count ?? 0;
}

describe("on a trial", () => {
  it("allows a reply and counts it", async () => {
    const before = await repliesToday();
    expect(await checkOutbound(ws.id, "reply")).toEqual({ ok: true, monthlyRemaining: null });
    expect(await repliesToday()).toBe(before + 1);
  });

  it("counts every reply, not just the first", async () => {
    const before = await repliesToday();
    await checkOutbound(ws.id, "reply");
    await checkOutbound(ws.id, "reply");
    expect(await repliesToday()).toBe(before + 2);
  });

  it("asking without sending takes no slot", async () => {
    const before = await repliesToday();
    expect((await outboundStatus(ws.id, "reply")).ok).toBe(true);
    expect(await repliesToday()).toBe(before);
  });

  it("refuses once the day's cap is used up", async () => {
    const bucket = outboundDayBucket(ws.id, "replies", new Date());
    await db
      .update(rateLimits)
      .set({ count: TRIAL_DAILY_OUTBOUND_CAP })
      .where(eq(rateLimits.bucket, bucket));

    const verdict = await checkOutbound(ws.id, "reply");
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? null : verdict.refusal).toEqual({
      reason: "daily_cap",
      cap: TRIAL_DAILY_OUTBOUND_CAP,
    });

    // And the cap is per lane: the automatic lane is still open.
    expect((await checkOutbound(ws.id, "auto_reply")).ok).toBe(true);

    // Back under the cap for the tests that follow.
    await db.update(rateLimits).set({ count: 0 }).where(eq(rateLimits.bucket, bucket));
  });
});

describe("an operator's pause", () => {
  it("refuses the very next send, and takes no slot for it", async () => {
    expect(await pauseWorkspaceSending(ws.id, "db suite")).not.toBeNull();
    expect(await isSendingPaused(ws.id)).toBe(true);

    const before = await repliesToday();
    const verdict = await checkOutbound(ws.id, "reply");
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? null : verdict.refusal).toEqual({ reason: "paused" });
    expect(await repliesToday()).toBe(before);
  });

  it("is written once: pausing a paused workspace changes nothing", async () => {
    expect(await pauseWorkspaceSending(ws.id, "again")).toBeNull();
    const [row] = await db
      .select({ reason: workspaces.sendingPausedReason })
      .from(workspaces)
      .where(eq(workspaces.id, ws.id));
    expect(row.reason).toBe("db suite");
  });

  it("lifts on resume, and the next send is allowed and counted", async () => {
    expect(await resumeWorkspaceSending(ws.id)).not.toBeNull();
    expect(await isSendingPaused(ws.id)).toBe(false);

    const before = await repliesToday();
    expect((await checkOutbound(ws.id, "reply")).ok).toBe(true);
    expect(await repliesToday()).toBe(before + 1);
  });

  it("resuming a workspace that is not paused changes nothing", async () => {
    expect(await resumeWorkspaceSending(ws.id)).toBeNull();
  });
});
