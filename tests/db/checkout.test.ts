import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "@/db";
import { workspaces, type Workspace } from "@/db/schema";
import type { Viewer } from "@/lib/viewer";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * Buying a plan: the real checkout route and a real workspace row, with
 * Stripe faked. Each rule is one that charged, or could have charged, the
 * wrong person or the same person twice (AUDIT-REPORT.md, 21 Nov 2026).
 *
 * Until 23 Dec 2026 these were matched in the route's source text by
 * tests/checkout-refusal.test.ts, and nothing ran the route. How one checkout
 * is kept to at Stripe is tests/checkout-session.test.ts.
 */

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  viewer: vi.fn(),
  createCustomer: vi.fn(),
  deleteCustomer: vi.fn(),
  createSession: vi.fn(),
  listSessions: vi.fn(),
  expireSession: vi.fn(),
  retrieveSession: vi.fn(),
  listSubscriptions: vi.fn(),
  createPortal: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: h.auth }));
vi.mock("@/lib/viewer", () => ({ resolveViewer: h.viewer }));
vi.mock("@/lib/stripe", async (original) => ({
  ...(await original<typeof import("@/lib/stripe")>()),
  stripePriceId: (plan: string) => `price_${plan}`,
  stripeClient: () => ({
    customers: { create: h.createCustomer, del: h.deleteCustomer },
    checkout: {
      sessions: {
        create: h.createSession,
        list: h.listSessions,
        expire: h.expireSession,
        retrieve: h.retrieveSession,
      },
    },
    subscriptions: { list: h.listSubscriptions },
    billingPortal: { sessions: { create: h.createPortal } },
  }),
}));

const { POST: checkout } = await import("@/app/api/billing/checkout/route");
const { POST: portal } = await import("@/app/api/billing/portal/route");

/** The part of a viewer the route reads, checked against the real one. */
type Seen = Pick<Viewer, "isAdmin" | "email"> & { workspace: Pick<Workspace, "id"> };

type Session = Pick<Stripe.Checkout.Session, "id" | "created" | "url" | "mode" | "status">;

let ws: ThrowawayWorkspace;
/** The checkouts Stripe holds, and whose each is. */
let sessions: (Session & { customer: string })[];

beforeAll(async () => {
  ws = await throwawayWorkspace("checkout");
});

afterAll(async () => {
  await ws?.remove();
});

beforeEach(async () => {
  vi.resetAllMocks();
  let made = 0;
  h.auth.mockResolvedValue({ userId: "user_dbtest" });
  h.viewer.mockResolvedValue({ workspace: { id: ws.id }, email: ws.ownerEmail, isAdmin: false } satisfies Seen);
  h.createCustomer.mockImplementation(async () => ({ id: `cus_${(made += 1)}` }) satisfies Partial<Stripe.Customer>);
  h.deleteCustomer.mockResolvedValue({ deleted: true } satisfies Partial<Stripe.DeletedCustomer>);
  sessions = [];
  h.createSession.mockImplementation(async (p: Stripe.Checkout.SessionCreateParams) => {
    const n = sessions.length + 1;
    const session = {
      id: `cs_${n}`,
      created: n,
      url: `https://checkout.stripe.test/cs_${n}`,
      mode: "subscription",
      status: "open",
      customer: p.customer!,
    } satisfies (typeof sessions)[number];
    sessions.push(session);
    return session;
  });
  h.listSessions.mockImplementation(async (p: Stripe.Checkout.SessionListParams) => ({
    data: sessions.filter((s) => s.customer === p.customer && s.status === p.status),
  }));
  h.expireSession.mockImplementation(async (id: string) => {
    const session = sessions.find((s) => s.id === id)!;
    if (session.status !== "open") throw new Error("not open");
    session.status = "expired";
  });
  h.retrieveSession.mockImplementation(async (id: string) => sessions.find((s) => s.id === id));
  h.listSubscriptions.mockResolvedValue({ data: [] });
  h.createPortal.mockResolvedValue({
    url: "https://billing.stripe.test/session",
  } satisfies Partial<Stripe.BillingPortal.Session>);
  await db
    .update(workspaces)
    .set({ stripeCustomerId: null, stripeSubscriptionId: null })
    .where(eq(workspaces.id, ws.id));
});

