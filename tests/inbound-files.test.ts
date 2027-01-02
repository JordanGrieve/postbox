import { beforeEach, expect, it, vi } from "vitest";
import type { Ticket, Workspace } from "@/db/schema";

/**
 * An email with files on it, arriving as Resend sends it: the webhook names
 * them, and they are fetched once Resend has been answered.
 */

const SECRET = "inbound-files-secret";

const h = vi.hoisted(() => ({
  /** What was asked to run after the answer. */
  later: [] as (() => unknown)[],
  copy: vi.fn<typeof import("@/lib/attachment-store").copyEmailFiles>(),
}));

vi.mock("next/server", () => ({ after: (run: () => unknown) => void h.later.push(run) }));
vi.mock("@/lib/attachment-store", () => ({ copyEmailFiles: h.copy }));
vi.mock("@/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) },
}));
vi.mock("@/lib/config", () => ({
  EMAIL_FROM_ADDRESS: "replies@postbox.test",
  INBOUND_DOMAIN: "inbound.test",
  PUBLIC_CONTACT_LOCAL_PART: "hello",
  POSTBOX_CONTACT_KEY: null,
}));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: async () => ({ ok: true }) }));
vi.mock("@/lib/notify", () => ({ notifyWorkspace: vi.fn() }));
vi.mock("@/lib/auto-reply-send", () => ({ maybeSendAutoReply: vi.fn() }));
vi.mock("@/lib/data", () => ({
  getWorkspaceByInboundEmail: async () =>
    ({ id: 42, name: "Bakery", inboundEmail: "bakery@inbound.test", senderEmail: null }) satisfies Partial<Workspace>,
  getWorkspaceById: vi.fn(),
  getTicket: vi.fn(),
  createTicket: vi.fn(async () => ({ id: 101, workspaceId: 42 }) satisfies Partial<Ticket> as Ticket),
  addMessage: vi.fn(),
  upsertContact: vi.fn(),
  backfillOutboundMessageId: vi.fn(),
  messageIdExists: async () => false,
  findTicketByReferencedMessageIds: async () => null,
}));

const { POST } = await import("@/app/api/inbound/route");
const { notifyWorkspace } = await import("@/lib/notify");
const data = await import("@/lib/data");

const cup = { id: "file_1", filename: "cup.png", content_type: "image/png", content_disposition: "attachment" };
const received = {
  email_id: "em_1",
  from: "Ann <ann@example.com>",
  to: ["bakery@inbound.test"],
  subject: "A broken cup",
  message_id: "<ann-1@example.com>",
};

const arrives = (over: Record<string, unknown>) =>
  POST(
    new Request("https://postbox.test/api/inbound", {
      method: "POST",
      headers: { "x-webhook-secret": SECRET },
      body: JSON.stringify({ type: "email.received", data: { ...received, ...over } }),
    }),
  );
const saved = () => vi.mocked(data.createTicket).mock.calls[0]![0];

beforeEach(() => {
  vi.stubEnv("INBOUND_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("RESEND_API_KEY", "re_test");
  h.later.length = 0;
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

it("names the files with the message, and fetches them only after answering", async () => {
  expect((await arrives({ text: "See photo", attachments: [cup] })).status).toBe(201);
  expect(saved()).toMatchObject({
    body: "See photo",
    files: [{ filename: "cup.png", state: "pending", providerEmailId: "em_1", providerFileId: "file_1" }],
  });
  expect(h.copy).not.toHaveBeenCalled();
  expect(h.later).toHaveLength(1);
  await h.later[0]!();
  expect(h.copy).toHaveBeenCalledExactlyOnceWith("em_1");
});

it("does nothing afterwards for an email with no files", async () => {
  await arrives({ text: "Hello" });
  expect(saved().files).toEqual([]);
  expect(h.later).toEqual([]);
});

it("says there are files when there is nothing else, to the team as well", async () => {
  // Resend has the email, and there really are no words in it.
  const ask = vi
    .fn<(url: string) => Promise<Response>>()
    .mockResolvedValue(
      Response.json({ text: null, html: null, headers: {}, attachments: [{ ...cup, size: 90_000 }] }),
    );
  vi.stubGlobal("fetch", ask);
  await arrives({ attachments: [cup] });
  expect(saved()).toMatchObject({ body: "(no message, 1 file attached)", files: [{ byteSize: 90_000 }] });
  expect(vi.mocked(notifyWorkspace).mock.calls[0]![0].body).toBe("(no message, 1 file attached)");
  // Photos inside the email would otherwise come written out in full.
  expect(ask.mock.calls[0]![0]).toContain("html_format=cid");
  vi.unstubAllGlobals();
});

it("never says an email had no words when they could not be read", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  await arrives({ attachments: [cup] });
  expect(saved()).toMatchObject({ body: "(empty message)", files: [{ filename: "cup.png" }] });
  vi.unstubAllGlobals();
});
