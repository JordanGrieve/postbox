import type { AttachmentState } from "@/db/schema";

/**
 * Files on a conversation: the rules, and nothing that reads or writes.
 *
 * Shared by the reply box in the browser, the routes and the store, so the box
 * never accepts a file the server will refuse. The database and the files
 * themselves are in lib/attachment-store.ts.
 */

// ── what a reply may carry ───────────────────────────────────────

/**
 * Everything on one reply, together. Vercel turns away a request over 4.5 MB
 * before our code sees it, so this is what leaves room for the words and the
 * wrapping round the files. Photos are made smaller in the browser first
 * (lib/shrink-photo.ts).
 */
export const REPLY_BYTES_MAX = 4_000_000;
export const REPLY_FILES_MAX = 10;

/**
 * What a reply may carry, by the end of its name. Pictures and documents:
 * Gmail and Outlook refuse a whole email over a program or a script, and the
 * customer would never know a reply had been sent.
 */
const SENDABLE = new Set(
  "jpg jpeg png gif webp heic heif pdf doc docx xls xlsx ppt pptx odt ods csv txt".split(" "),
);

/** For the file picker. iPhones turn a HEIC photo into a JPEG when it is asked
 *  for this way. */
export const REPLY_ACCEPT = ["image/*", ...[...SENDABLE].map((ext) => `.${ext}`)].join(",");

/** Which of these files cannot go with a reply and why, in words for whoever
 *  chose them, or null when they all can. */
export function replyFilesProblem(files: readonly { name: string; size: number }[]): string | null {
  const limit = formatBytes(REPLY_BYTES_MAX);
  let total = 0;
  for (const [before, { name, size }] of files.entries()) {
    const no = (why: string) => `${cleanFilename(name)} can’t be attached. ${why}`;
    total += size;
    if (!SENDABLE.has(extensionOf(name))) return no("Pictures, PDFs, and Word, Excel and PowerPoint files can.");
    if (size === 0) return no("There is nothing in it.");
    if (before >= REPLY_FILES_MAX) return no(`A reply can carry ${REPLY_FILES_MAX} files.`);
    if (total > REPLY_BYTES_MAX) {
      return no(before === 0 ? `It’s over the ${limit} a reply can carry.` : `With it, the files are over the ${limit} a reply can carry.`);
    }
  }
  return null;
}

// ── what a customer may send ─────────────────────────────────────

/** One file from a customer. Anything bigger is named in the conversation and
 *  not kept. */
export const INCOMING_BYTES_MAX = 25_000_000;

/** Files listed from one email. Past this an email is not one from a person. */
const INCOMING_FILES_MAX = 50;

/**
 * All of one workspace's files. Strangers can email a workspace whatever they
 * like and we pay for the room, so there is an end to it.
 */
export const WORKSPACE_BYTES_MAX = 5_000_000_000;

/**
 * A picture inside the email itself, this small, is the logo or the social
 * icon in somebody's signature, and it comes again with every reply they send.
 * Kept low on purpose: an iPhone puts real photos inside the email too, people
 * paste in a corner of their screen, and losing one of those is much worse
 * than showing a logo.
 */
const SIGNATURE_BYTES_MAX = 5_000;

/** A file on a message that is about to be saved. */
export type NewFile = {
  filename: string;
  /** What the bytes turned out to be (sniffType), never what a sender said. */
  mimeType: string;
  byteSize: number;
  state: AttachmentState;
  storageKey: string | null;
  providerEmailId: string | null;
  providerFileId: string | null;
};

export const UNKNOWN_TYPE = "application/octet-stream";

/**
 * The files on an email Resend received, from what it tells us about them.
 * The files themselves are fetched afterwards, by these ids.
 */
export function incomingFiles(data: Record<string, unknown>): NewFile[] {
  const emailId = text(data.email_id);
  if (!emailId || !Array.isArray(data.attachments)) return [];
  return (data.attachments as unknown[])
    .filter((raw): raw is Record<string, unknown> => typeof raw === "object" && raw !== null)
    .filter((raw) => text(raw.id) !== "" && !isSignaturePicture(raw))
    .slice(0, INCOMING_FILES_MAX)
    .map((raw) => {
      const byteSize = bytes(raw.size);
      return {
        filename: cleanFilename(text(raw.filename)),
        mimeType: UNKNOWN_TYPE,
        byteSize,
        state: byteSize > INCOMING_BYTES_MAX ? "too_large" : "pending",
        storageKey: null,
        providerEmailId: emailId,
        providerFileId: text(raw.id),
      };
    });
}

