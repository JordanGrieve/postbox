import { randomUUID } from "node:crypto";
import { access, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments, ticketMessages, tickets, type Ticket } from "@/db/schema";
import {
  copyEmailFiles,
  copyFile,
  deleteWorkspaceFiles,
  fileInWorkspace,
  filesInConversation,
  keepReplyFiles,
  tidyFiles,
} from "@/lib/attachment-store";
import { INCOMING_BYTES_MAX, incomingFiles } from "@/lib/attachments";
import { addMessage, createTicket, exportWorkspaceData } from "@/lib/data";
import { listFiles, openFile, saveFile, workspaceFiles } from "@/lib/file-store";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * Files on a conversation, against real rows and real files.
 *
 * Resend is stood in for below. The files go where a laptop keeps them
 * (lib/file-store.ts), because nothing here has a Blob store.
 */

const PNG = Buffer.from("\x89PNG\r\n\x1a\n and the rest of it", "latin1");

let ws: ThrowawayWorkspace;
let other: ThrowawayWorkspace;
let ticket: Ticket;
let emailId: string;

/** What Resend has: files by the email they came on, or a status it answers. */
const resend = new Map<string, Record<string, Uint8Array | number> | number>();
/** Every file downloaded, and something to do as one is. */
const downloaded: string[] = [];
let asOneDownloads: (() => Promise<void>) | null = null;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  // A made-up key, and nothing below lets a request leave this computer.
  vi.stubEnv("RESEND_API_KEY", "re_dbtest");
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "api.resend.com") {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer re_dbtest");
      // Somebody else's waiting file, on a shared database: not now.
      const email = resend.get(url.pathname.split("/")[3]!) ?? 500;
      if (typeof email === "number") return new Response(null, { status: email });
      const data = Object.keys(email).map((id) => ({
        id,
        download_url: `https://files.dbtest/${url.pathname.split("/")[3]}/${id}`,
      }));
      return Response.json({ object: "list", has_more: false, data });
    }
    if (url.hostname === "files.dbtest") {
      const [, email, id] = url.pathname.split("/");
      downloaded.push(id!);
      await asOneDownloads?.();
      const file = (resend.get(email!) as Record<string, Uint8Array | number>)[id!]!;
      return typeof file === "number"
        ? new Response(null, { status: file })
        : new Response(new Uint8Array(file));
    }
    return realFetch(input, init);
  });
  ws = await throwawayWorkspace("files");
  other = await throwawayWorkspace("files-other");
});

afterAll(async () => {
  for (const w of [ws, other]) if (w) await deleteWorkspaceFiles(w.id);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await ws?.remove();
  await other?.remove();
});

beforeEach(async () => {
  resend.clear();
  downloaded.length = 0;
  asOneDownloads = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(tickets).where(eq(tickets.workspaceId, ws.id));
  emailId = randomUUID();
  ticket = await createTicket({
    workspaceId: ws.id,
    source: "email",
    customerName: "Ann",
    customerEmail: testEmail("files"),
    subject: "A broken cup",
    body: "Here is a photo",
    files: incomingFiles({
      email_id: emailId,
      attachments: [
        { id: "photo", filename: "cup.png", content_type: "text/html" },
        { id: "note", filename: "note.txt", content_type: "text/plain" },
      ],
    }),
  });
});

const rows = () =>
  db
    .select({ file: attachments })
    .from(attachments)
    .innerJoin(ticketMessages, eq(attachments.messageId, ticketMessages.id))
    .where(eq(ticketMessages.ticketId, ticket.id))
    .orderBy(attachments.id)
    .then((found) => found.map((r) => r.file));

const onDisk = (key: string) => join(tmpdir(), "postbox-files", ...key.split("/"));
const exists = (key: string) => access(onDisk(key)).then(() => true, () => false);
async function countFiles() {
  let n = 0;
  for await (const page of listFiles(workspaceFiles(ws.id))) n += page.length;
  return n;
}

