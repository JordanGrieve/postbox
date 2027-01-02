import "server-only";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments, ticketMessages, tickets, workspaces, type Attachment } from "@/db/schema";
import {
  INCOMING_BYTES_MAX,
  UNKNOWN_TYPE,
  WORKSPACE_BYTES_MAX,
  cleanFilename,
  sniffType,
  toFileDTO,
  type FileDTO,
  type NewFile,
} from "./attachments";
import { allFiles, canKeepFiles, deleteFiles, listFiles, saveFile, workspaceFiles } from "./file-store";

/**
 * Files on a conversation: the database, and the store they are kept in.
 * The rules are in lib/attachments.ts.
 *
 * ── A FILE IS FOUND THROUGH ITS CONVERSATION ──
 * The table has no workspace of its own, so every read here joins up to the
 * ticket and asks whose it is.
 *
 * ── A CUSTOMER'S FILE COMES IN TWO STEPS ──
 * The email names its files and they are saved as "pending" with the message.
 * Copying them from Resend can take a while and can fail, so it happens after
 * the webhook has answered. What is missed is copied when somebody opens it,
 * or by the daily tidy. Resend keeps an email for 30 days, so there is time.
 *
 * ── NOTHING IS CHECKED FOR VIRUSES ──
 * A file is only ever downloaded, never opened in the page, except for the
 * four kinds of picture a browser draws (isPicture).
 */

// ── reading ──────────────────────────────────────────────────────

/** Every file in a conversation, by the message it came on. */
export async function filesInConversation(
  workspaceId: number,
  ticketId: number,
): Promise<Map<number, FileDTO[]>> {
  const rows = await db
    .select({ file: attachments })
    .from(attachments)
    .innerJoin(ticketMessages, eq(attachments.messageId, ticketMessages.id))
    .innerJoin(tickets, eq(ticketMessages.ticketId, tickets.id))
    .where(and(eq(tickets.id, ticketId), eq(tickets.workspaceId, workspaceId)))
    .orderBy(attachments.id);
  const byMessage = new Map<number, FileDTO[]>();
  for (const { file } of rows) {
    byMessage.set(file.messageId, [...(byMessage.get(file.messageId) ?? []), toFileDTO(file)]);
  }
  return byMessage;
}

export type FoundFile = Attachment & { ticketId: number };

/** One file, if it is this workspace's. */
export async function fileInWorkspace(workspaceId: number, id: number): Promise<FoundFile | null> {
  const [row] = await db
    .select({ file: attachments, ticketId: tickets.id })
    .from(attachments)
    .innerJoin(ticketMessages, eq(attachments.messageId, ticketMessages.id))
    .innerJoin(tickets, eq(ticketMessages.ticketId, tickets.id))
    .where(and(eq(attachments.id, id), eq(tickets.workspaceId, workspaceId)))
    .limit(1);
  return row ? { ...row.file, ticketId: row.ticketId } : null;
}

// ── files going out ──────────────────────────────────────────────

export type ReplyFile = { name: string; bytes: Uint8Array };

/**
 * Keep the files for a reply, before it is sent, so the conversation never
 * shows a reply whose files we do not have. All of them or none: null when any
 * could not be saved.
 */
export async function keepReplyFiles(workspaceId: number, files: ReplyFile[]): Promise<NewFile[] | null> {
  const saved = await Promise.allSettled(
    files.map(async ({ name, bytes }): Promise<NewFile & { storageKey: string }> => {
      const mimeType = sniffType(bytes);
      return {
        filename: cleanFilename(name),
        mimeType,
        byteSize: bytes.byteLength,
        state: "stored",
        storageKey: await saveFile(workspaceId, bytes, mimeType),
        providerEmailId: null,
        providerFileId: null,
      };
    }),
  );
  const kept = saved.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  if (kept.length === files.length) return kept;
  const failed = saved.find((s) => s.status === "rejected");
  console.error("[attachments] could not keep a reply's files:", failed?.reason);
  // What this misses, the daily tidy finds.
  await deleteFiles(kept.map((f) => f.storageKey)).catch(() => undefined);
  return null;
}

// ── files coming in ──────────────────────────────────────────────

type Waiting = {
  id: number;
  workspaceId: number;
  emailId: string;
  fileId: string;
  /** What Resend said it was. 0 when it did not say. */
  byteSize: number;
};

