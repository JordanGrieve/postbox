import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import {
  ALREADY_SUBSCRIBED,
  ANOTHER_CHECKOUT,
  closeOpenCheckouts,
  openOnlyCheckout,
  type CheckoutStripe,
} from "../lib/checkout-session";

/**
 * One workspace, one subscription (23 Dec 2026).
 *
 * The only guard on a second checkout was a column the webhook fills in after
 * the payment, so a checkout left open in another tab, or a plan chosen again
 * before the webhook landed, charged the workspace twice.
 *
 * The fake keeps Stripe's own rules: an open session can be paid once, only
 * an open one can be expired, and expiring any other throws.
 */

type Session = Pick<Stripe.Checkout.Session, "id" | "created" | "status" | "url" | "mode">;
type Subscription = Pick<Stripe.Subscription, "id" | "status">;

const CUSTOMER = "cus_1";
const PARAMS = {
  mode: "subscription",
  customer: CUSTOMER,
} satisfies Stripe.Checkout.SessionCreateParams;

let sessions: Session[];
let subscriptions: Subscription[];
/** The next session's `created` and id; the clock moves on unless a test holds it. */
let clock: number;
let tick: number;
let ids: string[];
/** Runs as each call reaches Stripe, for what happens in between. */
let before: Partial<Record<"listOpen" | "expire" | "listSubs", () => void | Promise<void>>>;

