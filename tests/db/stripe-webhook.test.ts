import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "@/db";
import { stripeEvents, workspaces, type PlanState } from "@/db/schema";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * What Stripe does to a beta tester, and to what they bought: the real
 * webhook route writing to a real workspace, with Stripe itself faked. Its
 * rules live in the WHERE and the SET of one UPDATE, which only Postgres can
 * answer for.
 */

const h = vi.hoisted(() => ({ retrieve: vi.fn<(id: string) => Promise<Stripe.Subscription>>() }));

vi.mock("@/lib/stripe", () => ({
  stripeClient: () => ({
    webhooks: { constructEvent: (raw: string) => JSON.parse(raw) as unknown },
    subscriptions: { retrieve: h.retrieve },
  }),
  planForPriceId: (id: string) => (id === "price_growth" ? "growth" : null),
}));

const { POST } = await import("@/app/api/webhooks/stripe/route");

let ws: ThrowawayWorkspace;
const eventIds: string[] = [];

beforeAll(async () => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  ws = await throwawayWorkspace("stripe");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (eventIds.length > 0) await db.delete(stripeEvents).where(inArray(stripeEvents.id, eventIds));
  await ws?.remove();
});

/** As the webhook tests do: the fields it reads, checked against Stripe's types. */
type Read = Pick<Stripe.Subscription, "id" | "status" | "metadata"> & {
  items: {
    data: (Pick<Stripe.SubscriptionItem, "current_period_end"> & { price: Pick<Stripe.Price, "id"> })[];
  };
};

let sub: string;
beforeEach(() => {
  sub = `sub_dbtest_${randomUUID()}`;
});

async function start(plan: PlanState) {
  await db
    .update(workspaces)
    .set({ plan, stripeSubscriptionId: null, subscriptionStatus: null, currentPeriodEnd: null })
    .where(eq(workspaces.id, ws.id));
}

/** Stripe says the subscription is now this. Answers the workspace's row. */
async function stripeSays(status: Stripe.Subscription.Status, price: string) {
  const read: Read = {
    id: sub,
    status,
    metadata: { workspaceId: String(ws.id) },
    items: { data: [{ price: { id: price }, current_period_end: 1_900_000_000 }] },
  };
  h.retrieve.mockResolvedValue(read as Stripe.Subscription);
  const id = `evt_dbtest_${randomUUID()}`;
  eventIds.push(id);
  const res = await POST(
    new Request("https://postbox.test/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=fake" },
      body: JSON.stringify({ id, type: "customer.subscription.updated", data: { object: { id: sub } } }),
    }),
  );
  expect(res.status).toBe(200);
  const [row] = await db
    .select({ plan: workspaces.plan, held: workspaces.stripeSubscriptionId })
    .from(workspaces)
    .where(eq(workspaces.id, ws.id));
  return row;
}

describe("a beta tester at a price we cannot match", () => {
  it("stays a beta tester, holding the subscription, and still is when it is cancelled", async () => {
    await start("beta");
    expect(await stripeSays("active", "price_unknown")).toEqual({ plan: "beta", held: sub });
    expect(await stripeSays("canceled", "price_unknown")).toEqual({ plan: "beta", held: null });
  });

  it("stays one through a pause", async () => {
    await start("beta");
    await stripeSays("active", "price_unknown");
    expect(await stripeSays("paused", "price_unknown")).toEqual({ plan: "beta", held: sub });
  });

  it("does not take on a subscription that arrives already paused", async () => {
    await start("beta");
    expect(await stripeSays("paused", "price_unknown")).toEqual({ plan: "beta", held: null });
  });

  it("gets the plan once the price is matched", async () => {
    await start("beta");
    await stripeSays("active", "price_unknown");
    expect(await stripeSays("active", "price_growth")).toEqual({ plan: "growth", held: sub });
  });
});

describe("a beta tester who buys a plan", () => {
  it("is on it, and ends on the trial when it is cancelled", async () => {
    await start("beta");
    expect(await stripeSays("active", "price_growth")).toEqual({ plan: "growth", held: sub });
    expect(await stripeSays("canceled", "price_growth")).toEqual({ plan: "trial", held: null });
  });
});

describe("a beta tester whose card is declined", () => {
  it("is still a beta tester, and gets the plan if it is paid after all", async () => {
    await start("beta");
    expect(await stripeSays("incomplete", "price_growth")).toEqual({ plan: "beta", held: null });
    expect(await stripeSays("incomplete_expired", "price_growth")).toEqual({ plan: "beta", held: null });
    expect(await stripeSays("active", "price_growth")).toEqual({ plan: "growth", held: sub });
  });
});

describe("a second subscription naming a workspace that already has one", () => {
  // Until 21 Nov 2026 any event naming the workspace was applied, so an old
  // subscription ending took a paying client's plan away.
  it("changes nothing, whether it ends or starts, at a price we know or not", async () => {
    await start("trial");
    const paying = sub;
    expect(await stripeSays("active", "price_growth")).toEqual({ plan: "growth", held: paying });

    sub = `sub_dbtest_${randomUUID()}`;
    expect(await stripeSays("canceled", "price_growth")).toEqual({ plan: "growth", held: paying });
    expect(await stripeSays("active", "price_unknown")).toEqual({ plan: "growth", held: paying });
    // The one a second checkout would make.
    expect(await stripeSays("active", "price_growth")).toEqual({ plan: "growth", held: paying });
  });
});

describe("everybody else", () => {
  it("a trial at a price we cannot match ends on the trial", async () => {
    await start("trial");
    expect(await stripeSays("active", "price_unknown")).toEqual({ plan: "trial", held: sub });
    expect(await stripeSays("canceled", "price_unknown")).toEqual({ plan: "trial", held: null });
  });

  it("a trial whose subscription arrives already paused holds it, so checkout cannot sell a second", async () => {
    await start("trial");
    expect(await stripeSays("paused", "price_growth")).toEqual({ plan: "trial", held: sub });
  });

  it("a comped workspace is left alone, even when an old ending is sent again", async () => {
    await start("growth");
    expect(await stripeSays("active", "price_unknown")).toEqual({ plan: "growth", held: null });
    expect(await stripeSays("canceled", "price_growth")).toEqual({ plan: "growth", held: null });
    expect(await stripeSays("paused", "price_growth")).toEqual({ plan: "growth", held: null });
  });
});
