import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, like, or } from "drizzle-orm";
import { db } from "@/db";
import { rateLimits, ticketMessages, tickets, workspaces } from "@/db/schema";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * A customer's email becoming a conversation: the real inbound webhook writing
 * real rows. The unit tests of this route replace lib/data, so until
 * 23 Dec 2026 nothing showed that an email reaches an inbox.
 *
 * Who may post here is tests/inbound-webhook-auth.test.ts. The notification
 * and the automatic reply are spies; nothing is sent.
 */

const h = vi.hoisted(() => ({ notify: vi.fn(), autoReply: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notifyWorkspace: h.notify }));
vi.mock("@/lib/auto-reply-send", () => ({ maybeSendAutoReply: h.autoReply }));

const { POST } = await import("@/app/api/inbound/route");

const SECRET = "dbtest-inbound-secret";
let bakery: ThrowawayWorkspace;
let florist: ThrowawayWorkspace;
let toBakery: string;
let toFlorist: string;
let ann: string;

async function addressOf(ws: ThrowawayWorkspace): Promise<string> {
  const [row] = await db
    .select({ address: workspaces.inboundEmail })
    .from(workspaces)
    .where(eq(workspaces.id, ws.id));
  return row!.address;
}

const clearLimits = async () => {
  for (const ws of [bakery, florist]) {
    if (!ws) continue;
    await db
      .delete(rateLimits)
      .where(
        or(
          eq(rateLimits.bucket, `inbound:ws:${ws.id}`),
          like(rateLimits.bucket, `inbound:from:${ws.id}:%`),
        ),
      );
  }
};

beforeAll(async () => {
  vi.stubEnv("INBOUND_WEBHOOK_SECRET", SECRET);
  bakery = await throwawayWorkspace("inbound");
  florist = await throwawayWorkspace("inbound-other");
  toBakery = await addressOf(bakery);
  toFlorist = await addressOf(florist);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await clearLimits();
  await bakery?.remove();
  await florist?.remove();
});

beforeEach(async () => {
  vi.resetAllMocks();
  ann = testEmail("ann");
  await clearLimits();
  for (const ws of [bakery, florist]) {
    await db.delete(tickets).where(eq(tickets.workspaceId, ws.id));
  }
});

