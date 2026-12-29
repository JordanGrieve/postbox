import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  contacts,
  ingestionFailures,
  rateLimits,
  subscribers,
  suppressions,
  ticketMessages,
  tickets,
  workspaces,
} from "@/db/schema";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { encodeConfirmToken } from "@/lib/subscribe";
import type { WelcomeSendResult } from "@/lib/welcome-store";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * The two endpoints on our clients' own websites: the contact form and the
 * newsletter signup. The real routes, writing real rows.
 *
 * They are what a client pays for, a stranger can call them, and nothing ran
 * either until 23 Dec 2026. An enquiry that vanishes here is the failure this
 * product exists to prevent, and neither the client nor their customer would
 * be told.
 *
 * Mail is not sent (tests/db/setup.ts). The welcome is replaced by a spy, so
 * the test can say when one is due.
 */

const h = vi.hoisted(() => ({ welcome: vi.fn() }));
vi.mock("@/lib/welcome-store", async (original) => ({
  ...(await original<typeof import("@/lib/welcome-store")>()),
  sendWelcomeEmail: h.welcome,
}));

const contact = await import("@/app/api/tickets/[id]/route");
const signup = await import("@/app/api/subscribe/[key]/route");
const confirm = await import("@/app/api/subscribe-confirm/route");

const SECRET = "db-test-subscribe-secret";
let ws: ThrowawayWorkspace;
let key: string;

// A documentation address (RFC 5737): nobody's.
const IP = "203.0.113.77";
const buckets = () => [
  `ingest:${ws.id}`,
  `subscribe:ws:${ws.id}`,
  `subscribe:ip:${IP}`,
  // Where a refused key is counted when the caller has no address.
  "badkey:ip:unknown",
];

beforeAll(async () => {
  vi.stubEnv("SUBSCRIBE_TOKEN_SECRET", SECRET);
  ws = await throwawayWorkspace("public-forms");
  const [row] = await db
    .select({ key: workspaces.apiKey })
    .from(workspaces)
    .where(eq(workspaces.id, ws.id));
  key = row!.key;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (!ws) return;
  await db.delete(rateLimits).where(inArray(rateLimits.bucket, buckets()));
  await ws.remove();
});

beforeEach(async () => {
  h.welcome.mockReset();
  h.welcome.mockResolvedValue({ sent: true } satisfies WelcomeSendResult);
  await db.delete(rateLimits).where(inArray(rateLimits.bucket, buckets()));
  await db.delete(tickets).where(eq(tickets.workspaceId, ws.id));
  await db.delete(subscribers).where(eq(subscribers.workspaceId, ws.id));
  await db.delete(suppressions).where(eq(suppressions.workspaceId, ws.id));
  await db.delete(ingestionFailures).where(eq(ingestionFailures.workspaceId, ws.id));
});