describe("a customer's files", () => {
  it("are saved with the message, then copied from Resend", async () => {
    expect((await rows()).map((f) => [f.filename, f.state, f.storageKey])).toEqual([
      ["cup.png", "pending", null],
      ["note.txt", "pending", null],
    ]);

    resend.set(emailId, { photo: PNG, note: Buffer.from("hello") });
    await copyEmailFiles(emailId);

    const [photo, note] = await rows();
    // What it is comes from the file. Its sender said it was a web page.
    expect(photo).toMatchObject({ state: "stored", mimeType: "image/png", byteSize: PNG.length });
    expect(note).toMatchObject({ state: "stored", mimeType: "application/octet-stream", byteSize: 5 });
    expect(photo!.storageKey).toContain(`/ws/${ws.id}/`);
    expect(await openFile(photo!.storageKey!)).toEqual(new Uint8Array(PNG));
  });

  it("keep waiting while Resend is unwell, and are given up once it has lost the email", async () => {
    resend.set(emailId, 503);
    await copyEmailFiles(emailId);
    resend.set(emailId, { photo: 500, note: 500 });
    await copyEmailFiles(emailId);
    expect((await rows()).map((f) => f.state)).toEqual(["pending", "pending"]);

    resend.set(emailId, 404);
    await copyEmailFiles(emailId);
    expect((await rows()).map((f) => f.state)).toEqual(["lost", "lost"]);
  });

  it("are copied one by one, so one bad file does not cost the others", async () => {
    resend.set(emailId, { photo: 500, note: Buffer.from("hello") });
    await copyEmailFiles(emailId);
    expect((await rows()).map((f) => f.state)).toEqual(["pending", "stored"]);
  });

  it("are not kept past the limit, whatever size they said they were", async () => {
    resend.set(emailId, { photo: new Uint8Array(INCOMING_BYTES_MAX + 1), note: Buffer.from("hello") });
    await copyEmailFiles(emailId);
    expect((await rows()).map((f) => [f.state, f.storageKey === null])).toEqual([
      ["too_large", true],
      ["stored", false],
    ]);
  });

  it("are copied when somebody opens one first, and only once between the two", async () => {
    resend.set(emailId, { photo: PNG, note: Buffer.from("hello") });
    const [photo] = await rows();
    const waiting = (await fileInWorkspace(ws.id, photo!.id))!;
    const before = await countFiles();
    const [first, second] = await Promise.all([copyFile(ws.id, waiting), copyFile(ws.id, waiting)]);
    expect(first).toMatchObject({ state: "stored" });
    expect(second!.storageKey).toBe(first!.storageKey);
    expect(await exists(first!.storageKey!)).toBe(true);
    expect(await countFiles(), "the other copy was left behind").toBe(before + 1);
  });

  it("never cost the message its words, whatever they are called", async () => {
    const named = (filename: string) => ({ id: randomUUID(), filename, content_type: "application/pdf" });
    const files = incomingFiles({
      email_id: emailId,
      attachments: [
        // Cut at 120 halves, this is refused by the database with everything else.
        named(`${"a".repeat(115)}${"\u{1f382}".repeat(4)}.pdf`),
        named("half a cake \ud83c.pdf"),
        named("nothing \u0000 here.pdf"),
      ],
    });
    const saved = await addMessage({
      workspaceId: ws.id,
      ticketId: ticket.id,
      direction: "inbound",
      body: "My order",
      files,
    });
    expect((await filesInConversation(ws.id, ticket.id)).get(saved.id)).toHaveLength(3);
  });

  it("stop when the workspace is full, and wait, without being fetched to be thrown away", async () => {
    const [photo] = await rows();
    // Three files of two gigabytes, as far as the database knows.
    await db.execute(sql`
      INSERT INTO attachments (message_id, filename, mime_type, byte_size, state)
      SELECT ${photo!.messageId}, 'big', 'application/pdf', 2000000000, 'stored' FROM generate_series(1, 3)
    `);
    resend.set(emailId, { photo: PNG, note: Buffer.from("hello") });
    await copyEmailFiles(emailId);
    expect((await rows()).filter((f) => f.state === "pending")).toHaveLength(2);
    expect(downloaded).toEqual([]);
  });
});

describe("whose a file is", () => {
  it("is asked every time it is looked for", async () => {
    const [photo] = await rows();
    expect(await fileInWorkspace(ws.id, photo!.id)).toMatchObject({ id: photo!.id, ticketId: ticket.id });
    expect(await fileInWorkspace(other.id, photo!.id)).toBeNull();

    const mine = await filesInConversation(ws.id, ticket.id);
    expect(mine.get(photo!.messageId)?.map((f) => f.name)).toEqual(["cup.png", "note.txt"]);
    expect((await filesInConversation(other.id, ticket.id)).size).toBe(0);
  });

  it("is asked before one is copied", async () => {
    resend.set(emailId, { photo: PNG, note: PNG });
    const [photo] = await rows();
    const waiting = (await fileInWorkspace(ws.id, photo!.id))!;
    expect(await copyFile(other.id, waiting)).toBeNull();
    expect((await rows())[0]!.state).toBe("pending");
  });

  it("is asked before a message is saved, and nothing is saved by halves", async () => {
    const before = (await rows()).length;
    const [file] = incomingFiles({ email_id: emailId, attachments: [{ id: "x", filename: "x.png" }] });
    await expect(
      addMessage({ workspaceId: other.id, ticketId: ticket.id, direction: "inbound", body: "Hi", files: [file!] }),
    ).rejects.toThrow();
    expect(await rows()).toHaveLength(before);
    const messages = await db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, ticket.id));
    expect(messages).toHaveLength(1);
  });

  it("decides what is in a workspace's copy of its data", async () => {
    const mine = await exportWorkspaceData(ws.id);
    expect(mine!.files.map((f) => f.filename)).toEqual(["cup.png", "note.txt"]);
    expect((await exportWorkspaceData(other.id))!.files).toEqual([]);
  });
});