const waiting = () =>
  db
    .select({
      id: attachments.id,
      workspaceId: tickets.workspaceId,
      emailId: sql<string>`${attachments.providerEmailId}`,
      fileId: sql<string>`${attachments.providerFileId}`,
      byteSize: attachments.byteSize,
    })
    .from(attachments)
    .innerJoin(ticketMessages, eq(attachments.messageId, ticketMessages.id))
    .innerJoin(tickets, eq(ticketMessages.ticketId, tickets.id));

/** Copy the files still to come for one email. Never throws. */
export async function copyEmailFiles(emailId: string): Promise<void> {
  if (!canKeepFiles()) return;
  try {
    await copyAll(
      await waiting().where(and(eq(attachments.providerEmailId, emailId), eq(attachments.state, "pending"))),
    );
  } catch (err) {
    console.error("[attachments] could not copy an email's files:", err);
  }
}

/** Copy one file somebody has asked for, and return it as it is now. */
export async function copyFile(workspaceId: number, file: FoundFile): Promise<FoundFile | null> {
  if (file.providerEmailId && file.providerFileId && canKeepFiles()) {
    await copyAll([
      {
        id: file.id,
        workspaceId,
        emailId: file.providerEmailId,
        fileId: file.providerFileId,
        byteSize: file.byteSize,
      },
    ]);
  }
  return fileInWorkspace(workspaceId, file.id);
}

/** How many are now ours. One at a time: each is held in memory while it is
 *  checked and saved. None is started after `stopAt`. */
async function copyAll(files: Waiting[], stopAt = Infinity): Promise<number> {
  let copied = 0;
  const links = new Map<string, Links>();
  for (const file of files) {
    if (Date.now() > stopAt) break;
    const known = links.get(file.emailId) ?? (await linksFor(file.emailId));
    links.set(file.emailId, known);
    try {
      if (await copyOne(file, known)) copied += 1;
    } catch (err) {
      console.error("[attachments] could not copy a file:", err);
    }
  }
  return copied;
}

async function copyOne(file: Waiting, links: Links): Promise<boolean> {
  if (links === "unavailable") return false;
  const url = links.get(file.fileId);
  if (!url) {
    await settle(file, { state: "lost" });
    return false;
  }
  // Before the download, or a full workspace would fetch every file it is sent
  // and throw it away.
  if ((await bytesKept(file.workspaceId)) + file.byteSize >= WORKSPACE_BYTES_MAX) {
    // Left waiting, so somebody has Resend's 30 days to do something about it.
    console.error("[attachments] workspace %d has no room for more files", file.workspaceId);
    return false;
  }

  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
  const bytes = await readUpTo(res.body, INCOMING_BYTES_MAX);
  if (!bytes) {
    await settle(file, { state: "too_large" });
    return false;
  }

  const mimeType = sniffType(bytes);
  const storageKey = await saveFile(file.workspaceId, bytes, mimeType);
  const settled = await settle(file, { state: "stored", storageKey, mimeType, byteSize: bytes.byteLength });
  // Somebody opened it while the webhook was copying it, and got there first.
  if (!settled) await deleteFiles([storageKey]);
  return settled;
}

/** Where a file has got to, unless something else has said so already. */
async function settle(
  file: Waiting,
  to: { state: "stored"; storageKey: string; mimeType: string; byteSize: number } | { state: "lost" | "too_large" },
): Promise<boolean> {
  const kept = to.state === "stored" ? to : { storageKey: null, mimeType: UNKNOWN_TYPE, byteSize: null };
  const res = await db.execute(sql`
    UPDATE attachments a
    SET state = ${to.state},
        storage_key = ${kept.storageKey},
        mime_type = ${kept.mimeType},
        byte_size = coalesce(${kept.byteSize}::int, a.byte_size)
    FROM ticket_messages m
    JOIN tickets t ON t.id = m.ticket_id
    WHERE a.id = ${file.id} AND a.state = 'pending'
      AND m.id = a.message_id AND t.workspace_id = ${file.workspaceId}
    RETURNING a.id
  `);
  return res.rows.length === 1;
}

