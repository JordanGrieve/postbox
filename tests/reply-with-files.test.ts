import { beforeEach, expect, it, vi } from "vitest";
import type { Ticket, Workspace } from "@/db/schema";
import { REPLY_BYTES_MAX, type NewFile } from "@/lib/attachments";

/**
 * POST /api/tickets/:id/reply with files on it: what is refused, and that the
 * files are safe before the customer is sent anything.
 */

type Data = typeof import("@/lib/data");

const h = vi.hoisted(() => ({
  order: [] as string[],
  keep: vi.fn<typeof import("@/lib/attachment-store").keepReplyFiles>(),
  send: vi.fn<typeof import("@/lib/email").sendReplyEmail>(),
  save: vi.fn<Data["addMessage"]>(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "u1" }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () =>
    ({ id: 3, name: "Open Door Bakery", senderEmail: null }) satisfies Partial<Workspace>,
  currentImpersonation: async () => null,
}));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: async () => ({ ok: true }) }));
vi.mock("@/lib/outbound-gate-store", () => ({ checkOutbound: async () => ({ ok: true }) }));
vi.mock("@/lib/tickets", () => ({ buildReplyTo: () => "ticket+5@postbox.test" }));
vi.mock("@/lib/config", () => ({ EMAIL_FROM_ADDRESS: "replies@postbox.test" }));
vi.mock("@/lib/email", () => ({ sendReplyEmail: h.send }));
vi.mock("@/lib/attachment-store", () => ({ keepReplyFiles: h.keep }));
vi.mock("@/lib/data", () => ({
  getTicket: async () =>
    ({ id: 5, status: "open", subject: "Hello", customerEmail: "c@example.com", replyToken: "t" }) satisfies Partial<Ticket>,
  getMessages: async () => ({ messages: [], hasMore: false }),
  addMessage: h.save,
}));

const { POST } = await import("@/app/api/tickets/[id]/reply/route");

const pdf = new File(["%PDF-1.7"], "Invoice.pdf", { type: "application/pdf" });

function reply(message: string, files: File[]) {
  const body = new FormData();
  body.set("message", message);
  for (const f of files) body.append("files", f);
  return POST(new Request("https://postbox.test/api/tickets/5/reply", { method: "POST", body }), {
    params: Promise.resolve({ id: "5" }),
  });
}
const why = async (res: Response) => ((await res.json()) as { error: string }).error;

const keptAs = (name: string, n: number): NewFile => ({
  filename: name,
  mimeType: "application/pdf",
  byteSize: 8,
  state: "stored",
  storageKey: `test/ws/3/${n}`,
  providerEmailId: null,
  providerFileId: null,
});

beforeEach(() => {
  h.order.length = 0;
  h.keep.mockReset().mockImplementation(async (_ws, files) => {
    h.order.push("keep");
    return files.map((f, i) => keptAs(f.name, i));
  });
  h.send.mockReset().mockImplementation(async () => {
    h.order.push("send");
    return { sent: true, id: "re_1" };
  });
  h.save.mockReset().mockImplementation(async (m) => {
    h.order.push("save");
    return {
      id: 1,
      ticketId: m.ticketId,
      direction: m.direction,
      body: m.body,
      automated: false,
      messageId: null,
      providerMessageId: null,
      deliveryStatus: null,
      sentAt: new Date(),
    };
  });
});

it("keeps the files, then sends them, then saves the message with them", async () => {
  const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], "cup.jpg");
  expect((await reply("Here you are", [pdf, photo])).status).toBe(201);
  expect(h.order).toEqual(["keep", "send", "save"]);

  expect(h.keep).toHaveBeenCalledExactlyOnceWith(3, [
    { name: "Invoice.pdf", bytes: new TextEncoder().encode("%PDF-1.7") },
    { name: "cup.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff]) },
  ]);
  // Each name still beside its own file.
  expect(h.send.mock.calls[0]![0].files).toEqual([
    { filename: "Invoice.pdf", bytes: new TextEncoder().encode("%PDF-1.7") },
    { filename: "cup.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff]) },
  ]);
  expect(h.save.mock.calls[0]![0]).toMatchObject({
    workspaceId: 3,
    ticketId: 5,
    files: [{ storageKey: "test/ws/3/0" }, { storageKey: "test/ws/3/1" }],
  });
});

it("sends the words as they were typed, and not with a form's line endings", async () => {
  await reply("Hi Ann,\n\nHere you are.", [pdf]);
  expect(h.send.mock.calls[0]![0].text).toBe("Hi Ann,\n\nHere you are.");
  expect(h.save.mock.calls[0]![0].body).toBe("Hi Ann,\n\nHere you are.");
});

it("sends nothing when the files could not be kept", async () => {
  h.keep.mockResolvedValue(null);
  const res = await reply("Here you are", [pdf]);
  expect(res.status).toBe(503);
  expect(await why(res)).toContain("nothing was sent");
  expect(h.send).not.toHaveBeenCalled();
  expect(h.save).not.toHaveBeenCalled();
});

it("refuses what a reply cannot carry, whatever the page let through", async () => {
  const big = new File([new Uint8Array(REPLY_BYTES_MAX + 1)], "big.pdf");
  for (const [files, words] of [
    [[new File(["MZ"], "setup.exe")], "setup.exe can’t be attached"],
    [[big], "4 MB"],
    [Array.from({ length: 11 }, () => pdf), "10 files"],
  ] satisfies [File[], string][]) {
    const res = await reply("Here you are", files);
    expect(res.status).toBe(400);
    expect(await why(res)).toContain(words);
  }
  expect(await why(await reply("  ", [pdf]))).toBe("Message is required.");
  expect(h.keep).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
});

it("takes a file box with words in it as no file", async () => {
  const body = new FormData();
  body.set("message", "Hello");
  body.set("files", "not a file");
  const res = await POST(new Request("https://postbox.test/", { method: "POST", body }), {
    params: Promise.resolve({ id: "5" }),
  });
  expect(res.status).toBe(201);
  expect(h.keep).toHaveBeenCalledExactlyOnceWith(3, []);
});
