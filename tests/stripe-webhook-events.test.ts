import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { SQL as SQLClass, type SQL } from "drizzle-orm";
import type Stripe from "stripe";

/**
 * The Stripe webhook applies each event once, and in any order (28 Nov 2026).
 *
 * It stored no event ids, so a redelivery ran again; and the subscription
 * events applied their own payload, so a delayed "active" arriving after
 * "canceled" re-activated an ended plan. Now each id is claimed before it is
 * applied and released if applying fails, and every event re-reads the
 * subscription from Stripe.
 *
 * Stripe is faked (no network), and the event log is an in-memory stand-in
 * with the same three answers as lib/stripe-events.ts; its SQL is pinned at
 * the bottom of this file.
 */

const h = vi.hoisted(() => {
  const claimed = new Map<string, "busy" | "done">();
  return {
    claimed,
    retrieve: vi.fn(),
    captureMessage: vi.fn(),
    listCheckouts: vi.fn(),
    expireCheckout: vi.fn(),
    retrieveCheckout: vi.fn(),
    fingerprint: vi.fn(),
    constructEvent: vi.fn((raw: string) => JSON.parse(raw)),
    set: vi.fn(),
    returning: vi.fn(),
    claim: vi.fn(async (id: string): Promise<"claimed" | "done" | "busy"> => {
      const state = claimed.get(id);
      if (state) return state;
      claimed.set(id, "busy");
      return "claimed";
    }),
    done: vi.fn(async (id: string) => {
      claimed.set(id, "done");
    }),
    release: vi.fn(async (id: string) => {
      if (claimed.get(id) === "busy") claimed.delete(id);
    }),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@sentry/nextjs", () => ({
  withScope: (run: (scope: unknown) => void) =>
    run({ setFingerprint: h.fingerprint, setLevel: () => {}, setTag: () => {}, setContext: () => {} }),
  captureMessage: h.captureMessage,
}));
vi.mock("@/lib/stripe", () => ({
  stripeClient: () => ({
    webhooks: { constructEvent: h.constructEvent },
    subscriptions: { retrieve: h.retrieve },
    checkout: { sessions: { list: h.listCheckouts, expire: h.expireCheckout, retrieve: h.retrieveCheckout } },
  }),
  planForPriceId: (id: string) => (id === "price_growth" ? "growth" : null),
}));
vi.mock("@/lib/stripe-events", () => ({
  claimStripeEvent: h.claim,
  markStripeEventDone: h.done,
  releaseStripeEvent: h.release,
}));
vi.mock("@/db", () => ({
  db: {
    update: () => ({
      set: (v: Record<string, unknown>) => {
        // A plan decided in the statement is handed over as its SQL.
        const plan = v.plan;
        h.set(plan instanceof SQLClass ? { ...v, plan: new PgDialect().sqlToQuery(plan).sql } : v);
        return { where: () => ({ returning: h.returning }) };
      },
    }),
  },
}));

const { POST } = await import("@/app/api/webhooks/stripe/route");

/**
 * The fields the webhook reads, named from Stripe's own types so a wrong or
 * missing one fails typecheck — the deep form of `satisfies Partial<T> as T`
 * (AGENTS.md, "Never cast a fixture").
 */
type SubscriptionRead = Pick<Stripe.Subscription, "id" | "status" | "metadata"> & {
  items: {
    data: (Pick<Stripe.SubscriptionItem, "current_period_end"> & {
      price: Pick<Stripe.Price, "id">;
    })[];
  };
};

function subscription(
  status: Stripe.Subscription.Status,
  id = "sub_1",
  priceId = "price_growth",
): Stripe.Subscription {
  // Annotated, not inferred: excess-property checking still rejects a wrong
  // field name, and the widened type is one Stripe.Subscription narrows to.
  const read: SubscriptionRead = {
    id,
    status,
    metadata: { workspaceId: "3" },
    items: {
      data: [{ price: { id: priceId }, current_period_end: 1_800_000_000 }],
    },
  };
  return read as Stripe.Subscription;
}

function delivery(event: { id: string; type: string; data: { object: unknown } }): Request {
  return new Request("https://postbox.test/api/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": "t=1,v1=fake" },
    body: JSON.stringify(event),
  });
}

const updated = (id: string, payloadStatus: Stripe.Subscription.Status) => ({
  id,
  type: "customer.subscription.updated",
  data: { object: subscription(payloadStatus) },
});

/** No plan granted: back to 'trial', unless they are a beta tester. */
const NO_PLAN = `CASE WHEN "workspaces"."plan" = 'beta' THEN 'beta' ELSE 'trial' END`;

