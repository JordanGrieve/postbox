import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, like, or } from "drizzle-orm";
import { db } from "@/db";
import { autoReplyQueue, rateLimits, tickets } from "@/db/schema";
import { DEFAULT_CONFIG, type AutoReplyConfig } from "@/lib/auto-reply";
import {
  AUTO_REPLY_START_DEADLINE_MS,
  AUTO_REPLY_SWEEP_LIMIT,
  drainAutoReplyQueue,
  saveAutoReplyConfig,
  sweepAutoReplyQueue,
} from "@/lib/auto-reply-send";
import { addMessage, createTicket } from "@/lib/data";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * One tick of the held-reply queue, claim to settle, against real rows.
 *
 * There is no Resend key here (setup.ts), so a reply that gets as far as
 * being sent comes back `send_failed` and is queued again. That is how these
 * tell "tried to send it" from `rescheduled`, "still closed, put off".
 *
 * Every tick names its workspace: without one it would work through whatever
 * is due in the whole database, and the dev branch is shared.
 */

const MINUTE = 60_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

let ws: ThrowawayWorkspace;

beforeAll(async () => {
  ws = await throwawayWorkspace("held-replies");
});

afterAll(async () => {
  if (ws) {
    // The auto-reply limiters' counters, which no foreign key removes.
    await db
      .delete(rateLimits)
      .where(
        or(
          eq(rateLimits.bucket, `autoreply:ws:${ws.id}`),
          like(rateLimits.bucket, `autoreply:to%:${ws.id}:%`),
        ),
      );
  }
  await ws?.remove();
});

beforeEach(() => {
  // Every refused send is logged, which is right in production and noise here.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(tickets).where(eq(tickets.workspaceId, ws.id));
});

const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * MINUTE);

/** Open every day between two moments, given in minutes from now. */
async function openBetween(
  from: number,
  to: number,
  over: Partial<Pick<AutoReplyConfig, "skipIfTeammateReplied">> = {},
) {
  const clock = (minutes: number) => minutesFromNow(minutes).toISOString().slice(11, 16);
  await saveAutoReplyConfig(ws.id, {
    ...DEFAULT_CONFIG,
    ...over,
    enabled: true,
    scheduleMode: "business_hours",
    timezone: "UTC",
    businessHours: { days: EVERY_DAY, start: clock(from), end: clock(to) },
  });
}

async function hold(count: number, dueAt: Date, attempts = 0) {
  for (let i = 0; i < count; i += 1) {
    const ticket = await createTicket({
      workspaceId: ws.id,
      source: "contact_form",
      customerName: "Priya Shah",
      customerEmail: testEmail("held"),
      subject: "Where is my order?",
      body: "It has not arrived.",
    });
    await db
      .insert(autoReplyQueue)
      .values({ workspaceId: ws.id, ticketId: ticket.id, dueAt, attempts });
  }
}

const queue = () =>
  db
    .select({
      status: autoReplyQueue.status,
      reason: autoReplyQueue.reason,
      attempts: autoReplyQueue.attempts,
    })
    .from(autoReplyQueue)
    .where(eq(autoReplyQueue.workspaceId, ws.id));

const TRIED = { status: "pending", reason: "send_failed", attempts: 1 };
const PUT_OFF = { status: "pending", reason: "rescheduled", attempts: 0 };

