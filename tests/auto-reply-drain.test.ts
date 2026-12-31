import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_REPLY_GIVE_UP_MS,
  AUTO_REPLY_START_DEADLINE_MS,
  AUTO_REPLY_SWEEP_LIMIT,
  drainAutoReplyQueue,
  workThroughPass,
  type DrainDeps,
  type PassDeps,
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

const NOTHING = {
  claimed: 0,
  sent: 0,
  suppressed: 0,
  requeued: 0,
  failed: 0,
  errored: 0,
  putBack: 0,
} satisfies SweepAutoReplySummary;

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
      return { ...NOTHING, claimed, sent: claimed };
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

  it("tells every pass when the tick started, not when the pass did", async () => {
    // Each pass counting from its own start would never run out of time.
    const starts: number[] = [];
    let clock = 1_000_000;
    await drainAutoReplyQueue({
      nowMs: () => clock,
      sweep: async (tickStartedAt) => {
        starts.push(tickStartedAt);
        clock += 20_000;
        return { ...NOTHING, claimed: FULL, sent: FULL };
      },
    });
    expect(starts).toEqual([1_000_000, 1_000_000, 1_000_000]);
  });

  it("adds up every count, not only the ones that sent", async () => {
    const passes: SweepAutoReplySummary[] = [
      { ...NOTHING, claimed: FULL, sent: 1, suppressed: 1, requeued: 1, failed: 1, errored: 1 },
      { ...NOTHING, claimed: FULL, sent: 3, suppressed: 2 },
      { ...NOTHING, claimed: FULL - 1, requeued: 1, failed: 1, errored: 1, putBack: 1 },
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
      requeued: 2,
      failed: 2,
      errored: 2,
      putBack: 1,
    });
  });
});

/**
 * A claimed row nobody reaches is a reply nobody gets, because nothing claims
 * a `sending` row twice. So a pass that is short of time puts back what it has
 * not started, and leaves the one in hand, which may still finish by itself.
 */
describe("a pass that runs out of time", () => {
  type Row = { id: number; workspaceId: number };
  const ROWS: Row[] = [1, 2, 3, 4, 5].map((id) => ({ id, workspaceId: 7 }));
  const after = (ms: number) =>
    new Promise<"sent">((resolve) => setTimeout(() => resolve("sent"), ms));

  let started: number[];
  let returned: number[];
  let errors: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    started = [];
    returned = [];
    errors = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(String(line));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Run a pass that began `into` ms after its tick, and say how long the tick took. */
  async function pass(
    into: number,
    handle: PassDeps<Row>["handle"],
    putBack: () => Promise<void> = async () => {},
  ) {
    const tickStartedAt = Date.now() - into;
    let endedAt = 0;
    const work = workThroughPass(ROWS, tickStartedAt, {
      nowMs: () => Date.now(),
      handle: (row) => {
        started.push(row.id);
        return handle(row);
      },
      putBack: async (rows) => {
        returned.push(...rows.map((r) => r.id));
        await putBack();
      },
    }).then((summary) => {
      endedAt = Date.now();
      return summary;
    });
    await vi.advanceTimersByTimeAsync(300_000);
    return { summary: await work, tookMs: endedAt - tickStartedAt };
  }

  it("puts back the replies it has not started", async () => {
    // CodeRabbit's case on #109: starts at 42 seconds, four seconds a reply.
    const { summary, tookMs } = await pass(42_000, () => after(4_000));
    expect(started).toEqual([1]);
    expect(returned).toEqual([2, 3, 4, 5]);
    expect(summary).toEqual({ ...NOTHING, claimed: 5, sent: 1, putBack: 4 });
    expect(tookMs).toBeLessThan(AUTO_REPLY_GIVE_UP_MS);
  });

  it("names the replies it could not put back, and still reports the rest", async () => {
    const { summary } = await pass(42_000, () => after(4_000), async () => {
      throw new Error("connection reset");
    });
    expect(summary).toEqual({ ...NOTHING, claimed: 5, sent: 1, errored: 4 });
    expect(errors.join()).toContain("queue rows 2, 3, 4, 5 were not started");
  });

  it("gives up on a send that hangs, keeps that one, and puts back the rest", async () => {
    const { summary, tookMs } = await pass(5_000, (row) =>
      row.id === 2 ? new Promise<never>(() => {}) : after(500),
    );
    expect(started).toEqual([1, 2]);
    expect(returned).toEqual([3, 4, 5]);
    expect(summary).toEqual({ ...NOTHING, claimed: 5, sent: 1, errored: 1, putBack: 3 });
    expect(errors.join()).toContain("queue row 2");
    expect(tookMs).toBe(AUTO_REPLY_GIVE_UP_MS);
  });

  it("carries on past a reply that throws", async () => {
    const { summary } = await pass(0, async (row) => {
      if (row.id === 1) throw new Error("connection reset");
      return "sent";
    });
    expect(started).toEqual([1, 2, 3, 4, 5]);
    expect(returned).toEqual([]);
    expect(summary).toEqual({ ...NOTHING, claimed: 5, sent: 4, errored: 1 });
  });

  it("leaves no timer behind when there was time for everything", async () => {
    // A pending one keeps the function alive, which is billed time.
    const clear = vi.spyOn(globalThis, "clearTimeout");
    await pass(0, async () => "sent");
    expect(clear).toHaveBeenCalledTimes(ROWS.length);
  });

  it("has ten seconds for the last send, and five to put the rest back", () => {
    expect(AUTO_REPLY_GIVE_UP_MS - AUTO_REPLY_START_DEADLINE_MS).toBeGreaterThanOrEqual(10_000);
    expect(maxDuration * 1000 - AUTO_REPLY_GIVE_UP_MS).toBeGreaterThanOrEqual(5_000);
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