beforeEach(() => {
  vi.clearAllMocks();
  h.claimed.clear();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.retrieve.mockResolvedValue(subscription("active"));
  h.returning.mockResolvedValue([{ id: 3 }]);
  h.listCheckouts.mockResolvedValue({ data: [] });
});
afterEach(() => vi.unstubAllEnvs());

describe("a redelivered event", () => {
  it("is applied once", async () => {
    const first = await POST(delivery(updated("evt_1", "active")));
    const second = await POST(delivery(updated("evt_1", "active")));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.text()).toBe("duplicate");
    expect(h.retrieve).toHaveBeenCalledTimes(1);
    expect(h.set).toHaveBeenCalledTimes(1);
  });

  it("arriving while the first is still being applied is retried, not acknowledged", async () => {
    // Stripe may take a 200 on ANY delivery as the event done, and the first
    // attempt could still fail.
    h.claimed.set("evt_2", "busy");
    const res = await POST(delivery(updated("evt_2", "active")));
    expect(res.status).toBe(409);
    expect(h.set).not.toHaveBeenCalled();
  });
});

describe("a failure while applying", () => {
  it("answers 500 and leaves the event to be applied by the retry", async () => {
    h.returning.mockRejectedValueOnce(new Error("connection reset"));
    const failed = await POST(delivery(updated("evt_3", "active")));
    expect(failed.status).toBe(500);
    expect(h.release).toHaveBeenCalledWith("evt_3");
    expect(h.done).not.toHaveBeenCalled();

    const retried = await POST(delivery(updated("evt_3", "active")));
    expect(retried.status).toBe(200);
    expect(await retried.text()).toBe("ok");
    expect(h.done).toHaveBeenCalledWith("evt_3");
  });
});

describe("order does not matter", () => {
  it("an old 'active' arriving after the cancel writes the subscription as it is now", async () => {
    // The payload is a snapshot from when the event was made. Stripe now says
    // the subscription has ended.
    h.retrieve.mockResolvedValue(subscription("canceled"));
    const res = await POST(delivery(updated("evt_old", "active")));
    expect(res.status).toBe(200);
    expect(h.retrieve).toHaveBeenCalledWith("sub_1");
    expect(h.set).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: NO_PLAN,
        subscriptionStatus: "canceled",
        stripeSubscriptionId: null,
      }),
    );
  });

  it("a stale 'canceled' cannot end a subscription Stripe says is active", async () => {
    h.retrieve.mockResolvedValue(subscription("active"));
    await POST(
      delivery({
        id: "evt_stale",
        type: "customer.subscription.deleted",
        data: { object: subscription("canceled") },
      }),
    );
    expect(h.set).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: "growth",
        subscriptionStatus: "active",
        stripeSubscriptionId: "sub_1",
      }),
    );
  });
});

