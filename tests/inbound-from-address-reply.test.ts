import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Ticket, Workspace } from "@/db/schema";
import type { RateLimitResult } from "@/lib/rate-limit";

/**
 * A reply sent to our From address (replies@) instead of the per-ticket
 * Reply-To.
 *
 * 22 Nov 2026 journey test: a customer's reply that went to replies@ — what a
 * mail client that ignores Reply-To does, and what a reply-tool that answers
 * "From" does — matched no ticket token and no workspace address, and the
 * route answered `ignored`. No ticket, no message, no trace: the customer's
 * reply was simply gone.
 *
 * Now its In-Reply-To / References are matched against the Message-IDs the
 * conversation already holds (the customer's own first email, and ours,
 * learned from their earlier replies). Those ids are only known to the people
 * in the conversation, which is what makes threading on them safe where
 * threading on a guessable ticket id would not be. No match, or more than one
 * conversation, and it is still not guessed into anybody's inbox.
 */

const SECRET = "inbound-from-reply-secret";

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
  getWorkspaceByInboundEmail: vi.fn(async () => null),
  getWorkspaceById: vi.fn(),
  getTicket: vi.fn(),
  createTicket: vi.fn(),
  addMessage: vi.fn(),
  upsertContact: vi.fn(),
  backfillOutboundMessageId: vi.fn(),
  messageIdExists: vi.fn(async () => false),
  findTicketByReferencedMessageIds: vi.fn(),
}));

const { POST } = await import("@/app/api/inbound/route");
const { rateLimitDurable } = await import("@/lib/rate-limit-store");
const { notifyWorkspace } = await import("@/lib/notify");
const { maybeSendAutoReply } = await import("@/lib/auto-reply-send");
const data = await import("@/lib/data");

const bakery = {
  id: 42,
  name: "Bakery",
  inboundEmail: "bakery@inbound.test",
  senderEmail: null,
} satisfies Partial<Workspace> as Workspace;
const ticket86 = { id: 86, workspaceId: 42 } satisfies Partial<Ticket> as Ticket;
const allowed = { ok: true, remaining: 5, limit: 60, retryAfterSeconds: 0 } satisfies RateLimitResult;