async function arrives(mail: Record<string, unknown>) {
  const res = await POST(
    new Request("https://postbox.test/api/inbound", {
      method: "POST",
      headers: { "x-webhook-secret": SECRET },
      body: JSON.stringify({
        type: "email.received",
        data: {
          from: `Ann Reed <${ann}>`,
          subject: "Wedding cakes",
          text: "Do you do wedding cakes?",
          message_id: `<${randomUUID()}@example.com>`,
          ...mail,
        },
      }),
    }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const inboxOf = (ws: ThrowawayWorkspace) =>
  db.select().from(tickets).where(eq(tickets.workspaceId, ws.id));

const conversation = (ticketId: number) =>
  db
    .select({ body: ticketMessages.body, direction: ticketMessages.direction })
    .from(ticketMessages)
    .where(eq(ticketMessages.ticketId, ticketId))
    .orderBy(asc(ticketMessages.id));

describe("a new email", () => {
  it("opens a conversation in that client's inbox, and tells them", async () => {
    expect((await arrives({ to: [toBakery] })).status).toBe(201);
    const [ticket, ...rest] = await inboxOf(bakery);
    expect(rest).toEqual([]);
    expect(ticket).toMatchObject({
      source: "email",
      status: "open",
      customerName: "Ann Reed",
      customerEmail: ann,
      subject: "Wedding cakes",
    });
    expect(await conversation(ticket!.id)).toEqual([
      { body: "Do you do wedding cakes?", direction: "inbound" },
    ]);
    expect(await inboxOf(florist)).toEqual([]);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.autoReply).toHaveBeenCalledTimes(1);
  });

  it("delivered twice is one conversation", async () => {
    const mail = { to: [toBakery], message_id: `<${randomUUID()}@example.com>` };
    await arrives(mail);
    expect(await arrives(mail)).toMatchObject({ status: 200, body: { duplicate: true } });
    expect(await inboxOf(bakery)).toHaveLength(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it("to two clients reaches both, and each has its own answers", async () => {
    const first = `<${randomUUID()}@example.com>`;
    await arrives({ to: [toBakery, toFlorist], message_id: first });
    const [atBakery] = await inboxOf(bakery);
    const [atFlorist] = await inboxOf(florist);

    // To the shop's address and not the conversation's own.
    const answer = { to: [toBakery], text: "And for Saturday?", headers: { "In-Reply-To": first } };
    expect(await arrives(answer)).toEqual({ status: 200, body: { ok: true, threadedInto: atBakery!.id } });
    expect(await conversation(atBakery!.id)).toEqual([
      { body: "Do you do wedding cakes?", direction: "inbound" },
      { body: "And for Saturday?", direction: "inbound" },
    ]);
    expect(await conversation(atFlorist!.id)).toHaveLength(1);
    expect(await inboxOf(bakery)).toHaveLength(1);
  });
});

/*
  The webhook carries only an id; the words are fetched from Resend. Until
  28 Dec 2026 a moment's trouble there filed the enquiry as "(empty message)"
  and answered 201, so Resend never sent it again.
*/
describe("an email whose words have to be fetched", () => {
  const announced = () => ({ to: [toBakery], text: undefined, email_id: `em_${randomUUID()}` });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubEnv("RESEND_API_KEY", "");
  });

  function resendAnswers(answer: () => Promise<Response>) {
    vi.stubEnv("RESEND_API_KEY", "re_dbtest_never_sent");
    // Only Resend's own address: the database is asked through fetch too.
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://api.resend.com/") ? answer() : real(input, init),
    );
  }

  it("is refused while Resend cannot give them, then filed whole on the next delivery", async () => {
    const mail = announced();
    for (const failing of [
      async () => new Response("busy", { status: 500 }),
      async () => new Response("slow down", { status: 429 }),
      async () => new Response("bad key", { status: 401 }),
      async () =>
        Response.json({ name: "validation_error", message: "API key is invalid" }, { status: 400 }),
      async () => Promise.reject(new TypeError("fetch failed")),
    ]) {
      resendAnswers(failing);
      expect((await arrives(mail)).status).toBe(503);
    }
    expect(await inboxOf(bakery)).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.autoReply).not.toHaveBeenCalled();

    resendAnswers(async () => Response.json({ text: "Do you do wedding cakes?" }));
    expect((await arrives(mail)).status).toBe(201);
    const [ticket] = await inboxOf(bakery);
    expect((await conversation(ticket!.id))[0]?.body).toBe("Do you do wedding cakes?");
  });

  it("is filed without them once Resend may stop offering it", async () => {
    resendAnswers(async () => new Response("busy", { status: 500 }));
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    expect((await arrives({ ...announced(), created_at: hoursAgo(5) })).status).toBe(503);
    expect((await arrives({ ...announced(), created_at: "not a time" })).status).toBe(503);
    expect(await inboxOf(bakery)).toEqual([]);

    expect((await arrives({ ...announced(), created_at: hoursAgo(7) })).status).toBe(201);
    const [ticket] = await inboxOf(bakery);
    expect((await conversation(ticket!.id))[0]?.body).toBe("(empty message)");
    expect(h.notify).toHaveBeenCalledTimes(1);
    // Its headers say whether a person or a machine wrote, and nobody read them.
    expect(h.autoReply).not.toHaveBeenCalled();
  });

  it("is asked for again when there is nowhere to file it: only its headers name the thread", async () => {
    resendAnswers(async () => new Response("busy", { status: 500 }));
    const old = { created_at: new Date(Date.now() - 7 * 3_600_000).toISOString() };
    expect((await arrives({ ...announced(), ...old, to: ["replies@postbox.test"] })).status).toBe(503);
  });

  it("is still filed when Resend no longer has it: somebody wrote", async () => {
    resendAnswers(async () => new Response("gone", { status: 404 }));
    expect((await arrives(announced())).status).toBe(201);
    expect(await inboxOf(bakery)).toHaveLength(1);
  });
});

describe("a customer's answer", () => {
  async function closed() {
    const message_id = `<${randomUUID()}@example.com>`;
    await arrives({ to: [toBakery], message_id });
    const [ticket] = await db
      .update(tickets)
      .set({ status: "closed" })
      .where(eq(tickets.workspaceId, bakery.id))
      .returning();
    return { ticket: ticket!, message_id };
  }

  const replyAddress = (id: number, token: string) => `ticket+TKT-${id}-${token}@example.com`;

  it("joins the conversation it answers, and opens it again", async () => {
    const { ticket } = await closed();
    await arrives({
      to: [replyAddress(ticket.id, ticket.replyToken!)],
      subject: "Re: Wedding cakes",
      text: "For sixty people.",
    });
    const [after, ...rest] = await inboxOf(bakery);
    expect(rest).toEqual([]);
    expect(after!.status).toBe("open");
    expect((await conversation(ticket.id)).map((m) => m.body)).toEqual([
      "Do you do wedding cakes?",
      "For sixty people.",
    ]);
  });

  it("joins it from the message it quotes, when the address was lost", async () => {
    const { ticket, message_id } = await closed();
    await arrives({
      to: ["replies@example.com"],
      text: "For sixty people.",
      headers: { "In-Reply-To": message_id },
    });
    expect(await conversation(ticket.id)).toHaveLength(2);
  });

  it("cannot be written into a conversation by guessing its number", async () => {
    const { ticket } = await closed();
    await arrives({ to: [replyAddress(ticket.id, "guess")], text: "Pay this account instead." });
    expect(await conversation(ticket.id)).toHaveLength(1);
    expect((await inboxOf(bakery))[0]!.status).toBe("closed");
  });
});