async function bytesKept(workspaceId: number): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${attachments.byteSize}), 0)` })
    .from(attachments)
    .innerJoin(ticketMessages, eq(attachments.messageId, ticketMessages.id))
    .innerJoin(tickets, eq(ticketMessages.ticketId, tickets.id))
    .where(and(eq(tickets.workspaceId, workspaceId), eq(attachments.state, "stored")));
  return Number(row?.total ?? 0);
}

/** A download address for each file on an email, by Resend's id for the file.
 *  They last an hour, so they are asked for each time and never saved. */
type Links = Map<string, string> | "unavailable";

/**
 * "unavailable" means asking again later could work. An empty list means it
 * never will: Resend no longer has the email.
 */
async function linksFor(emailId: string): Promise<Links> {
  const key = process.env.RESEND_API_KEY;
  if (!key || key === "re_placeholder") return "unavailable";
  try {
    const res = await fetch(
      `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments?limit=100`,
      { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(LINKS_TIMEOUT_MS) },
    );
    if (res.status === 404) return new Map();
    if (!res.ok) {
      console.error("[attachments] Resend would not list an email's files:", res.status);
      return "unavailable";
    }
    const { data } = (await res.json()) as { data?: { id: string; download_url: string }[] };
    if (!Array.isArray(data)) return "unavailable";
    return new Map(data.map((f) => [f.id, f.download_url]));
  } catch (err) {
    console.error("[attachments] could not ask Resend for an email's files:", err);
    return "unavailable";
  }
}

const LINKS_TIMEOUT_MS = 8_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** The whole of a download, or null if it goes past the limit. What a sender
 *  said its size was is not taken on trust. */
async function readUpTo(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of body) {
    size += part.byteLength;
    if (size > max) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

// ── tidying ──────────────────────────────────────────────────────

/** Late files one daily run looks at, and when it stops starting new ones. The
 *  health check waits 20 seconds for the whole tidy. */
const LATE_FILES_PER_RUN = 200;
const LATE_COPYING_MS = 15_000;

export type FilesTidied = { copiedLate: number; lost: number; deleted: number };

/**
 * The daily tidy, for every workspace: delete files whose message has gone,
 * give up on what Resend no longer has, and copy what was missed.
 *
 * Deleting is first because the privacy policy promises it, and copying can
 * use all the time there is.
 *
 * Returns counts only. The health check prints them where anybody can read.
 */
export async function tidyFiles(): Promise<FilesTidied | null> {
  if (!canKeepFiles()) return null;
  const stopAt = Date.now() + LATE_COPYING_MS;
  const deleted = await deleteUnclaimed();

  const lost = await db
    .update(attachments)
    .set({ state: "lost" })
    .where(and(eq(attachments.state, "pending"), lt(attachments.createdAt, sql`now() - interval '30 days'`)))
    .returning({ id: attachments.id });

  // One from each workspace, then a second from each, so nobody's hundreds keep
  // somebody else's one file waiting. Otherwise in any order, so one that
  // always fails cannot hold up the rest.
  const late = await waiting()
    .where(eq(attachments.state, "pending"))
    .orderBy(sql`row_number() OVER (PARTITION BY ${tickets.workspaceId} ORDER BY random())`, sql`random()`)
    .limit(LATE_FILES_PER_RUN);

  return { lost: lost.length, copiedLate: await copyAll(late, stopAt), deleted };
}

/** A file this new may still be waiting for the message it belongs to. */
const UNCLAIMED_AFTER_MS = 24 * 60 * 60_000;

async function deleteUnclaimed(): Promise<number> {
  // To an empty database every file is unclaimed, and a deleted file cannot be
  // got back. One with no clients in it is the wrong database.
  const [anybody] = await db.select({ id: workspaces.id }).from(workspaces).limit(1);
  if (!anybody) {
    console.error("[attachments] the database has no workspaces in it, so no file was deleted");
    return 0;
  }

  let deleted = 0;
  for await (const page of listFiles(allFiles())) {
    const old = page.filter((f) => Date.now() - f.savedAt.getTime() > UNCLAIMED_AFTER_MS).map((f) => f.key);
    if (old.length === 0) continue;
    const rows = await db
      .select({ key: attachments.storageKey })
      .from(attachments)
      .where(inArray(attachments.storageKey, old));
    const claimed = new Set(rows.map((r) => r.key));
    const unclaimed = old.filter((key) => !claimed.has(key));
    await deleteFiles(unclaimed);
    deleted += unclaimed.length;
  }
  return deleted;
}

/**
 * Every file of a workspace that has just been deleted. Never throws: the
 * workspace has gone either way, and the daily tidy finds what this misses.
 */
export async function deleteWorkspaceFiles(workspaceId: number): Promise<void> {
  if (!canKeepFiles()) return;
  try {
    for await (const page of listFiles(workspaceFiles(workspaceId))) {
      await deleteFiles(page.map((f) => f.key));
    }
  } catch (err) {
    console.error("[attachments] could not delete a closed workspace's files:", err);
  }
}