describe("one tick of the held-reply queue", () => {
  it("works through more than one pass, each reply once", async () => {
    await openBetween(-60, 120);
    const waiting = AUTO_REPLY_SWEEP_LIMIT + 2;
    await hold(waiting, minutesFromNow(-30));

    const summary = await drainAutoReplyQueue({ workspaceId: ws.id });

    expect(summary).toMatchObject({ claimed: waiting, requeued: waiting, errored: 0 });
    expect(await queue()).toEqual(Array.from({ length: waiting }, () => TRIED));
  }, 60_000);

  it("sends a reply due in a short window that shut before the tick", async () => {
    await openBetween(-40, -10);
    await hold(1, minutesFromNow(-40));

    await drainAutoReplyQueue({ workspaceId: ws.id });

    expect(await queue()).toEqual([TRIED]);
  }, 60_000);

  it("puts off a reply whose window shut hours ago", async () => {
    await openBetween(-300, -200);
    await hold(1, minutesFromNow(-300));

    await drainAutoReplyQueue({ workspaceId: ws.id });

    expect(await queue()).toEqual([PUT_OFF]);
  }, 60_000);

  it("gives up on a retry rather than hold it for the next opening", async () => {
    // That can be a weekend away, and Resend knows a repeat for a day only.
    await openBetween(-300, -200);
    await hold(1, minutesFromNow(-100), 1);

    await drainAutoReplyQueue({ workspaceId: ws.id });

    expect(await queue()).toEqual([{ status: "failed", reason: "send_failed", attempts: 1 }]);
  }, 60_000);

  it("drops a reply whose conversation was closed while it waited", async () => {
    await openBetween(-60, 120);
    await hold(1, minutesFromNow(-30));
    await db.update(tickets).set({ status: "closed" }).where(eq(tickets.workspaceId, ws.id));

    await drainAutoReplyQueue({ workspaceId: ws.id });

    expect(await queue()).toEqual([{ status: "suppressed", reason: "closed", attempts: 0 }]);
  }, 60_000);

  it("tells a reply that left from one that failed, once it is closed", async () => {
    await openBetween(-60, 120, { skipIfTeammateReplied: false });
    await hold(2, minutesFromNow(-30));
    const [answered, phoned] = await db
      .select({ id: tickets.id })
      .from(tickets)
      .where(eq(tickets.workspaceId, ws.id))
      .orderBy(tickets.id);
    const reply = {
      workspaceId: ws.id,
      direction: "outbound",
      body: "On its way.",
      status: "closed",
    } as const;
    await addMessage({ ...reply, ticketId: answered.id, deliveryStatus: "sent" });
    await addMessage({ ...reply, ticketId: phoned.id, deliveryStatus: "failed" });

    await drainAutoReplyQueue({ workspaceId: ws.id });

    const reasons = await db
      .select({ ticketId: autoReplyQueue.ticketId, reason: autoReplyQueue.reason })
      .from(autoReplyQueue)
      .where(eq(autoReplyQueue.workspaceId, ws.id))
      .orderBy(autoReplyQueue.ticketId);
    expect(reasons).toEqual([
      { ticketId: answered.id, reason: "send_failed" },
      { ticketId: phoned.id, reason: "closed" },
    ]);
  }, 60_000);

  it("puts back what it had no time for, and the next tick deals with it", async () => {
    await openBetween(-60, 120);
    const dueAt = minutesFromNow(-30);
    await hold(2, dueAt);

    const late = await sweepAutoReplyQueue({
      workspaceId: ws.id,
      tickStartedAt: Date.now() - AUTO_REPLY_START_DEADLINE_MS,
    });

    expect(late).toMatchObject({ claimed: 2, putBack: 2, errored: 0 });
    const rows = await db
      .select()
      .from(autoReplyQueue)
      .where(eq(autoReplyQueue.workspaceId, ws.id));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        status: "pending",
        reason: null,
        attempts: 0,
        claimedAt: null,
        dueAt,
      });
    }

    await drainAutoReplyQueue({ workspaceId: ws.id });
    expect(await queue()).toEqual([TRIED, TRIED]);
  }, 60_000);

  it("leaves a reply that is not due yet", async () => {
    await openBetween(-60, 120);
    await hold(1, minutesFromNow(30));

    const summary = await drainAutoReplyQueue({ workspaceId: ws.id });

    expect(summary.claimed).toBe(0);
    expect(await queue()).toEqual([{ status: "pending", reason: null, attempts: 0 }]);
  }, 60_000);
});
