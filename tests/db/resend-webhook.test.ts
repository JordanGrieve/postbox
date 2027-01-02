import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  campaignRecipients,
  campaigns,
  subscribers,
  suppressions,
  ticketMessages,
  tickets,
} from "@/db/schema";
import { addMessage, createTicket } from "@/lib/data";
import { generateUnsubscribeToken } from "@/lib/tokens";
import { POST } from "@/app/api/webhooks/resend/route";
import { svixHeaders, svixSecret } from "../svix-signature";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * What Resend tells us happened to an email, written to real rows.
 *
 * A bounce or a complaint that is not acted on is mailed again next month, and
 * every client shares the sending domain that pays for it. Who may call this
 * is tests/resend-webhook.test.ts; both replaced a file that matched the
 * route's source text, 23 Dec 2026.
 */

const SECRET = svixSecret("dbtest-delivery");
let ws: ThrowawayWorkspace;
let other: ThrowawayWorkspace;
let email: string;
/** The provider's id for the newsletter, and for a reply to a customer. */
let news: string;
let reply: string;

beforeAll(async () => {
  vi.stubEnv("RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET", SECRET);
  ws = await throwawayWorkspace("resend");
  other = await throwawayWorkspace("resend-other");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await ws?.remove();
  await other?.remove();
});

beforeEach(async () => {
  for (const id of [ws.id, other.id]) {
    await db.delete(campaigns).where(eq(campaigns.workspaceId, id));
    await db.delete(subscribers).where(eq(subscribers.workspaceId, id));
    await db.delete(suppressions).where(eq(suppressions.workspaceId, id));
    await db.delete(tickets).where(eq(tickets.workspaceId, id));
  }
  email = testEmail("reader");
  news = `re_dbtest_${randomUUID()}`;
  reply = `re_dbtest_${randomUUID()}`;

  const consent = { email, consentMethod: "manual", consentAt: new Date() } as const;
  const [person] = await db
    .insert(subscribers)
    .values({ workspaceId: ws.id, ...consent })
    .returning({ id: subscribers.id });
  await db.insert(subscribers).values({ workspaceId: other.id, ...consent });
  const [campaign] = await db
    .insert(campaigns)
    .values({ workspaceId: ws.id, name: "News", subject: "News", templateKey: "postcard", body: "Hi" })
    .returning({ id: campaigns.id });
  await db.insert(campaignRecipients).values({
    campaignId: campaign!.id,
    subscriberId: person!.id,
    email,
    unsubscribeToken: generateUnsubscribeToken(),
    status: "sent",
    providerMessageId: news,
  });

  const ticket = await createTicket({
    workspaceId: ws.id,
    source: "email",
    customerName: "Ann",
    customerEmail: email,
    subject: "Opening hours",
    body: "When are you open?",
  });
  await addMessage({
    workspaceId: ws.id,
    ticketId: ticket.id,
    direction: "outbound",
    body: "Until eight.",
    providerMessageId: reply,
    deliveryStatus: "sent",
  });
});

async function resendSays(type: string, id: string, bounce?: { type: string }) {
  const body = JSON.stringify({ type, data: { email_id: id, bounce } });
  const res = await POST(
    new Request("https://postbox.test/api/webhooks/resend", {
      method: "POST",
      headers: svixHeaders(SECRET, body),
      body,
    }),
  );
  // Anything else, and Resend retries and in the end switches the endpoint off.
  expect(res.status).toBe(200);
}

async function newsletterStatus() {
  const [row] = await db
    .select({ status: campaignRecipients.status })
    .from(campaignRecipients)
    .where(eq(campaignRecipients.providerMessageId, news));
  return row?.status;
}

async function replyStatus() {
  const [row] = await db
    .select({ status: ticketMessages.deliveryStatus })
    .from(ticketMessages)
    .where(eq(ticketMessages.providerMessageId, reply));
  return row?.status;
}

const blocksIn = (workspaceId: number) =>
  db.select().from(suppressions).where(eq(suppressions.workspaceId, workspaceId));

describe("a newsletter", () => {
  it("that bounced for good is never sent to that address again, by that client only", async () => {
    await resendSays("email.bounced", news, { type: "Permanent" });
    expect(await newsletterStatus()).toBe("bounced");
    expect(await blocksIn(ws.id)).toMatchObject([{ email, reason: "hard_bounce" }]);
    expect(await blocksIn(other.id)).toEqual([]);
  });

  it("that bounced for now blocks nobody", async () => {
    await resendSays("email.bounced", news, { type: "Transient" });
    expect(await blocksIn(ws.id)).toEqual([]);
  });

  it("reported as spam blocks the address, and a late bounce does not hide it", async () => {
    await resendSays("email.complained", news);
    await resendSays("email.bounced", news, { type: "Permanent" });
    expect(await newsletterStatus()).toBe("complained");
    expect(await blocksIn(ws.id)).toMatchObject([{ email, reason: "complaint" }]);
  });

  it("is marked delivered, but not once it has bounced", async () => {
    await resendSays("email.delivered", news);
    expect(await newsletterStatus()).toBe("delivered");
    await resendSays("email.bounced", news, { type: "Permanent" });
    await resendSays("email.delivered", news);
    expect(await newsletterStatus()).toBe("bounced");
  });
});

it("news of a message we never sent is answered and changes nothing", async () => {
  await resendSays("email.delivered", `re_dbtest_${randomUUID()}`);
  expect(await newsletterStatus()).toBe("sent");
  expect(await replyStatus()).toBe("sent");
});

describe("a reply to a customer", () => {
  it("only ever moves forward, whatever order the events arrive in", async () => {
    await resendSays("email.delivered", reply);
    expect(await replyStatus()).toBe("delivered");
    await resendSays("email.sent", reply);
    expect(await replyStatus()).toBe("delivered");
    await resendSays("email.bounced", reply, { type: "Permanent" });
    await resendSays("email.delivered", reply);
    expect(await replyStatus()).toBe("bounced");
  });

  it("learns the Message-ID it went out with, so the customer's answer finds it", async () => {
    // Without it, an answer sent to replies@ matched nothing (22 Nov 2026).
    // The database driver uses fetch too, so only Resend's address is faked.
    const real = globalThis.fetch;
    const asked: string[] = [];
    vi.stubEnv("RESEND_API_KEY", "re_dbtest_not_a_key");
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://api.resend.com/")) return real(input, init);
      asked.push(url);
      return Promise.resolve(Response.json({ message_id: `<${reply}@ses.example>` }));
    });
    try {
      await resendSays("email.sent", reply);
    } finally {
      vi.unstubAllGlobals();
      delete process.env.RESEND_API_KEY;
    }
    expect(asked).toEqual([`https://api.resend.com/emails/${reply}`]);
    const [row] = await db
      .select({ messageId: ticketMessages.messageId })
      .from(ticketMessages)
      .where(eq(ticketMessages.providerMessageId, reply));
    expect(row?.messageId).toBe(`<${reply}@ses.example>`);
  });

  it("that bounced does not touch the newsletter list", async () => {
    // It would stop a business answering a customer with an open enquiry.
    await resendSays("email.bounced", reply, { type: "Permanent" });
    expect(await blocksIn(ws.id)).toEqual([]);
  });

  it("is not touched by news of another message", async () => {
    await resendSays("email.bounced", news, { type: "Permanent" });
    expect(await replyStatus()).toBe("sent");
  });
});