function isSignaturePicture(raw: Record<string, unknown>): boolean {
  const size = bytes(raw.size);
  return (
    text(raw.content_disposition) === "inline" &&
    text(raw.content_type).startsWith("image/") &&
    size > 0 &&
    size <= SIGNATURE_BYTES_MAX
  );
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** A size from outside, as something the database column will take. */
const bytes = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 2_147_483_647) : 0;

/**
 * What a message says when there is nothing in it but files. Stored as its
 * words, so the inbox list, search and the email to the team all say it too.
 */
export function wordsOrFiles(body: string, files: readonly unknown[]): string {
  if (body) return body;
  if (files.length === 0) return "(empty message)";
  return files.length === 1 ? "(no message, 1 file attached)" : `(no message, ${files.length} files attached)`;
}

// ── names ────────────────────────────────────────────────────────

const NAME_MAX = 120;

/**
 * Characters that hide what a name says: control characters, and the marks
 * that turn text right to left. With one of those, "fdp.exe" shows as
 * "exe.pdf".
 */
const HIDDEN =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\u3164\ufeff]/g;

/**
 * A name that is safe to show and to save under: no folders, nothing hidden,
 * not too long, and never empty.
 *
 * Counted in whole characters. An emoji is two halves to JavaScript, and a name
 * cut between them is one the database refuses, with the customer's whole
 * message (2 Jan 2027, caught in review). toWellFormed is for a name that
 * arrives with half of one already.
 */
export function cleanFilename(raw: string): string {
  const whole = raw.toWellFormed().normalize("NFC").replace(HIDDEN, "");
  const name = whole.split(/[\\/]/).at(-1)!.trim().replace(/^\.+/, "");
  if (!name) return "file";
  const letters = [...name];
  if (letters.length <= NAME_MAX) return name;
  const ext = extensionOf(name);
  const start = letters.slice(0, ext ? NAME_MAX - ext.length - 1 : NAME_MAX).join("");
  return ext ? `${start}.${ext}` : start;
}

/** "pdf" from "Invoice.PDF"; "" when there is none worth the name. */
export function extensionOf(name: string): string {
  return /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]!.toLowerCase() ?? "";
}

/** The Content-Disposition that saves a file under its own name, whatever
 *  language that is in. */
export function contentDisposition(how: "inline" | "attachment", filename: string): string {
  const plain = filename.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const full = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${how}; filename="${plain}"; filename*=UTF-8''${full}`;
}

/** "240 KB", "3.2 MB". In thousands, as phones and Macs count them. */
export function formatBytes(n: number): string {
  if (n < 1_000) return `${n} bytes`;
  if (n < 999_500) return `${Math.round(n / 1_000)} KB`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")} MB`;
}

// ── what a file is ───────────────────────────────────────────────

/** Pictures every browser draws. Nothing else is ever opened in the page: an
 *  SVG or an HTML file can run a script as Postbox. */
const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const isPicture = (mimeType: string): boolean => PICTURES.has(mimeType);

/**
 * What a file is, from its own first bytes. A name or a type that came with it
 * is whatever its sender wrote, and this decides what a browser is told to
 * open. UNKNOWN_TYPE for anything not known for certain, which only downloads.
 */
export function sniffType(b: Uint8Array): string {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0x89 && ascii(1, 8) === "PNG\r\n\x1a\n") return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  // The PDF mark may follow a few stray bytes, and readers look this far for it.
  if (ascii(0, 1024).includes("%PDF-")) return "application/pdf";
  return UNKNOWN_TYPE;
}

// ── on the screen ────────────────────────────────────────────────

/** One file under a message. */
export type FileDTO = {
  id: number;
  name: string;
  byteSize: number;
  /** Shown as a picture rather than named. */
  picture: boolean;
  /** "ready" can be opened, "too_large" was never kept, and "lost" could not
   *  be fetched in time. */
  status: "ready" | "too_large" | "lost";
};

export function toFileDTO(file: {
  id: number;
  filename: string;
  byteSize: number;
  mimeType: string;
  state: AttachmentState;
}): FileDTO {
  return {
    id: file.id,
    name: file.filename,
    byteSize: file.byteSize,
    picture: file.state === "stored" && isPicture(file.mimeType),
    // One still on its way opens like any other: the route fetches it then.
    status: file.state === "pending" || file.state === "stored" ? "ready" : file.state,
  };
}