describe("a paused subscription (5 Dec 2026)", () => {
  /*
    It used to keep its plan: only canceled and incomplete_expired counted as
    not paying, so a paused customer went on sending on a plan nobody was
    billing for. Now a pause drops the workspace to 'trial' and KEEPS the
    subscription id, which is what lib/trial.ts reads as paused and what lets
    the resume be applied.
  */
  const event = (type: string, id: string) => ({
    id,
    type,
    data: { object: subscription("paused") },
  });

  it("customer.subscription.paused drops the plan and keeps the subscription", async () => {
    h.retrieve.mockResolvedValue(subscription("paused"));
    const res = await POST(delivery(event("customer.subscription.paused", "evt_pause")));
    expect(res.status).toBe(200);
    expect(h.claim).toHaveBeenCalledWith(
      "evt_pause",
      "customer.subscription.paused",
      "sub_1",
    );
    expect(h.set).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: NO_PLAN,
        subscriptionStatus: "paused",
        stripeSubscriptionId: "sub_1",
      }),
    );
  });

  it("a pause read from customer.subscription.updated drops it too", async () => {
    // Whatever event prompts the re-read, the status decides.
    h.retrieve.mockResolvedValue(subscription("paused"));
    await POST(delivery(updated("evt_upd_pause", "active")));
    expect(h.set).toHaveBeenCalledWith(
      expect.objectContaining({ plan: NO_PLAN, stripeSubscriptionId: "sub_1" }),
    );
  });

  it("customer.subscription.resumed restores the plan", async () => {
    h.retrieve.mockResolvedValue(subscription("active"));
    const res = await POST(delivery(event("customer.subscription.resumed", "evt_resume")));
    expect(res.status).toBe(200);
    expect(h.claim).toHaveBeenCalledWith(
      "evt_resume",
      "customer.subscription.resumed",
      "sub_1",
    );
    expect(h.set).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: "growth",
        subscriptionStatus: "active",
        stripeSubscriptionId: "sub_1",
      }),
    );
  });

  it("claims a checkout under the subscription it names, as a string or an object", async () => {
    // Checkout races the .created and .updated events for the same
    // subscription, so it must take the same per-subscription claim.
    for (const [id, sub] of [
      ["evt_co_string", "sub_co"],
      ["evt_co_object", { id: "sub_co" }],
    ] as const) {
      const res = await POST(delivery({
        id,
        type: "checkout.session.completed",
        data: { object: { client_reference_id: "3", subscription: sub } },
      }));
      expect(res.status).toBe(200);
      expect(h.claim).toHaveBeenCalledWith(id, "checkout.session.completed", "sub_co");
    }
  });

  it("keeps a newly observed paused subscription for a trial without granting a plan", async () => {
    h.retrieve.mockResolvedValue(subscription("paused", "sub_new", "price_unknown"));
    await POST(delivery({
      id: "evt_pause_unknown",
      type: "customer.subscription.paused",
      data: { object: subscription("paused", "sub_new", "price_unknown") },
    }));
    expect(h.set).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: NO_PLAN,
        subscriptionStatus: "paused",
        stripeSubscriptionId: "sub_new",
      }),
    );
    expect(h.set).not.toHaveBeenCalledWith(expect.objectContaining({ plan: "growth" }));
  });

  it("records an active unknown price for reconciliation without granting it", async () => {
    h.retrieve.mockResolvedValue(subscription("active", "sub_unknown", "price_unknown"));
    await POST(delivery({
      id: "evt_unknown_price",
      type: "customer.subscription.resumed",
      data: { object: subscription("paused", "sub_unknown", "price_unknown") },
    }));
    expect(h.set).toHaveBeenCalledWith({
      stripeSubscriptionId: "sub_unknown",
      subscriptionStatus: "active",
    });
    expect(h.set).not.toHaveBeenCalledWith(expect.objectContaining({ plan: "growth" }));
  });
});

describe("a paid checkout closes the customer's others (23 Dec 2026)", () => {
  // Two tabs opened before one-at-a-time existed could both still be paid.
  const completed = {
    id: "evt_paid",
    type: "checkout.session.completed",
    data: { object: { client_reference_id: "3", subscription: "sub_1", customer: "cus_1" } },
  };
  beforeEach(() => h.listCheckouts.mockResolvedValue({ data: [{ id: "cs_other", mode: "subscription" }] }));

  it("after the plan is granted", async () => {
    expect((await POST(delivery(completed))).status).toBe(200);
    expect(h.listCheckouts).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_1", status: "open" }));
    expect(h.expireCheckout).toHaveBeenCalledWith("cs_other");
    expect(h.set.mock.invocationCallOrder[0]).toBeLessThan(h.expireCheckout.mock.invocationCallOrder[0]);
  });

  it("tries again when one is left open, with the plan already granted", async () => {
    h.expireCheckout.mockRejectedValueOnce(new Error("Too many requests"));
    h.retrieveCheckout.mockResolvedValueOnce({ status: "open" });
    expect((await POST(delivery(completed))).status).toBe(500);
    expect(h.set).toHaveBeenCalledWith(expect.objectContaining({ plan: "growth" }));
    expect(h.release).toHaveBeenCalledWith("evt_paid");

    expect((await POST(delivery(completed))).status).toBe(200);
    expect(h.expireCheckout).toHaveBeenCalledTimes(2);
    expect(h.done).toHaveBeenCalledWith("evt_paid");
  });

  it("but not on a late retry, once that subscription has ended", async () => {
    // They may be buying again, and this would close it under them.
    h.retrieve.mockResolvedValue(subscription("canceled"));
    await POST(delivery(completed));
    expect(h.expireCheckout).not.toHaveBeenCalled();
  });
});

