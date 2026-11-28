import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Ticket, Workspace } from "@/db/schema";
import type { RateLimitResult } from "@/lib/rate-limit";

/**
 * A website builder's form notification becomes a conversation with the
 * visitor, not with the builder (28 Nov 2026).
 *
 * Behavioural, like tests/inbound-dedupe.test.ts: a real Request into the
 * route, and assertions on what it wrote. The rule itself is pinned in
 * tests/inbound-sender.test.ts; this proves the route uses it for new
 * conversations, and that the parts that must not move — the rate limit's
 * key, de-duplication, replies into an existing thread — did not.
 */

const SECRET = "inbound-reply-to-secret";

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
  },
}));
vi.mock("@/lib/config", () => ({
  EMAIL_FROM_ADDRESS: "replies@postbox.test",
  INBOUND_DOMAIN: "inbound.test",
  PUBLIC_CONTACT_LOCAL_PART: "hello",
  POSTBOX_CONTACT_KEY: null,
}));
vi.mock("@/lib/svix", () => ({ verifySvixSignature: vi.fn(() => false) }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notifyWorkspace: vi.fn() }));
vi.mock("@/lib/auto-reply-send", () => ({ maybeSendAutoReply: vi.fn() }));
vi.mock("@/lib/data", () => ({
  getWorkspaceByInboundEmail: vi.fn(),
  getWorkspaceById: vi.fn(),
  getTicket: vi.fn(),
  createTicket: vi.fn(),
  addMessage: vi.fn(),
  upsertContact: vi.fn(),
  backfillOutboundMessageId: vi.fn(),
  messageIdExists: vi.fn(),
  findTicketByReferencedMessageIds: vi.fn(),
}));

const { POST } = await import("@/app/api/inbound/route");
const { rateLimitDurable } = await import("@/lib/rate-limit-store");
const data = await import("@/lib/data");

const bakery = {
  id: 42,
  name: "Bakery",
  inboundEmail: "bakery@inbound.test",
  sendingEmail: "replies@postbox.test",
} satisfies Partial<Workspace> as Workspace;

const allowed = { ok: true, remaining: 5, limit: 60, retryAfterSeconds: 0 } satisfies RateLimitResult;

function deliver(fields: Record<string, unknown>) {
  return POST(
    new Request("http://postbox.test/api/inbound", {
      method: "POST",
      headers: { "x-webhook-secret": SECRET },
      body: JSON.stringify({
        to: [bakery.inboundEmail],
        subject: "New form submission",
        text: "Name: Jane Doe\nEmail: jane@example.com\nMessage: Do you do gluten-free?",
        message_id: "<form-1@squarespace.info>",
        ...fields,
      }),
    }),
  );
}

const created = () => vi.mocked(data.createTicket).mock.calls[0]?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  process.env.INBOUND_WEBHOOK_SECRET = SECRET;
  delete process.env.RESEND_WEBHOOK_SIGNING_SECRET;
  vi.mocked(data.getWorkspaceByInboundEmail).mockImplementation(async (addr) =>
    addr === bakery.inboundEmail ? bakery : null,
  );
  vi.mocked(data.messageIdExists).mockResolvedValue(false);
  vi.mocked(data.createTicket).mockImplementation(
    async (t) => ({ id: 7, workspaceId: t.workspaceId }) satisfies Partial<Ticket> as Ticket,
  );
  vi.mocked(rateLimitDurable).mockResolvedValue(allowed);
});

describe("a form notification forwarded to the Postbox address", () => {
  it("is a conversation with the visitor in Reply-To (Resend's reply_to list)", async () => {
    const res = await deliver({
      from: "Squarespace <form-submission@squarespace.info>",
      reply_to: ["Jane Doe <jane@example.com>"],
    });
    expect(res.status).toBe(201);
    expect(created()).toMatchObject({ customerEmail: "jane@example.com", customerName: "Jane Doe" });
    expect(data.upsertContact).toHaveBeenCalledWith(42, "Jane Doe", "jane@example.com");
  });

  it("reads the raw Reply-To header when there is no reply_to field", async () => {
    await deliver({
      from: "no-reply@crm.wix.com",
      headers: [{ name: "Reply-To", value: "jane@example.com" }],
    });
    expect(created()?.customerEmail).toBe("jane@example.com");
  });

  it("still rate-limits on the From it received", async () => {
    await deliver({ from: "mailer@shopify.com", reply_to: ["jane@example.com"] });
    const keys = vi.mocked(rateLimitDurable).mock.calls.map((c) => c[0]);
    expect(keys).toContain("inbound:from:42:mailer@shopify.com");
    expect(keys.some((k) => k.includes("jane@example.com"))).toBe(false);
  });

  it("is still de-duplicated by Message-ID", async () => {
    vi.mocked(data.messageIdExists).mockResolvedValue(true);
    const res = await deliver({ from: "no-reply@crm.wix.com", reply_to: ["jane@example.com"] });
    expect(await res.json()).toMatchObject({ duplicate: true });
    expect(data.createTicket).not.toHaveBeenCalled();
  });
});

describe("mail that is not a builder's notification is filed as before", () => {
  it("a person's email keeps its From, Reply-To or not", async () => {
    await deliver({ from: "Ann <ann@example.com>", reply_to: ["ann.work@example.org"] });
    expect(created()).toMatchObject({ customerEmail: "ann@example.com", customerName: "Ann" });
  });

  it("a notification whose Reply-To is our own inbound address keeps its From", async () => {
    await deliver({ from: "no-reply@crm.wix.com", reply_to: ["bakery@inbound.test"] });
    expect(created()?.customerEmail).toBe("no-reply@crm.wix.com");
  });

  it("a reply into an existing thread never consults Reply-To", async () => {
    // No ticket matches the plus address here, so nothing is threaded and no
    // new conversation is opened either: the per-ticket path is untouched.
    const res = await deliver({
      to: ["ticket+TKT-7-badtoken@inbound.test"],
      from: "no-reply@crm.wix.com",
      reply_to: ["jane@example.com"],
    });
    expect(res.status).toBe(200);
    expect(data.createTicket).not.toHaveBeenCalled();
  });
});
