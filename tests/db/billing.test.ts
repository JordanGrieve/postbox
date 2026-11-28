import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { stripeEvents, workspaces } from "@/db/schema";
import { compPlan, returnToTrial } from "@/lib/trial-controls";
import {
  claimStripeEvent,
  markStripeEventDone,
  releaseStripeEvent,
} from "@/lib/stripe-events";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * The console's comp / return-to-trial writes (lib/trial-controls.ts) and the
 * Stripe webhook's claim-apply-stamp ledger (lib/stripe-events.ts). Both are
 * conditional writes whose whole meaning is in a WHERE or an ON CONFLICT.
 *
 * stripe_events rows belong to no workspace, so they do not cascade; every id
 * this file claims is deleted by name in afterAll.
 */

let ws: ThrowawayWorkspace;
const eventIds: string[] = [];

function eventId(): string {
  const id = `evt_dbtest_${randomUUID()}`;
  eventIds.push(id);
  return id;
}

beforeAll(async () => {
  ws = await throwawayWorkspace("billing");
});

afterAll(async () => {
  if (eventIds.length > 0) {
    await db.delete(stripeEvents).where(inArray(stripeEvents.id, eventIds));
  }
  await ws?.remove();
});

async function planRow() {
  const [row] = await db
    .select({ plan: workspaces.plan, trialStartedAt: workspaces.trialStartedAt })
    .from(workspaces)
    .where(eq(workspaces.id, ws.id));
  return row;
}

describe("comping a plan and handing it back", () => {
  it("returnToTrial refuses a workspace that is already on the trial", async () => {
    expect(await returnToTrial(ws.id)).toBeNull();
  });

  it("comps a workspace with no Stripe subscription onto a paid plan", async () => {
    const changed = await compPlan(ws.id, "growth");
    expect(changed?.plan).toBe("growth");
    expect((await planRow()).plan).toBe("growth");
  });

  it("returns it to the trial with the trial clock where it was", async () => {
    const { trialStartedAt } = await planRow();
    const back = await returnToTrial(ws.id);
    expect(back?.plan).toBe("trial");
    const now = await planRow();
    expect(now.plan).toBe("trial");
    expect(now.trialStartedAt.getTime()).toBe(trialStartedAt.getTime());
  });

  it("never comps over a live Stripe subscription", async () => {
    await db
      .update(workspaces)
      .set({ stripeSubscriptionId: `sub_dbtest_${randomUUID()}` })
      .where(eq(workspaces.id, ws.id));
    expect(await compPlan(ws.id, "business")).toBeNull();
    expect((await planRow()).plan).toBe("trial");
    await db
      .update(workspaces)
      .set({ stripeSubscriptionId: null })
      .where(eq(workspaces.id, ws.id));
  });
});

describe("applying a Stripe event once", () => {
  it("the first delivery claims it; a second while it is being applied is busy", async () => {
    const id = eventId();
    expect(await claimStripeEvent(id, "customer.subscription.updated")).toBe("claimed");
    expect(await claimStripeEvent(id, "customer.subscription.updated")).toBe("busy");
  });

  it("once stamped done, a redelivery is a duplicate", async () => {
    const id = eventId();
    expect(await claimStripeEvent(id, "customer.subscription.updated")).toBe("claimed");
    await markStripeEventDone(id);
    expect(await claimStripeEvent(id, "customer.subscription.updated")).toBe("done");
  });

  it("a released claim can be claimed again, so Stripe's retry applies it", async () => {
    const id = eventId();
    expect(await claimStripeEvent(id, "customer.subscription.deleted")).toBe("claimed");
    await releaseStripeEvent(id);
    expect(await claimStripeEvent(id, "customer.subscription.deleted")).toBe("claimed");
  });

  it("releasing never forgets an event that was applied", async () => {
    const id = eventId();
    await claimStripeEvent(id, "customer.subscription.updated");
    await markStripeEventDone(id);
    await releaseStripeEvent(id);
    expect(await claimStripeEvent(id, "customer.subscription.updated")).toBe("done");
  });

  it("a claim left stale by a killed handler is taken over", async () => {
    const id = eventId();
    expect(await claimStripeEvent(id, "customer.subscription.updated")).toBe("claimed");
    await db
      .update(stripeEvents)
      .set({ claimedAt: new Date(Date.now() - 10 * 60 * 1000) })
      .where(eq(stripeEvents.id, id));
    expect(await claimStripeEvent(id, "customer.subscription.updated")).toBe("claimed");
  });
});