function post(
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
): Request {
  return new Request(`https://postbox.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(fields),
  });
}

const enquire = (fields: Record<string, string>, as = key) =>
  contact.POST(post(`/api/tickets/${as}`, fields), { params: Promise.resolve({ id: as }) });

const subscribe = (fields: Record<string, string>, headers?: Record<string, string>) =>
  signup.POST(post(`/api/subscribe/${key}`, fields, headers), { params: Promise.resolve({ key }) });

const inInbox = () => db.select().from(tickets).where(eq(tickets.workspaceId, ws.id));
const onList = () => db.select().from(subscribers).where(eq(subscribers.workspaceId, ws.id));

async function refusals(): Promise<string[]> {
  const rows = await db
    .select({ reason: ingestionFailures.reason })
    .from(ingestionFailures)
    .where(eq(ingestionFailures.workspaceId, ws.id));
  return rows.map((r) => r.reason);
}

/** Uses up a bucket the way that many real submissions would. */
async function exhaust(bucket: string, opts?: { max: number; windowMs: number }) {
  await rateLimitDurable(bucket, opts);
  await db.update(rateLimits).set({ count: 10_000 }).where(eq(rateLimits.bucket, bucket));
}

describe("the contact form", () => {
  it("puts the enquiry in the client's inbox, with who sent it and what they said", async () => {
    const email = testEmail("Enquirer");
    const res = await enquire({ name: "Ann Reed", email, message: "Do you do wedding cakes?" });
    expect(res.status).toBe(201);

    const [ticket, ...rest] = await inInbox();
    expect(rest).toEqual([]);
    expect(ticket).toMatchObject({
      source: "contact_form",
      status: "open",
      customerName: "Ann Reed",
      customerEmail: email.toLowerCase(),
      subject: "Do you do wedding cakes?",
    });
    const messages = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.ticketId, ticket!.id));
    expect(messages[0]).toMatchObject({
      direction: "inbound",
      body: "Do you do wedding cakes?",
    });
    const people = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.workspaceId, ws.id), eq(contacts.email, email.toLowerCase())));
    expect(people).toHaveLength(1);
  });

  it("takes Shopify's field names, and a company name is not a bot", async () => {
    const res = await enquire({
      "contact[name]": "Marcus Bell",
      "contact[email]": testEmail("shopify"),
      "contact[body]": "Do you do corporate orders?",
      company: "Bell & Sons Ltd",
    });
    expect(res.status).toBe(201);
    expect(await inInbox()).toHaveLength(1);
  });

  it("tells the client every box the customer ticked", async () => {
    const form = new URLSearchParams({
      name: "Ann Reed",
      email: testEmail("ticks"),
      message: "Can you quote?",
    });
    for (const service of ["Cleaning", "Gardening", "Painting"]) form.append("services[]", service);
    const res = await contact.POST(
      new Request(`https://postbox.test/api/tickets/${key}`, { method: "POST", body: form }),
      { params: Promise.resolve({ id: key }) },
    );
    expect(res.status).toBe(201);
    const [ticket] = await inInbox();
    const [message] = await db
      .select()
      .from(ticketMessages)
      .where(eq(ticketMessages.ticketId, ticket!.id));
    expect(message!.body).toBe("Can you quote?\n\nServices: Cleaning, Gardening, Painting");
  });

  it("refuses an unknown key and writes nothing", async () => {
    // Not key-shaped, so the refusal itself is not logged either.
    const res = await enquire({ name: "A", email: "a@example.com", message: "Hi" }, "nope");
    expect(res.status).toBe(401);
    expect(await inInbox()).toEqual([]);
  });

  it("says what is missing, and records it against the client", async () => {
    const res = await enquire({ name: "Ann", email: testEmail("empty") });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("message") });
    expect(await inInbox()).toEqual([]);
    expect(await refusals()).toEqual(["missing_fields"]);
  });

  it("tells a bot it worked, and files nothing", async () => {
    const res = await enquire({
      name: "Bot",
      email: testEmail("bot"),
      message: "Buy now",
      pb_hp_link: "x",
    });
    expect(res.status).toBe(201);
    expect(await inInbox()).toEqual([]);
    expect(await refusals()).toEqual(["honeypot"]);
  });

  it("over the limit, answers 429 and records whose enquiry was turned away", async () => {
    await exhaust(`ingest:${ws.id}`);
    const res = await enquire({ name: "Ann", email: testEmail("busy"), message: "Hello" });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await inInbox()).toEqual([]);
    expect(await refusals()).toEqual(["rate_limited"]);
  });
});