function replyToFromAddress(headers: Record<string, string>) {
  return POST(
    new Request("http://postbox.test/api/inbound", {
      method: "POST",
      headers: { "x-webhook-secret": SECRET },
      body: JSON.stringify({
        from: "Casey <casey@example.com>",
        to: ["replies@postbox.test"],
        subject: "Re: Table for six on Saturday?",
        text: "Could we make it 7:30?",
        message_id: "<casey-2@example.com>",
        headers,
      }),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations; the enquiry tests below make every
  // address the bakery's, which must not leak into the replies@ ones.
  vi.mocked(data.getWorkspaceByInboundEmail).mockReset();
  process.env.INBOUND_WEBHOOK_SECRET = SECRET;
  delete process.env.RESEND_WEBHOOK_SIGNING_SECRET;
  vi.mocked(rateLimitDurable).mockResolvedValue(allowed);
  vi.mocked(data.getWorkspaceById).mockResolvedValue(bakery);
});

describe("the sender's name on an emailed enquiry", () => {
  /*
    22 Nov 2026 desktop journey test: Resend's `from` on a received email is
    the bare address; the display name is only in the raw From header
    ("Jordan Grieve" <…>). The route read only `from`, so every emailed
    enquiry was filed under its address — the conversation heading, the card
    and the contact all said "jordangrieve.dev@gmail.com".
  */
  function enquiry(headers: Record<string, string>, from = "ann@example.com") {
    return POST(
      new Request("http://postbox.test/api/inbound", {
        method: "POST",
        headers: { "x-webhook-secret": SECRET },
        body: JSON.stringify({
          from,
          to: ["bakery@inbound.test"],
          subject: "Private hire",
          text: "Could we hire the back room?",
          message_id: "<ann-1@example.com>",
          headers,
        }),
      }),
    );
  }

  beforeEach(() => {
    // Every enquiry below is addressed to the bakery alone.
    vi.mocked(data.getWorkspaceByInboundEmail).mockResolvedValue(bakery);
    vi.mocked(data.createTicket).mockImplementation(
      async (t) => ({ id: 101, workspaceId: t.workspaceId }) satisfies Partial<Ticket> as Ticket,
    );
  });

  it("takes the name from the From header when `from` is a bare address", async () => {
    const res = await enquiry({ From: '"Ann Smith" <ann@example.com>' });
    expect(res.status).toBe(201);
    expect(vi.mocked(data.createTicket).mock.calls[0][0]).toMatchObject({
      customerName: "Ann Smith",
      customerEmail: "ann@example.com",
    });
    expect(vi.mocked(data.upsertContact).mock.calls[0]).toEqual([42, "Ann Smith", "ann@example.com"]);
  });

  it("never takes a name from a header that names a different address", async () => {
    await enquiry({ From: '"Somebody Else" <other@example.com>' });
    expect(vi.mocked(data.createTicket).mock.calls[0][0]).toMatchObject({
      customerName: "ann@example.com",
      customerEmail: "ann@example.com",
    });
  });

  it("stores the enquiry with the sender's mail client's line wrapping undone", async () => {
    // 22 Nov 2026 desktop journey test: "Could we bring our" / "own cake…".
    await POST(
      new Request("http://postbox.test/api/inbound", {
        method: "POST",
        headers: { "x-webhook-secret": SECRET },
        body: JSON.stringify({
          from: "ann@example.com",
          to: ["bakery@inbound.test"],
          subject: "Birthday cake",
          text: "Hi, we're coming in on Saturday for my mum's birthday. Could we bring our\nown cake, or do you do one? Thanks, Ann",
          message_id: "<ann-2@example.com>",
          headers: {},
        }),
      }),
    );
    expect(vi.mocked(data.createTicket).mock.calls[0][0]).toMatchObject({
      body: "Hi, we're coming in on Saturday for my mum's birthday. Could we bring our own cake, or do you do one? Thanks, Ann",
    });
  });

  it("keeps a name `from` already carries", async () => {
    await enquiry({ From: '"Header Name" <ann@example.com>' }, "Ann From-Field <ann@example.com>");
    expect(vi.mocked(data.createTicket).mock.calls[0][0]).toMatchObject({ customerName: "Ann From-Field" });
  });
});

describe("a reply sent to replies@", () => {
  it("threads into the conversation its headers reference", async () => {
    vi.mocked(data.findTicketByReferencedMessageIds).mockResolvedValue(ticket86);
    const res = await replyToFromAddress({
      "In-Reply-To": "<0102-ours@eu-west-1.amazonses.com>",
      References: "<casey-1@example.com> <0102-ours@eu-west-1.amazonses.com>",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ threadedInto: 86 });
    expect(vi.mocked(data.findTicketByReferencedMessageIds).mock.calls[0][0]).toEqual([
      "<0102-ours@eu-west-1.amazonses.com>",
      "<casey-1@example.com>",
    ]);
    expect(vi.mocked(data.addMessage).mock.calls[0][0]).toMatchObject({
      ticketId: 86,
      direction: "inbound",
      status: "open",
    });
  });

  it("does not guess when nothing matches, and says so rather than 'ok'", async () => {
    vi.mocked(data.findTicketByReferencedMessageIds).mockResolvedValue(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await replyToFromAddress({ "In-Reply-To": "<unknown@example.com>" });
    expect(await res.json()).toMatchObject({ ignored: true, reason: "unrouted-reply" });
    expect(data.addMessage).not.toHaveBeenCalled();
    expect(data.createTicket).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not look anything up for mail with no reply headers at all", async () => {
    const res = await replyToFromAddress({});
    expect(data.findTicketByReferencedMessageIds).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ ignored: true });
  });
});

/*
  1 Jan 2027: a workspace can send from its own address, and may well forward
  that address here. So an answer to the From, and our own mail to the owner,
  now arrive at the workspace's address and not at replies@.
*/
describe("mail forwarded from an address the workspace sends from", () => {
  const OWN = "hello@bakery.example";
  const sender = { ...bakery, senderEmail: OWN };
  const conversation = {
    id: 86,
    workspaceId: 42,
    customerEmail: "Casey@example.com",
    deletedAt: null,
  } satisfies Partial<Ticket> as Ticket;

  const arrives = (over: Record<string, unknown> = {}) =>
    POST(
      new Request("http://postbox.test/api/inbound", {
        method: "POST",
        headers: { "x-webhook-secret": SECRET },
        body: JSON.stringify({
          from: "Casey <casey@example.com>",
          to: ["bakery@inbound.test"],
          subject: "Re: Table for six on Saturday?",
          text: "Could we make it 7:30?",
          message_id: "<casey-3@example.com>",
          headers: { "In-Reply-To": "<0102-ours@eu-west-1.amazonses.com>" },
          ...over,
        }),
      }),
    );
  const filedAsNew = async (res: Response) => {
    expect(res.status).toBe(201);
    expect(data.createTicket).toHaveBeenCalledOnce();
    expect(data.addMessage).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    vi.mocked(data.getWorkspaceByInboundEmail).mockResolvedValue(sender);
    vi.mocked(data.findTicketByReferencedMessageIds).mockResolvedValue(conversation);
    vi.mocked(data.createTicket).mockImplementation(
      async (t) => ({ id: 101, workspaceId: t.workspaceId }) satisfies Partial<Ticket> as Ticket,
    );
  });

  it("joins the conversation it answers, and is not acknowledged as a first message", async () => {
    const res = await arrives();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, threadedInto: 86 });
    // Looked for among their own conversations and nobody else's.
    expect(data.findTicketByReferencedMessageIds).toHaveBeenCalledExactlyOnceWith(
      ["<0102-ours@eu-west-1.amazonses.com>"],
      42,
    );
    expect(vi.mocked(data.addMessage).mock.calls).toEqual([
      [
        {
          workspaceId: 42,
          ticketId: 86,
          direction: "inbound",
          body: "Could we make it 7:30?",
          files: [],
          status: "open",
          messageId: "<casey-3@example.com>",
        },
      ],
    ]);
    expect(notifyWorkspace).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspace: sender, ticket: conversation, kind: "reply" }),
    );
    expect(data.createTicket).not.toHaveBeenCalled();
    expect(maybeSendAutoReply).not.toHaveBeenCalled();
  });

  it.each([
    ["from somebody else, who could have been sent a copy", { customerEmail: "ann@example.com" }],
    ["to one in the trash, where nobody would see it", { deletedAt: new Date() }],
  ])("is a new one when it is %s", async (_name, over) => {
    vi.mocked(data.findTicketByReferencedMessageIds).mockResolvedValue({ ...conversation, ...over });
    await filedAsNew(await arrives());
  });

  it("is a new one when it answers nothing we know of", async () => {
    vi.mocked(data.findTicketByReferencedMessageIds).mockResolvedValue(null);
    await filedAsNew(await arrives());
  });

  it("joins it just the same when the workspace is on Postbox's address", async () => {
    vi.mocked(data.getWorkspaceByInboundEmail).mockResolvedValue(bakery);
    expect(await (await arrives()).json()).toEqual({ ok: true, threadedInto: 86 });
    expect(data.createTicket).not.toHaveBeenCalled();
  });

  it("is left out when it is something of ours come back", async () => {
    const res = await arrives({ from: `Bakery <${OWN}>`, headers: { "X-Postbox-From": OWN } });
    expect(await res.json()).toEqual({ ok: true, ignored: true, reason: "self" });
    expect(data.createTicket).not.toHaveBeenCalled();
    expect(data.addMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["the owner wrote it", { from: `Bakery <${OWN}>`, headers: {} }],
    [
      "the owner wrote it, for answers to come here",
      { from: `Bakery <${OWN}>`, headers: {}, reply_to: ["bakery@inbound.test"] },
    ],
    [
      "another shop on Postbox sent it",
      { from: "Florist <hello@florist.example>", headers: { "X-Postbox-From": "hello@florist.example" } },
    ],
    [
      "another shop sent it, through a mailing list that puts this one's address on it",
      { from: `Florist via Bakery <${OWN}>`, headers: { "X-Postbox-From": "hello@florist.example" } },
    ],
  ])("is an enquiry like any other when %s", async (_name, mail) => {
    vi.mocked(data.findTicketByReferencedMessageIds).mockResolvedValue(null);
    await filedAsNew(await arrives(mail));
  });
});