const buy = (plan = "growth") =>
  checkout(
    new Request("https://postbox.test/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan }),
    }),
  );

async function storedCustomer() {
  const [row] = await db
    .select({ id: workspaces.stripeCustomerId })
    .from(workspaces)
    .where(eq(workspaces.id, ws.id));
  return row?.id;
}

describe("checkout", () => {
  it("opens Stripe for the plan chosen, naming the workspace the payment is for", async () => {
    const res = await buy();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.test/cs_1" });
    expect(await storedCustomer()).toBe("cus_1");
    // The webhook finds the workspace by the first of these when the payment
    // completes, and by the second on every later change to the subscription.
    expect(h.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "subscription",
        customer: "cus_1",
        line_items: [{ price: "price_growth", quantity: 1 }],
        client_reference_id: String(ws.id),
        subscription_data: { metadata: { workspaceId: String(ws.id) } },
      }),
    );
  });

  it("refuses a workspace that already pays, before Stripe hears of it", async () => {
    await db
      .update(workspaces)
      .set({ stripeSubscriptionId: "sub_dbtest" })
      .where(eq(workspaces.id, ws.id));
    expect((await buy()).status).toBe(409);
    expect(h.createCustomer).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it("uses the customer already stored", async () => {
    await db
      .update(workspaces)
      .set({ stripeCustomerId: "cus_old" })
      .where(eq(workspaces.id, ws.id));
    await buy();
    expect(h.createCustomer).not.toHaveBeenCalled();
    expect(h.createSession).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_old" }));
  });

  it("refuses when Stripe has a subscription our webhook has not told us of yet", async () => {
    h.listSubscriptions.mockResolvedValue({
      data: [{ id: "sub_just_paid", status: "active" }] satisfies Pick<
        Stripe.Subscription,
        "id" | "status"
      >[],
    });
    expect((await buy()).status).toBe(409);
    expect(sessions.map((s) => s.status)).toEqual(["expired"]);
  });

  it("two at once end on one customer and one checkout, and the spare customer is deleted", async () => {
    // Both are held inside Stripe until both have read "no customer".
    let arrived = 0;
    let release = () => {};
    const both = new Promise<void>((resolve) => (release = resolve));
    h.createCustomer.mockImplementation(async () => {
      const id = `cus_race_${(arrived += 1)}`;
      if (arrived === 2) release();
      await both;
      return { id } satisfies Partial<Stripe.Customer>;
    });

    await Promise.all([buy(), buy()]);
    const kept = await storedCustomer();
    const spare = kept === "cus_race_1" ? "cus_race_2" : "cus_race_1";
    expect(h.deleteCustomer.mock.calls).toEqual([[spare]]);
    expect(sessions.map((s) => s.customer)).toEqual([kept, kept]);
    expect(sessions.filter((s) => s.status === "open")).toHaveLength(1);
  });

  it("asks somebody signed out to sign in, as does the portal", async () => {
    // It was a 500: resolveViewer throws for them.
    h.auth.mockResolvedValue({ userId: null });
    h.viewer.mockRejectedValue(new Error("Unauthenticated"));
    expect((await buy()).status).toBe(401);
    expect((await portal()).status).toBe(401);
  });

  it("refuses a plan we do not sell", async () => {
    expect((await buy("enterprise")).status).toBe(400);
    expect(h.createSession).not.toHaveBeenCalled();
  });
});

describe("a Postbox operator inside a client's workspace", () => {
  it("cannot buy for them or open their billing", async () => {
    // Their own email went on the client's Stripe customer (21 Nov 2026).
    await db
      .update(workspaces)
      .set({ stripeCustomerId: "cus_client" })
      .where(eq(workspaces.id, ws.id));
    h.viewer.mockResolvedValue({ workspace: { id: ws.id }, email: "op@example.com", isAdmin: true } satisfies Seen);
    expect((await buy()).status).toBe(403);
    expect((await portal()).status).toBe(403);
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.createPortal).not.toHaveBeenCalled();
  });
});
