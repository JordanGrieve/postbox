import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTO_REPLY_PASS_DEADLINE_MS,
  AUTO_REPLY_SWEEP_LIMIT,
  drainAutoReplyQueue,
  type DrainDeps,
  type SweepAutoReplySummary,
} from "@/lib/auto-reply-send";
import { maxDuration } from "@/app/api/cron/auto-replies/route";

/**
 * drainAutoReplyQueue: how many passes one hourly tick makes.
 *
 * The sweep went from every fifteen minutes to hourly on 31 December 2026
 * (Neon compute). One pass an hour would have left a Monday-morning backlog
 * going out until the afternoon, so a tick now makes as many as fit.
 */

const FULL = AUTO_REPLY_SWEEP_LIMIT;

/** A queue of `waiting` rows, where each row takes `rowMs`. */
function fakeQueue(waiting: number, rowMs: number) {
  let left = waiting;
  let clock = 1_000_000;
  let passes = 0;
  const startedAt = clock;
  const deps = {
    nowMs: () => clock,
    sweep: async () => {
      passes += 1;
      const claimed = Math.min(left, FULL);
      left -= claimed;
      clock += claimed * rowMs;
      return {
        claimed,
        sent: claimed,
        suppressed: 0,
        requeued: 0,
        failed: 0,
        errored: 0,
      } satisfies SweepAutoReplySummary;
    },
  } satisfies DrainDeps;
  return { deps, passes: () => passes, left: () => left, tookMs: () => clock - startedAt };
}

describe("one tick of the held-reply sweep", () => {
  it("makes one pass over an empty queue", async () => {
    const q = fakeQueue(0, 1000);
    const total = await drainAutoReplyQueue(q.deps);
    expect(q.passes()).toBe(1);
    expect(total.claimed).toBe(0);
  });

  it("sends a backlog bigger than one pass in the same tick", async () => {
    const q = fakeQueue(FULL * 2 + 2, 500);
    const total = await drainAutoReplyQueue(q.deps);
    expect(q.passes()).toBe(3);
    expect(q.left()).toBe(0);
    expect(total.claimed).toBe(FULL * 2 + 2);
    expect(total.sent).toBe(FULL * 2 + 2);
  });

  it("sends more than the 25 a tick used to, at a second a row", async () => {
    const q = fakeQueue(500, 1000);
    const total = await drainAutoReplyQueue(q.deps);
    expect(total.sent).toBeGreaterThanOrEqual(40);
    // What did not fit is still queued, for the next tick.
    expect(q.left()).toBe(500 - total.sent);
  });

  it.each([200, 1000, 2000, 3000])("finishes inside the route's limit at %ims a row", async (rowMs) => {
    // A row claimed and never reached is a reply nobody gets.
    const q = fakeQueue(1000, rowMs);
    await drainAutoReplyQueue(q.deps);
    expect(q.tookMs()).toBeLessThanOrEqual(maxDuration * 1000);
  });

  it("leaves the last pass three seconds a row, whatever came before it", () => {
    // The case above cannot see: quick rows, then the provider slows down.
    const left = maxDuration * 1000 - AUTO_REPLY_PASS_DEADLINE_MS;
    expect(left / AUTO_REPLY_SWEEP_LIMIT).toBeGreaterThanOrEqual(3000);
  });

  it("adds up every count, not only the ones that sent", async () => {
    const passes: SweepAutoReplySummary[] = [
      { claimed: FULL, sent: 1, suppressed: 1, requeued: 1, failed: 1, errored: 1 },
      { claimed: FULL, sent: 3, suppressed: 2, requeued: 0, failed: 0, errored: 0 },
      { claimed: FULL - 1, sent: 0, suppressed: 0, requeued: 2, failed: 1, errored: 1 },
    ];
    const total = await drainAutoReplyQueue({
      nowMs: () => 0,
      sweep: async () => {
        const next = passes.shift();
        if (!next) throw new Error("another pass after one that was not full");
        return next;
      },
    });
    expect(total).toEqual({
      claimed: FULL * 3 - 1,
      sent: 4,
      suppressed: 3,
      requeued: 3,
      failed: 2,
      errored: 2,
    });
  });
});

// tests/db/auto-reply-queue.test.ts runs these against a real queue.
describe("what the unit tests cannot reach is wired up", () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

  it("the cron route drains the queue rather than making one pass", () => {
    expect(read("app/api/cron/auto-replies/route.ts")).toContain("await drainAutoReplyQueue()");
  });

  it("the sweep judges a held reply's schedule through heldReplyMoment", () => {
    expect(read("lib/auto-reply-send.ts")).toContain(
      "now: config ? heldReplyMoment(config, row.dueAt, now) : now,",
    );
  });
});