beforeEach(() => {
  sessions = [];
  subscriptions = [];
  clock = 100;
  tick = 1;
  ids = [];
  before = {};
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

function add(id: string, over: Partial<Session> = {}): Session {
  const s: Session = {
    id,
    created: clock,
    status: "open",
    url: `https://checkout.stripe.test/${id}`,
    mode: "subscription",
    ...over,
  };
  sessions.push(s);
  return s;
}

/** The customer finishes paying on Stripe's page. */
function pay(id: string) {
  const s = find(id);
  if (s.status !== "open") throw new Error(`${id} is ${s.status}: it cannot be paid`);
  s.status = "complete";
  subscriptions.push({ id: `sub_${id}`, status: "active" });
}

function find(id: string): Session {
  const s = sessions.find((x) => x.id === id);
  if (!s) throw new Error(`no session ${id}`);
  return s;
}

const open = () => sessions.filter((s) => s.status === "open").map((s) => s.id);

const fake = {
  checkout: {
    sessions: {
      create: async () => {
        const s = add(ids.shift() ?? `cs_${sessions.length + 1}`);
        clock += tick;
        return { ...s };
      },
      list: async (p: Stripe.Checkout.SessionListParams) => {
        expect(p).toMatchObject({ customer: CUSTOMER, status: "open" });
        await before.listOpen?.();
        return { data: sessions.filter((s) => s.status === "open").map((s) => ({ ...s })) };
      },
      expire: async (id: string) => {
        await before.expire?.();
        const s = find(id);
        if (s.status !== "open") throw new Error("Only Checkout Sessions with a status of open can be expired.");
        s.status = "expired";
        return { ...s };
      },
      retrieve: async (id: string) => ({ ...find(id) }),
    },
  },
  subscriptions: {
    list: async (p: Stripe.SubscriptionListParams) => {
      expect(p.customer).toBe(CUSTOMER);
      await before.listSubs?.();
      // Canceled ones too, which Stripe leaves out by default: the code must
      // not depend on that.
      return { data: subscriptions };
    },
  },
} satisfies CheckoutStripe;
const start = () => openOnlyCheckout(fake, PARAMS);

describe("openOnlyCheckout", () => {
  it("opens a checkout for a customer with nothing else going on", async () => {
    expect(await start()).toEqual({ ok: true, url: "https://checkout.stripe.test/cs_1" });
    expect(open()).toEqual(["cs_1"]);
  });

  it("closes a checkout left open in another tab, so it can no longer be paid", async () => {
    add("cs_old", { created: 1 });
    const result = await start();
    expect(result.ok).toBe(true);
    expect(open()).toEqual(["cs_2"]);
    expect(() => pay("cs_old")).toThrow(/cannot be paid/);
  });

  it("leaves a one-off payment alone", async () => {
    add("cs_payment", { created: 1, mode: "payment" });
    expect((await start()).ok).toBe(true);
    expect(open()).toContain("cs_payment");
  });

  it("refuses once Stripe has a subscription, though our webhook has not landed", async () => {
    subscriptions.push({ id: "sub_1", status: "active" });
    expect(await start()).toEqual({ ok: false, status: 409, error: ALREADY_SUBSCRIBED });
    expect(open(), "nothing left that could be paid").toEqual([]);
  });

  const MAY_STILL_CHARGE = [
    "active",
    "trialing",
    "past_due",
    "unpaid",
    "paused",
    "incomplete",
  ] satisfies Stripe.Subscription.Status[];
  for (const status of MAY_STILL_CHARGE) {
    it(`counts a subscription that is ${status}`, async () => {
      subscriptions.push({ id: "sub_1", status });
      expect((await start()).ok).toBe(false);
    });
  }

  for (const status of ["canceled", "incomplete_expired"] satisfies Stripe.Subscription.Status[]) {
    it(`lets somebody whose last one is ${status} buy again`, async () => {
      subscriptions.push({ id: "sub_1", status });
      expect((await start()).ok).toBe(true);
    });
  }

  it("refuses when the old checkout is paid just before it is closed", async () => {
    add("cs_old", { created: 1 });
    before.expire = () => {
      before.expire = undefined;
      pay("cs_old");
    };
    expect(await start()).toEqual({ ok: false, status: 409, error: ALREADY_SUBSCRIBED });
    expect(open()).toEqual([]);
  });

  it("refuses when the old checkout is paid before the open ones are listed", async () => {
    add("cs_old", { created: 1 });
    before.listOpen = () => pay("cs_old");
    expect((await start()).ok).toBe(false);
    expect(open()).toEqual([]);
  });

  it("refuses when an old checkout was paid but its subscription is not there yet", async () => {
    add("cs_old", { created: 1 });
    before.expire = () => {
      before.expire = undefined;
      find("cs_old").status = "complete";
    };
    expect(await start()).toEqual({ ok: false, status: 409, error: ANOTHER_CHECKOUT });
    expect(open()).toEqual([]);
  });

  it("carries on when somebody else closed the old checkout first", async () => {
    add("cs_old", { created: 1 });
    before.expire = () => {
      before.expire = undefined;
      find("cs_old").status = "expired";
    };
    expect((await start()).ok).toBe(true);
    expect(open()).toEqual(["cs_2"]);
  });

  it("does not hand over a checkout that a later request has closed", async () => {
    // The first had looked for others before the second existed.
    let second: ReturnType<typeof start> | undefined;
    before.listSubs = async () => {
      before.listSubs = undefined;
      second = start();
      await second;
    };
    expect(await start()).toEqual({ ok: false, status: 409, error: ANOTHER_CHECKOUT });
    expect(await second).toEqual({ ok: true, url: find("cs_2").url });
    expect(open()).toEqual(["cs_2"]);
  });

  it("hands over no checkout when Stripe does not answer", async () => {
    before.listSubs = () => {
      throw new Error("Stripe is down");
    };
    await expect(start()).rejects.toThrow("Stripe is down");
  });

  /** Holds everybody at one step until all `n` have reached it. */
  function meet(n: number): () => Promise<void> {
    let arrived = 0;
    let release: () => void;
    const all = new Promise<void>((r) => (release = r));
    return async () => {
      arrived += 1;
      if (arrived === n) release();
      await all;
    };
  }

  for (const [name, setUp] of [
    ["a second apart", () => {}],
    // `created` is whole seconds: the id has to settle it, whichever came first.
    ["in the same second, the higher id first", () => ((tick = 0), (ids = ["cs_b", "cs_a"]))],
    ["in the same second, the higher id last", () => ((tick = 0), (ids = ["cs_a", "cs_b"]))],
  ] satisfies [string, () => void][]) {
    it(`two at once leave exactly one that can be paid (${name})`, async () => {
      setUp();
      before.listOpen = meet(2);
      const results = await Promise.all([start(), start()]);
      const won = results.filter((r) => r.ok);
      expect(won).toHaveLength(1);
      expect(open()).toHaveLength(1);
      expect(won[0]).toEqual({ ok: true, url: find(open()[0]).url });
      expect(results.find((r) => !r.ok)).toMatchObject({ error: ANOTHER_CHECKOUT });
    });
  }
});

describe("closeOpenCheckouts", () => {
  it("closes every open subscription checkout and nothing else", async () => {
    add("cs_a");
    add("cs_b");
    add("cs_payment", { mode: "payment" });
    await closeOpenCheckouts(fake, CUSTOMER);
    expect(open()).toEqual(["cs_payment"]);
  });
});

describe("closeOpenCheckouts, when one will not close", () => {
  it("throws while it can still be paid, so the event is sent again", async () => {
    add("cs_a");
    before.expire = () => {
      throw new Error("Too many requests");
    };
    await expect(closeOpenCheckouts(fake, CUSTOMER)).rejects.toThrow("1 checkout(s) could not be closed");
  });

  it("does not throw for one that was just paid: a retry cannot undo it", async () => {
    add("cs_a");
    before.expire = () => pay("cs_a");
    await expect(closeOpenCheckouts(fake, CUSTOMER)).resolves.toBeUndefined();
  });
});

describe("the only way to open a checkout", () => {
  it("is lib/checkout-session.ts", () => {
    const root = join(__dirname, "..");
    const files = ["app", "lib", "components"].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
        .map((f) => join(dir, f).replaceAll("\\", "/")),
    );
    const openers = files.filter((f) => readFileSync(join(root, f), "utf8").includes("checkout.sessions.create("));
    expect(openers).toEqual(["lib/checkout-session.ts"]);
  });
});