describe("a subscription the workspace is not on (23 Dec 2026)", () => {
  // Nothing was written: the workspace holds a different one. If Stripe is
  // still charging for it, somebody is paying twice, and only a warning in
  // the log said so.
  beforeEach(() => h.returning.mockResolvedValue([]));

  for (const status of ["active", "trialing", "past_due", "unpaid"] satisfies Stripe.Subscription.Status[]) {
    it(`raises an alert while it is ${status}`, async () => {
      h.retrieve.mockResolvedValue(subscription(status, "sub_2"));
      const res = await POST(delivery(updated("evt_second", status)));
      expect(res.status, "Stripe must not retry it").toBe(200);
      expect(h.captureMessage).toHaveBeenCalledTimes(1);
      expect(h.captureMessage.mock.calls[0][0]).toMatch(/sub_2.*workspace 3/);
      // One issue per subscription, however many events it sends.
      expect(h.fingerprint).toHaveBeenCalledWith(["stripe-charging-ignored-subscription", "sub_2"]);
    });
  }

  it("raises it for a price we cannot map too", async () => {
    h.retrieve.mockResolvedValue(subscription("active", "sub_2", "price_unknown"));
    await POST(delivery(updated("evt_second_unknown", "active")));
    expect(h.captureMessage).toHaveBeenCalledTimes(1);
  });

  for (const status of ["canceled", "incomplete_expired", "paused", "incomplete"] satisfies Stripe.Subscription.Status[]) {
    it(`says nothing when it is ${status}: nobody is being charged`, async () => {
      h.retrieve.mockResolvedValue(subscription(status, "sub_2"));
      await POST(delivery(updated("evt_second", status)));
      expect(h.set).toHaveBeenCalled();
      expect(h.captureMessage).not.toHaveBeenCalled();
    });
  }

  it("says nothing about the workspace's own subscription", async () => {
    h.returning.mockResolvedValue([{ id: 3 }]);
    await POST(delivery(updated("evt_own", "active")));
    expect(h.captureMessage).not.toHaveBeenCalled();
  });
});

describe("what is recorded", () => {
  it("an event this endpoint does not act on is acknowledged, not recorded", async () => {
    const res = await POST(
      delivery({ id: "evt_inv", type: "invoice.paid", data: { object: {} } }),
    );
    expect(res.status).toBe(200);
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.retrieve).not.toHaveBeenCalled();
  });

  it("a subscription Stripe no longer has is done with, not retried for ever", async () => {
    h.retrieve.mockRejectedValue(Object.assign(new Error("No such subscription"), { code: "resource_missing" }));
    const res = await POST(delivery(updated("evt_gone", "active")));
    expect(res.status).toBe(200);
    expect(h.set).not.toHaveBeenCalled();
    expect(h.done).toHaveBeenCalledWith("evt_gone");
  });
});

describe("lib/stripe-events.ts, as SQL", () => {
  const dialect = new PgDialect();
  const flat = (q: unknown) => dialect.sqlToQuery(q as SQL).sql.replace(/\s+/g, " ");
  // A plain value, not vi.hoisted (3 Dec 2026): no hoisted vi.mock factory
  // reads it, only the vi.doMock call below (which runs in order) and the
  // tests. Vitest 5 refuses a vi.hoisted call below the top level.
  const execute = vi.fn();

  async function realEvents() {
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    vi.doMock("@/db", () => ({ db: { execute } }));
    return vi.importActual<typeof import("@/lib/stripe-events")>("@/lib/stripe-events");
  }

  it("claims a new id, or takes over only a stale claim that was never stamped", async () => {
    execute.mockResolvedValue({ rows: [{ claimed: true, done: false }] });
    const { claimStripeEvent } = await realEvents();
    expect(await claimStripeEvent("evt_1", "customer.subscription.updated", "sub_1")).toBe("claimed");
    const claimQuery = execute.mock.calls.at(-1)![0];
    const q = flat(claimQuery);
    const cleanup = flat(execute.mock.calls.at(-2)![0]);
    expect(q).toContain("INSERT INTO stripe_events (id, type, subscription_id, claimed_at)");
    expect(q).toContain("ON CONFLICT DO NOTHING");
    expect(dialect.sqlToQuery(claimQuery as SQL).params).toContain("sub_1");
    expect(cleanup).toContain("DELETE FROM stripe_events");
    expect(cleanup).toContain("subscription_id = $3");
  });

  it("tells an applied event from one being applied", async () => {
    const { claimStripeEvent } = await realEvents();
    execute.mockResolvedValueOnce({ rows: [] });
    execute.mockResolvedValueOnce({ rows: [{ claimed: false, done: true }] });
    expect(await claimStripeEvent("evt_1", "t")).toBe("done");
    execute.mockResolvedValueOnce({ rows: [] });
    execute.mockResolvedValueOnce({ rows: [{ claimed: false, done: false }] });
    expect(await claimStripeEvent("evt_1", "t")).toBe("busy");
  });

  it("releases only a claim that was never stamped", async () => {
    execute.mockResolvedValue({ rows: [] });
    const { releaseStripeEvent } = await realEvents();
    await releaseStripeEvent("evt_1");
    expect(flat(execute.mock.calls.at(-1)![0])).toBe(
      " DELETE FROM stripe_events WHERE id = $1 AND processed_at IS NULL ",
    );
  });
});