describe("the newsletter signup", () => {
  it("adds the person at once, with the evidence of their consent, and welcomes them", async () => {
    const email = testEmail("signup");
    const res = await subscribe(
      { email, name: "Ann" },
      { "x-vercel-forwarded-for": IP, referer: "https://bakery.example/news?utm_source=x" },
    );
    // 202 is what every install prompt told a client's website to expect.
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ok: true, subscribed: true });

    const [person] = await onList();
    expect(person).toMatchObject({
      email,
      status: "subscribed",
      consentMethod: "signup_form",
      consentAt: expect.any(Date),
      consentIp: IP,
      consentSource: expect.stringContaining("https://bakery.example/news"),
    });
    // They confirmed nothing, and the record must not claim they did.
    expect(person!.consentSource).not.toMatch(/double/i);
    expect(h.welcome).toHaveBeenCalledTimes(1);
    expect(h.welcome).toHaveBeenCalledWith({ workspaceId: ws.id, email, name: "Ann" });
  });

  it("the same person again changes nothing: no second row, consent or welcome", async () => {
    const email = testEmail("again");
    await subscribe({ email });
    const [first] = await onList();
    await subscribe({ email });
    const after = await onList();
    expect(after).toHaveLength(1);
    expect(after[0]!.consentAt).toEqual(first!.consentAt);
    expect(h.welcome).toHaveBeenCalledTimes(1);
  });

  it("never puts back somebody who complained, and does not say so", async () => {
    const email = testEmail("complained");
    await db.insert(suppressions).values({
      workspaceId: ws.id,
      email: email.toUpperCase(),
      reason: "complaint",
    });
    expect((await subscribe({ email })).status).toBe(202);
    expect(await onList()).toEqual([]);
    expect(h.welcome).not.toHaveBeenCalled();
  });

  it("over the limit, answers 429, adds nobody, and records it", async () => {
    await exhaust(`subscribe:ws:${ws.id}`, { max: 60, windowMs: 60_000 });
    expect((await subscribe({ email: testEmail("flood") })).status).toBe(429);
    expect(await onList()).toEqual([]);
    expect(await refusals()).toEqual(["rate_limited"]);
  });

  it("lets one visitor in five times a minute, so it cannot be used to flood strangers", async () => {
    const answers: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await subscribe({ email: testEmail(`bomb${i}`) }, { "x-vercel-forwarded-for": IP });
      answers.push(res.status);
    }
    expect(answers).toEqual([202, 202, 202, 202, 202, 429]);
    expect(await onList()).toHaveLength(5);
  });

  it("waits for the welcome, which Vercel would drop once it has answered", async () => {
    let sent = false;
    h.welcome.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      sent = true;
      return { sent: true } satisfies WelcomeSendResult;
    });
    await subscribe({ email: testEmail("waits") });
    expect(sent).toBe(true);
  });

  it("works on a deployment with no token secret, because it needs no token", async () => {
    vi.stubEnv("SUBSCRIBE_TOKEN_SECRET", "");
    vi.stubEnv("INBOUND_WEBHOOK_SECRET", "");
    try {
      expect((await subscribe({ email: testEmail("no-secret") })).status).toBe(202);
      expect(await onList()).toHaveLength(1);
    } finally {
      vi.stubEnv("SUBSCRIBE_TOKEN_SECRET", SECRET);
    }
  });

  it("a bot filling the hidden field is told it worked and is not added", async () => {
    const res = await subscribe({ email: testEmail("bot"), pb_hp_website: "http://spam.example" });
    // The answer a real signup gets here, "subscribed" included.
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ok: true, subscribed: true });
    expect(await onList()).toEqual([]);
    expect(h.welcome).not.toHaveBeenCalled();
    expect(await refusals()).toEqual(["honeypot"]);
  });

  it("somebody who fills in the form's own Company and Website is added", async () => {
    // Until 29 Dec 2026 they were thrown away as a bot and told it worked.
    const email = testEmail("company");
    await subscribe({ email, company: "Bell & Sons Ltd", website: "https://bell.example" });
    expect(await onList()).toMatchObject([{ email, status: "subscribed" }]);
    expect(h.welcome).toHaveBeenCalledTimes(1);
    expect(await refusals()).toEqual([]);
  });
});

describe("a form that posts from the client's own page", () => {
  it("may read the answer, whether it worked or not", async () => {
    const answers = [
      await contact.OPTIONS(),
      await signup.OPTIONS(),
      await enquire({ name: "Ann", email: testEmail("cors"), message: "Hi" }),
      await enquire({ name: "Ann" }),
      await subscribe({ email: testEmail("cors") }),
      await subscribe({ email: "nonsense" }),
    ];
    expect(answers.map((r) => r.status)).toEqual([204, 204, 201, 400, 202, 400]);
    for (const r of answers) expect(r.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});

describe("a client who asks for confirmation first", () => {
  beforeAll(async () => {
    await db
      .update(workspaces)
      .set({ requireSignupConfirmation: true })
      .where(eq(workspaces.id, ws.id));
  });
  afterAll(async () => {
    await db
      .update(workspaces)
      .set({ requireSignupConfirmation: false })
      .where(eq(workspaces.id, ws.id));
  });

  function press(token: string) {
    const body = new FormData();
    body.set("t", token);
    return confirm.POST(
      new Request("https://postbox.test/api/subscribe-confirm", { method: "POST", body }),
    );
  }

  const token = (email: string, secret = SECRET) =>
    encodeConfirmToken(
      {
        workspaceId: ws.id,
        email,
        name: null,
        consentSource: "https://bakery.example",
        issuedAt: Date.now(),
        nonce: "dbtest-nonce-0001",
      },
      secret,
    );

  it("adds nobody until the link is pressed", async () => {
    const email = testEmail("confirm");
    const res = await subscribe({ email });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ subscribed: false });
    expect(await onList()).toEqual([]);

    await press(token(email));
    expect(await onList()).toMatchObject([{ email, status: "subscribed" }]);
    expect(h.welcome).toHaveBeenCalledTimes(1);
  });

  it("gives a bot the same answer as anybody else", async () => {
    const res = await subscribe({ email: testEmail("bot2"), pb_hp_link: "x" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ok: true, subscribed: false });
    expect(await refusals()).toEqual(["honeypot"]);
  });

  it("cannot be skipped by a field in the form", async () => {
    await subscribe({ email: testEmail("skip"), confirm: "0", double: "0", optin: "single" });
    expect(await onList()).toEqual([]);
  });

  it("a link signed with another secret adds nobody", async () => {
    const res = await press(token(testEmail("forged"), "some-other-secret-entirely"));
    expect(res.headers.get("Location")).toContain("/s/confirm?e=1");
    expect(await onList()).toEqual([]);
  });
});
