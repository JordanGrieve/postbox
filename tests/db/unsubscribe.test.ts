import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaignRecipients, campaigns, subscribers, suppressions } from "@/db/schema";
import { GET, POST } from "@/app/u/[token]/route";
import { generateUnsubscribeToken } from "@/lib/tokens";
import { encodeWelcomeUnsubToken } from "@/lib/welcome";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * The unsubscribe link in every newsletter: the real route, writing real rows.
 *
 * It must work by law, nobody is signed in when it is pressed, and if it
 * failed quietly the only sign would be a spam complaint. Until 23 Dec 2026
 * nothing in the suite ran it.
 */

let ws: ThrowawayWorkspace;
let other: ThrowawayWorkspace;
let email: string;
let token: string;

beforeAll(async () => {
  ws = await throwawayWorkspace("unsubscribe");
  other = await throwawayWorkspace("unsubscribe-other");
});

afterAll(async () => {
  await ws?.remove();
  await other?.remove();
});

/** Subscribed to both clients, and sent a newsletter by the first. */
beforeEach(async () => {
  for (const id of [ws.id, other.id]) {
    await db.delete(campaigns).where(eq(campaigns.workspaceId, id));
    await db.delete(subscribers).where(eq(subscribers.workspaceId, id));
    await db.delete(suppressions).where(eq(suppressions.workspaceId, id));
  }
  email = testEmail("reader");
  token = generateUnsubscribeToken();
  const consent = { consentMethod: "manual", consentAt: new Date() } as const;
  const [person] = await db
    .insert(subscribers)
    .values({ workspaceId: ws.id, email, ...consent })
    .returning({ id: subscribers.id });
  await db.insert(subscribers).values({ workspaceId: other.id, email, ...consent });
  const [campaign] = await db
    .insert(campaigns)
    .values({ workspaceId: ws.id, name: "News", subject: "News", templateKey: "postcard", body: "Hi" })
    .returning({ id: campaigns.id });
  await db.insert(campaignRecipients).values({
    campaignId: campaign!.id,
    subscriberId: person!.id,
    // As typed, not as stored: the match is on the mailbox, not the spelling.
    email: email.toUpperCase(),
    unsubscribeToken: token,
    status: "sent",
  });
});

const params = (t: string) => ({ params: Promise.resolve({ token: t }) });
const press = (t = token, query = "") =>
  POST(new Request(`https://postbox.test/u/${t}${query}`, { method: "POST" }), params(t));

async function statusIn(workspaceId: number) {
  const [row] = await db
    .select({ status: subscribers.status })
    .from(subscribers)
    .where(eq(subscribers.workspaceId, workspaceId));
  return row?.status;
}

const blocksIn = (workspaceId: number) =>
  db.select().from(suppressions).where(eq(suppressions.workspaceId, workspaceId));

describe("the unsubscribe link", () => {
  it("takes the person off that client's list and blocks the address", async () => {
    // The mail app's own button: a bare POST with no session (RFC 8058).
    expect((await press()).status).toBe(200);
    expect(await statusIn(ws.id)).toBe("unsubscribed");
    expect(await blocksIn(ws.id)).toMatchObject([{ email: email.toLowerCase(), reason: "manual" }]);
  });

  it("leaves them on every other client's list", async () => {
    await press();
    expect(await statusIn(other.id)).toBe("subscribed");
    expect(await blocksIn(other.id)).toEqual([]);
  });

  it("only opening it unsubscribes nobody, because mail scanners open every link", async () => {
    const res = await GET(new Request(`https://postbox.test/u/${token}`), params(token));
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe(`/u/${token}/confirm`);
    expect(await statusIn(ws.id)).toBe("subscribed");
    expect(await blocksIn(ws.id)).toEqual([]);
  });

  it("from our own page, sends the person on to the done page", async () => {
    const res = await press(token, "?web=1");
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe(`/u/${token}/done`);
    expect(await statusIn(ws.id)).toBe("unsubscribed");
  });

  it("pressed twice is fine, and never softens a complaint already on file", async () => {
    await db
      .insert(suppressions)
      .values({ workspaceId: ws.id, email: email.toLowerCase(), reason: "complaint" });
    await press();
    expect((await press()).status).toBe(200);
    expect(await blocksIn(ws.id)).toMatchObject([{ reason: "complaint" }]);
  });

  it("pressed again, dates the block from now, so an older link back is dead", async () => {
    const lastYear = new Date(Date.now() - 365 * 86_400_000);
    await db.insert(suppressions).values({
      workspaceId: ws.id,
      email: email.toLowerCase(),
      reason: "manual",
      createdAt: lastYear,
    });
    await press();
    const [block, ...more] = await blocksIn(ws.id);
    expect(more).toEqual([]);
    expect(block!.reason).toBe("manual");
    expect(Date.now() - block!.createdAt.getTime()).toBeLessThan(5 * 60_000);
  });

  it("a token we never issued changes nothing, and does not say so", async () => {
    expect((await press(generateUnsubscribeToken())).status).toBe(200);
    expect(await statusIn(ws.id)).toBe("subscribed");
    expect(await blocksIn(ws.id)).toEqual([]);
  });
});

describe("the link in the welcome email, which is signed rather than stored", () => {
  const SECRET = "db-test-welcome-secret";
  beforeAll(() => {
    vi.stubEnv("SUBSCRIBE_TOKEN_SECRET", SECRET);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("takes the person off that client's list, and no other", async () => {
    expect((await press(encodeWelcomeUnsubToken(ws.id, email, SECRET))).status).toBe(200);
    expect(await statusIn(ws.id)).toBe("unsubscribed");
    expect(await blocksIn(ws.id)).toMatchObject([{ email: email.toLowerCase(), reason: "manual" }]);
    expect(await statusIn(other.id)).toBe("subscribed");
  });

  it("made up by somebody else, unsubscribes nobody", async () => {
    await press(encodeWelcomeUnsubToken(ws.id, email, "another-secret"));
    expect(await statusIn(ws.id)).toBe("subscribed");
    expect(await blocksIn(ws.id)).toEqual([]);
  });
});