describe("files on a reply", () => {
  it("are kept, then saved with the message they went on", async () => {
    const kept = await keepReplyFiles(ws.id, [{ name: "../receipt.png", bytes: PNG }]);
    const saved = await addMessage({
      workspaceId: ws.id,
      ticketId: ticket.id,
      direction: "outbound",
      body: "Here you are",
      status: "closed",
      files: kept!,
    });
    expect(saved).toMatchObject({ ticketId: ticket.id, body: "Here you are", automated: false });
    expect(Math.abs(Date.now() - saved.sentAt.getTime()), "when it was sent").toBeLessThan(10 * 60_000);
    const files = (await filesInConversation(ws.id, ticket.id)).get(saved.id)!;
    expect(files).toMatchObject([{ name: "receipt.png", picture: true, status: "ready", byteSize: PNG.length }]);
    const found = await fileInWorkspace(ws.id, files[0]!.id);
    expect(await openFile(found!.storageKey!)).toEqual(new Uint8Array(PNG));
  });
});

describe("what is left behind", () => {
  const yesterday = new Date(Date.now() - 25 * 60 * 60_000);

  it("is deleted a day later, and a file in use never is", async () => {
    const [kept] = (await keepReplyFiles(ws.id, [{ name: "in-use.png", bytes: PNG }]))!;
    await addMessage({ workspaceId: ws.id, ticketId: ticket.id, direction: "outbound", body: "x", files: [kept!] });
    const unclaimed = await saveFile(ws.id, PNG, "image/png");
    const justSaved = await saveFile(ws.id, PNG, "image/png");
    await utimes(onDisk(kept!.storageKey!), yesterday, yesterday);
    await utimes(onDisk(unclaimed), yesterday, yesterday);

    const tidied = await tidyFiles();
    expect(tidied!.deleted).toBeGreaterThanOrEqual(1);
    expect([await exists(kept!.storageKey!), await exists(unclaimed), await exists(justSaved)]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("is deleted before anything is copied, which can use up the time", async () => {
    resend.set(emailId, { photo: PNG, note: PNG });
    const unclaimed = await saveFile(ws.id, PNG, "image/png");
    await utimes(onDisk(unclaimed), yesterday, yesterday);
    const there: boolean[] = [];
    asOneDownloads = async () => void there.push(await exists(unclaimed));
    await tidyFiles();
    expect(there).toEqual([false, false]);
  });

  it("is copied a workspace at a time, so nobody's hundreds keep another's one waiting", async () => {
    const theirs = randomUUID();
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`mine-${i}`, PNG]));
    resend.set(emailId, { photo: PNG, note: PNG, ...many });
    resend.set(theirs, { "their-one": PNG });
    await addMessage({
      workspaceId: ws.id,
      ticketId: ticket.id,
      direction: "inbound",
      body: "x",
      files: incomingFiles({ email_id: emailId, attachments: Object.keys(many).map((id) => ({ id, filename: id })) }),
    });
    await createTicket({
      workspaceId: other.id,
      source: "email",
      customerName: "Bob",
      customerEmail: testEmail("files-other"),
      subject: "One photo",
      body: "Here",
      files: incomingFiles({ email_id: theirs, attachments: [{ id: "their-one", filename: "one.png" }] }),
    });
    await tidyFiles();
    expect(downloaded.length).toBeGreaterThan(2);
    expect(downloaded.slice(0, 2)).toContain("their-one");
  });

  it("is not started on when the time is up, and waits for tomorrow", async () => {
    resend.set(emailId, { photo: PNG, note: PNG });
    const now = Date.now();
    asOneDownloads = async () => void vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
    await tidyFiles();
    vi.mocked(Date.now).mockRestore();
    expect(downloaded).toHaveLength(1);
    expect((await rows()).map((f) => f.state).sort()).toEqual(["pending", "stored"]);
  });

  it("is copied late, and given up after Resend's 30 days", async () => {
    resend.set(emailId, { photo: PNG, note: PNG });
    const [photo, note] = await rows();
    await db
      .update(attachments)
      .set({ createdAt: sql`now() - interval '31 days'` })
      .where(eq(attachments.id, note!.id));
    const tidied = await tidyFiles();
    expect(tidied!.copiedLate).toBeGreaterThanOrEqual(1);
    expect(tidied!.lost).toBeGreaterThanOrEqual(1);
    const now = new Map((await rows()).map((f) => [f.id, f.state]));
    expect([now.get(photo!.id), now.get(note!.id)]).toEqual(["stored", "lost"]);
  });

  it("goes with its workspace, and with nobody else's", async () => {
    const mine = await saveFile(ws.id, PNG, "image/png");
    const theirs = await saveFile(other.id, PNG, "image/png");
    await deleteWorkspaceFiles(ws.id);
    expect([await exists(mine), await exists(theirs)]).toEqual([false, true]);
  });
});
