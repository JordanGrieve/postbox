import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Workspace } from "@/db/schema";

/*
  Sending a reply moves the conversation to Done (19 Nov 2026, Jordan's
  mockup: "Sends as {business} and moves this to Done. If they write back,
  it comes back to To reply"). Only when the email actually left: a reply
  that failed to send stays in To reply, so a message the customer never
  received is not filed away as handled.

  The real route, with its collaborators stood in for, so the test checks
  the status it hands to addMessage.
*/

const h = vi.hoisted(() => ({
  sendReplyEmail: vi.fn<typeof import("@/lib/email").sendReplyEmail>(),
  addMessage: vi.fn(async (m: unknown) => m),
  checkOutbound: vi.fn(),
  ticket: { id: 5, status: "open", subject: "Hello", customerEmail: "c@example.com", replyToken: "t" },
}));

vi.mock("@/lib/outbound-gate-store", () => ({ checkOutbound: h.checkOutbound }));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "u1" }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () => ({
    id: 3,
    name: "Open Door Bakery",
    senderEmail: "hello@bakery.example",
  } satisfies Partial<Workspace>),
  // A client replying, not an operator: lib/operator-actions records nothing.
  currentImpersonation: async () => null,
}));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: async () => ({ ok: true }) }));
vi.mock("@/lib/email", () => ({ sendReplyEmail: h.sendReplyEmail }));
vi.mock("@/lib/tickets", () => ({ buildReplyTo: () => "reply+5@postbox.help" }));
vi.mock("@/lib/config", () => ({ EMAIL_FROM_ADDRESS: "replies@postbox.help" }));
vi.mock("@/lib/data", () => ({
  getTicket: async () => h.ticket,
  getMessages: async () => ({ messages: [], hasMore: false }),
  addMessage: h.addMessage,
}));

type Verdict = Awaited<ReturnType<typeof import("@/lib/outbound-gate-store").checkOutbound>>;

async function post(): Promise<Response> {
  const { POST } = await import("../app/api/tickets/[id]/reply/route");
  const req = new Request("http://x/api/tickets/5/reply", {
    method: "POST",
    body: JSON.stringify({ message: "Thanks, see you Saturday." }),
  });
  return POST(req, { params: Promise.resolve({ id: "5" }) } as never);
}

async function reply(): Promise<{ status: string }> {
  const res = await post();
  expect(res.status).toBe(201);
  return h.addMessage.mock.calls.at(-1)![0] as { status: string };
}

beforeEach(() => {
  h.addMessage.mockClear();
  h.sendReplyEmail.mockClear();
  h.checkOutbound.mockReset();
  h.checkOutbound.mockResolvedValue({ ok: true, monthlyRemaining: null } satisfies Verdict);
  h.ticket.status = "open";
});

describe("replying", () => {
  it("moves the conversation to Done when the email leaves", async () => {
    h.sendReplyEmail.mockResolvedValue({ sent: true, id: "re_1" });
    expect((await reply()).status).toBe("closed");
  });

  it("keeps it in To reply when the email did not leave", async () => {
    h.sendReplyEmail.mockResolvedValue({ sent: false, error: "not configured" });
    expect((await reply()).status).toBe("in_progress");
  });

  it("a Done conversation stays Done even if the send fails", async () => {
    h.ticket.status = "closed";
    h.sendReplyEmail.mockResolvedValue({ sent: false, error: "not configured" });
    expect((await reply()).status).toBe("closed");
  });

  it("asks the outbound gate, as a reply, for this workspace", async () => {
    h.sendReplyEmail.mockResolvedValue({ sent: true, id: "re_1" });
    await reply();
    expect(h.checkOutbound).toHaveBeenCalledWith(3, "reply");
  });

  it("is from the business's own address, with ours behind it", async () => {
    h.sendReplyEmail.mockResolvedValue({ sent: true, id: "re_1" });
    await reply();
    expect(h.sendReplyEmail.mock.calls[0]![0]).toMatchObject({
      from: "Open Door Bakery <hello@bakery.example>",
      backupFrom: "Open Door Bakery <replies@postbox.help>",
    });
  });
});

/*
  28 Nov 2026. A reply is refused by an operator's pause, or by a trial's
  daily cap — never by billing (lib/outbound-gate.ts). When it is refused,
  nothing has happened: no email, no message saved, and the composer gets
  the reason so the text stays in the box.
*/
describe("when the workspace may not send", () => {
  const refusals = [
    {
      ok: false,
      refusal: { reason: "paused" },
      message: "Postbox has paused sending from this workspace. Email hello@postbox.help.",
      status: 403,
    },
    {
      ok: false,
      refusal: { reason: "daily_cap", cap: 25 },
      message: "A workspace on a free trial can send 25 emails a day.",
      status: 429,
    },
  ] satisfies Verdict[];

  for (const verdict of refusals) {
    it(`refuses with the gate's words (${verdict.refusal.reason}), sending and saving nothing`, async () => {
      h.checkOutbound.mockResolvedValue(verdict);
      const res = await post();
      const body = (await res.json()) as { error?: string };

      expect(res.status).toBe(verdict.status);
      expect(body.error).toBe(verdict.message);
      expect(h.sendReplyEmail).not.toHaveBeenCalled();
      expect(h.addMessage).not.toHaveBeenCalled();
    });
  }
});
