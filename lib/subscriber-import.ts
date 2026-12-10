import type { PlanState } from "@/db/schema";
import { decodeCsvBytes, looksLikeZip, parseCsv, type CsvDelimiter, type CsvEncoding } from "./csv";
import { looksLikeEmail, normaliseEmail } from "./newsletter";
import { BETA_LIMITS, PLANS, TRIAL_LIMITS, isUnpaid } from "./pricing";
import { formatDateTime } from "./utc-time";

/**
 * Bringing an existing newsletter list into Postbox — the pure half.
 *
 * No database, no network, no env: the IO is lib/subscriber-import-store.ts,
 * the same split as lib/subscribe.ts and lib/subscribe-store.ts. Everything
 * that decides who gets imported is here, where it can be tested against the
 * files real tools produce (docs/SUBSCRIBER-IMPORT.md).
 *
 * ── WHAT AN IMPORT IS ALLOWED TO DO ──
 * Add people who are new to this workspace and who, according to the file,
 * agreed to hear from the business. Nothing else. In particular it never
 * touches an existing subscriber — not their name, not their consent, and
 * above all not their status: somebody who unsubscribed in Postbox and is
 * still "subscribed" in the old tool's export stays unsubscribed. A
 * suppressed address (a hard bounce, a spam complaint, an unsubscribe) is not
 * imported at all. Both are re-checked inside the INSERT, not only here.
 *
 * ── FAIL SAFE ON STATUS ──
 * A status this file does not recognise is read as "did not opt in". The cost
 * of that mistake is one person the client has to re-invite; the cost of the
 * other is mail to somebody who said no, on a sending reputation every other
 * client shares.
 */

// ── Limits ───────────────────────────────────────────────────────

/**
 * The largest file accepted. Vercel refuses a function request body over
 * 4.5 MB before our code runs; 4 MB leaves room for the multipart envelope
 * and the other form fields, so an oversized file gets our sentence instead
 * of the platform's 413 page.
 */
export const IMPORT_MAX_FILE_BYTES = 4 * 1024 * 1024;

/** Records read from one file. The largest plan holds 10,000 subscribers. */
export const IMPORT_MAX_ROWS = 10_000;

/**
 * New people one import by a CLIENT may add, during the beta.
 *
 * An imported list is the biggest single risk to the sending reputation every
 * tenant shares: a list nobody has mailed for two years is full of dead and
 * recycled addresses, and its first campaign is the one that gets the domain
 * blocklisted. So a large list comes through us. Above this the import is
 * refused with our address; an operator inside the workspace is not held to
 * it (they have looked at the file), only to the plan.
 */
export const SELF_SERVE_IMPORT_MAX = 1_000;

// ── Columns ──────────────────────────────────────────────────────

export type ImportField =
  | "email"
  | "firstName"
  | "lastName"
  | "fullName"
  | "status"
  | "acceptsMarketing"
  | "optedOut"
  | "optInDate";

/** In the order the mapping step lists them. Sentence case. */
export const IMPORT_FIELDS: readonly { id: ImportField; label: string }[] = [
  { id: "email", label: "Email address" },
  { id: "firstName", label: "First name" },
  { id: "lastName", label: "Last name" },
  { id: "fullName", label: "Full name" },
  { id: "status", label: "Subscription status" },
  { id: "acceptsMarketing", label: "Accepts email marketing (yes or no)" },
  { id: "optedOut", label: "Unsubscribed or removed (any value means they left)" },
  { id: "optInDate", label: "Date they signed up" },
];

/** Column index per field. A field with no column is absent. */
export type ColumnMapping = Partial<Record<ImportField, number>>;

/** "Email Address" → "emailaddress". Case, spaces and punctuation ignored. */
function headerKey(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Header names per field, in PRIORITY order: the first one present wins.
 * Gathered from the exports described in docs/SUBSCRIBER-IMPORT.md.
 *
 * Order matters most for the date. Mailchimp's CONFIRM_TIME is when a double
 * opt-in was completed and beats OPTIN_TIME, which is when the form was
 * submitted; a generic "created at" is the last resort because in some tools
 * it is when the record was made, not when anybody agreed to anything.
 */
const SYNONYMS: Record<ImportField, readonly string[]> = {
  email: [
    "emailaddress",
    "email",
    "email1",
    "emailaddress1",
    "subscriberemail",
    "primaryemail",
    "contactemail",
    "emails",
    "mail",
    "subscriber",
  ],
  status: [
    "status",
    "subscriptionstatus",
    "subscriberstatus",
    "emailstatus",
    "emailsubscriberstatus",
    "emailsubscriptionstatus",
    "emailmarketingconsent",
    "emailmarketingstatus",
    "marketingstatus",
    "state",
  ],
  acceptsMarketing: [
    "acceptsemailmarketing",
    "acceptsmarketing",
    "emailmarketing",
    "marketingoptin",
    "emailoptin",
    "optedin",
    "optin",
    "newsletter",
  ],
  optedOut: [
    // Postbox's own export (lib/subscriber-export.ts), first so it beats
    // that file's "Unsubscribed at": a list taken out of one workspace comes
    // back into another without mailing anybody who was blocked.
    "suppressed",
    "unsubtime",
    "cleantime",
    "unsubscribedat",
    "unsubscribedon",
    "unsubscribed",
    "emaildisabled",
    "emailblacklisted",
    "blacklisted",
    "blocklisted",
  ],
  optInDate: [
    "confirmtime",
    "optintime",
    "emailmarketingconsenttimestamp",
    "consentdate",
    "consenttimestamp",
    "optindate",
    "optedinat",
    "subscribedat",
    "subscribedon",
    "subscriptiondate",
    "datesubscribed",
    "signupdate",
    "signedupat",
    "subscribed",
    "subscriptiondatesubstack",
    "joinedat",
    "datejoined",
    "dateadded",
    "addedat",
    "addedtime",
    "createdat",
    "createdatutc0",
    "created",
    "createdon",
    "datecreated",
  ],
  firstName: ["firstname", "fname", "first", "givenname", "prenom", "vorname"],
  lastName: ["lastname", "lname", "last", "surname", "familyname", "nom", "nachname"],
  fullName: ["name", "fullname", "displayname", "subscribername", "contactname", "customername"],
};

/** Fields are claimed in this order, so email can never lose its column. */
const CLAIM_ORDER: ImportField[] = [
  "email",
  "status",
  "acceptsMarketing",
  "optedOut",
  "optInDate",
  "firstName",
  "lastName",
  "fullName",
];

/** Best-guess mapping from a header row. The client can correct every one. */
export function detectColumns(headers: readonly string[]): ColumnMapping {
  const keys = headers.map(headerKey);
  const claimed = new Set<number>();
  const mapping: ColumnMapping = {};
  for (const field of CLAIM_ORDER) {
    for (const synonym of SYNONYMS[field]) {
      const at = keys.findIndex((k, i) => k === synonym && !claimed.has(i));
      if (at >= 0) {
        mapping[field] = at;
        claimed.add(at);
        break;
      }
    }
  }
  return mapping;
}

/**
 * A mapping sent back by the browser, checked. Null if it is not an object of
 * field → column index with every index inside the table, or has no email.
 * The server never trusts the shape, only what survives this.
 */
export function parseMapping(raw: unknown, columnCount: number): ColumnMapping | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: ColumnMapping = {};
  const fields = new Set<string>(IMPORT_FIELDS.map((f) => f.id));
  for (const [key, value] of Object.entries(raw)) {
    if (!fields.has(key)) return null;
    if (value === null || value === undefined) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= columnCount) {
      return null;
    }
    out[key as ImportField] = value;
  }
  return out.email === undefined ? null : out;
}

// ── The table ────────────────────────────────────────────────────

export type ImportTable = {
  headers: string[];
  hasHeader: boolean;
  /** Records after the header, as raw strings. */
  rows: string[][];
  encoding: CsvEncoding;
  delimiter: CsvDelimiter;
  unterminatedQuote: boolean;
};

export type TableError =
  | "empty"
  | "zip"
  | "too_many_rows"
  | "no_email_column";

export const TABLE_ERROR_MESSAGE: Record<TableError, string> = {
  empty: "That file has nothing in it we can read. Export the list again as a CSV file.",
  // Only reachable for a ZIP inside a ZIP: a top-level archive is unpacked
  // by the store before the table is read.
  zip: "That is a ZIP file inside a ZIP file. Open it and upload the CSV of subscribed people inside it.",
  too_many_rows: `That file has more than ${IMPORT_MAX_ROWS.toLocaleString("en-GB")} rows. Split it, or email us and we will import it with you.`,
  no_email_column: "We could not find a column of email addresses. Choose it below.",
};

// ── ZIP exports ──────────────────────────────────────────────────

/**
 * The most one file inside an uploaded ZIP may unpack to. The upload itself
 * is capped at IMPORT_MAX_FILE_BYTES; a CSV compresses five to ten times, and
 * IMPORT_MAX_ROWS of a wide Mailchimp export is well under this.
 */
export const IMPORT_MAX_UNZIPPED_BYTES = 32 * 1024 * 1024;

export type ZipPick = { name: string } | { error: "zip_no_csv" | "zip_ambiguous"; files: string[] };

/** The file name without its folders. */
function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Words in a file name: "subscribed_members-export.csv" → subscribed, members, export, csv. */
function nameWords(path: string): string[] {
  return baseName(path).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Which file in an export's ZIP holds the people to import.
 *
 * Mailchimp and Squarespace split a list by status, one CSV each:
 * subscribed, unsubscribed, cleaned, non-subscribed. Only the first is ever
 * the one: importing the unsubscribed file would mark every row as gone
 * (correct, and useless), and choosing for the client among the others is
 * how the wrong people get mailed. So the pick is by WORD — "subscribed"
 * standing on its own, which "unsubscribed" and "nonsubscribed" are not —
 * then Substack's "email_list" name, then the only spreadsheet there is.
 * Anything else is a question for the client, answered with the file names
 * so they know which one to take out.
 *
 * Folders and the hidden files macOS adds to every archive it makes
 * (__MACOSX/, .DS_Store) are not files anybody exported.
 */
export function chooseZipEntry(paths: readonly string[]): ZipPick {
  const tables = paths.filter((p) => {
    if (p.endsWith("/") || p.startsWith("__MACOSX/")) return false;
    const base = baseName(p);
    return !base.startsWith(".") && /\.(csv|tsv|txt)$/i.test(base);
  });
  if (tables.length === 0) return { error: "zip_no_csv", files: [] };
  if (tables.length === 1) return { name: tables[0]! };

  const subscribed = tables.filter((p) => nameWords(p).includes("subscribed"));
  if (subscribed.length === 1) return { name: subscribed[0]! };
  const substack = tables.filter((p) => baseName(p).toLowerCase().startsWith("email_list"));
  if (subscribed.length === 0 && substack.length === 1) return { name: substack[0]! };

  return { error: "zip_ambiguous", files: tables.map(baseName) };
}

/** What to tell the client when a ZIP cannot be used as it is. */
export function zipErrorMessage(
  error: "zip_no_csv" | "zip_ambiguous" | "zip_unreadable" | "zip_too_large",
  files: readonly string[] = [],
): string {
  switch (error) {
    case "zip_no_csv":
      return "That ZIP file has no CSV file in it. Export the list again as a CSV file.";
    case "zip_ambiguous": {
      const listed = files.slice(0, 6).join(", ") + (files.length > 6 ? ", …" : "");
      return `That ZIP file holds more than one list, and we could not tell which is the people who are subscribed. Open it and upload that one. It holds: ${listed}.`;
    }
    case "zip_unreadable":
      return "We could not open that ZIP file. Open it yourself and upload the CSV of subscribed people inside it.";
    case "zip_too_large":
      return "The list inside that ZIP file is too large to import here. Email us and we will import it with you.";
  }
}

/**
 * Bytes to a table: decode, parse, find the header.
 *
 * A file whose first row contains an email address has no header row (a
 * plain list of addresses typed into a spreadsheet), and its columns are
 * called "Column 1", "Column 2".
 */
export function readImportTable(bytes: Uint8Array): ImportTable | { error: TableError } {
  if (looksLikeZip(bytes)) return { error: "zip" };
  const { text, encoding } = decodeCsvBytes(bytes);
  const parsed = parseCsv(text, { maxRows: IMPORT_MAX_ROWS + 1 });
  if (parsed.truncated) return { error: "too_many_rows" };
  const records = parsed.rows.filter((r) => r.some((c) => c.trim() !== ""));
  if (records.length === 0) return { error: "empty" };

  const hasHeader = !records[0].some((c) => looksLikeEmail(normaliseEmail(c)));
  const body = hasHeader ? records.slice(1) : records;
  if (body.length > IMPORT_MAX_ROWS) return { error: "too_many_rows" };

  const width = Math.max(records[0].length, ...body.slice(0, 200).map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) => {
    const named = hasHeader ? (records[0][i] ?? "").trim() : "";
    return named || `Column ${i + 1}`;
  });
  return {
    headers,
    hasHeader,
    rows: body,
    encoding,
    delimiter: parsed.delimiter,
    unterminatedQuote: parsed.unterminatedQuote,
  };
}

/**
 * The mapping for a table: the header guess, and failing that for the email,
 * the column where most of the first rows look like addresses.
 */
export function mappingFor(table: ImportTable): ColumnMapping {
  const mapping = table.hasHeader ? detectColumns(table.headers) : {};
  if (mapping.email === undefined) {
    const hits = table.headers.map(() => 0);
    for (const row of table.rows.slice(0, 200)) {
      row.forEach((cell, i) => {
        if (i < hits.length && looksLikeEmail(normaliseEmail(cell))) hits[i]++;
      });
    }
    // A loop, not Math.max(...hits): a 4 MB file of one line of commas is
    // about two million columns, and spreading that many arguments throws a
    // RangeError (review, 28 Nov 2026).
    let best = -1;
    hits.forEach((h, i) => {
      if (h > 0 && (best < 0 || h > hits[best]!)) best = i;
    });
    if (best >= 0) mapping.email = best;
  }
  return mapping;
}

// ── Reading values ───────────────────────────────────────────────

function token(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Values that mean the person is on the list. Everything else means not. */
const OPTED_IN = new Set([
  "subscribed",
  "subscriber",
  "active",
  "confirmed",
  "optedin",
  "optin",
  "yes",
  "y",
  "true",
  "1",
  "consented",
  "granted",
]);

/** Why a status said no, in words, for the values we know. */
const OUT_REASON: Record<string, string> = {
  unsubscribed: "unsubscribed",
  unsubscribe: "unsubscribed",
  optedout: "opted out",
  cleaned: "cleaned (the address stopped working)",
  bounced: "bounced",
  hardbounce: "bounced",
  softbounce: "bounced",
  complained: "marked an email as spam",
  spam: "marked an email as spam",
  spamreport: "marked an email as spam",
  junk: "marked as junk",
  blocked: "blocked",
  blacklisted: "blocked",
  blocklisted: "blocked",
  suppressed: "suppressed",
  inactive: "inactive",
  cancelled: "cancelled",
  canceled: "cancelled",
  deleted: "deleted",
  archived: "archived",
  pending: "never confirmed",
  unconfirmed: "never confirmed",
  validating: "never confirmed",
  needsapproval: "never confirmed",
  paused: "paused",
  invalid: "invalid",
  neversubscribed: "never subscribed",
  notsubscribed: "never subscribed",
  nonsubscribed: "never subscribed",
  no: "said no",
  n: "said no",
  false: "said no",
  "0": "said no",
};

export type SourceVerdict = { in: true } | { in: false; reason: string };

/** A status column's value. Unknown and blank both read as "not opted in". */
export function readStatus(value: string): SourceVerdict {
  const t = token(value);
  if (OPTED_IN.has(t)) return { in: true };
  if (t === "") return { in: false, reason: "no status given" };
  return { in: false, reason: OUT_REASON[t] ?? `status "${value.trim().slice(0, 40)}" not recognised` };
}

/** "Accepts email marketing": only a clear yes is a yes. */
export function readAcceptsMarketing(value: string): SourceVerdict {
  if (OPTED_IN.has(token(value))) return { in: true };
  return { in: false, reason: "does not accept email marketing" };
}

const FALSY = new Set(["", "false", "no", "n", "0", "f", "null", "none", "never"]);

/**
 * An "opted out" marker — Mailchimp's UNSUB_TIME and CLEAN_TIME, Substack's
 * email_disabled. Any value that is not blank or a plain "false" means the
 * person left.
 */
export function readOptedOut(value: string): boolean {
  return !FALSY.has(token(value));
}

// ── Dates ────────────────────────────────────────────────────────

const ISO_DATE =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?)?$/i;
const SLASH_DATE =
  /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i;
const EPOCH = /^\d{10}(\d{3})?$/;

/** The oldest opt-in we believe. Before this is a placeholder, not a date. */
const EARLIEST = Date.UTC(1995, 0, 1);

function utc(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Date | null {
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  // Date.UTC rolls 31 Feb into March; a date that rolled was not a date.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return null;
  }
  if (h > 23 || mi > 59 || s > 59) return null;
  return date;
}

function offsetMinutes(zone: string | undefined): number {
  if (!zone || /^(z|utc|gmt)$/i.test(zone)) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
  if (!m) return 0;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === "-" ? -mins : mins;
}

/**
 * Whether a column's slash dates are day-first or month-first, decided from
 * the whole column: one "25/03/2024" settles it for every row. A column with
 * no telling value is read day-first (UK English), and the raw text is kept
 * in the evidence either way, so a misreading is recoverable.
 */
export function slashDateOrder(values: readonly string[]): "dmy" | "mdy" {
  let dayFirst = 0;
  let monthFirst = 0;
  for (const v of values) {
    const m = SLASH_DATE.exec(v.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst++;
    if (Number(m[2]) > 12) monthFirst++;
  }
  return monthFirst > 0 && dayFirst === 0 ? "mdy" : "dmy";
}

/**
 * One opt-in date, or null when it cannot be read or is not believable (in
 * the future, or before 1995). A date with no zone is taken as UTC, which is
 * what Mailchimp's OPTIN_TIME is.
 */
export function parseOptInDate(raw: string, order: "dmy" | "mdy", now: Date): Date | null {
  const value = raw.trim();
  if (!value) return null;
  let date: Date | null = null;

  const iso = ISO_DATE.exec(value);
  const slash = iso ? null : SLASH_DATE.exec(value);
  if (iso) {
    const [, y, mo, d, h, mi, s, frac, zone] = iso;
    date = utc(Number(y), Number(mo), Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0));
    // Substack writes milliseconds; evidence keeps them.
    const ms = frac ? Number(frac.slice(0, 3).padEnd(3, "0")) : 0;
    if (date) date = new Date(date.getTime() + ms - offsetMinutes(zone) * 60_000);
  } else if (slash) {
    const [, a, b, yRaw, hRaw, mi, s, ampm] = slash;
    const y = yRaw.length === 2 ? 2000 + Number(yRaw) : Number(yRaw);
    let h = Number(hRaw ?? 0);
    if (ampm) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (ampm.toLowerCase() === "pm" ? 12 : 0);
    }
    const [d, mo] = order === "dmy" ? [Number(a), Number(b)] : [Number(b), Number(a)];
    date = utc(y, mo, d, h, Number(mi ?? 0), Number(s ?? 0));
  } else if (EPOCH.test(value)) {
    date = new Date(value.length === 13 ? Number(value) : Number(value) * 1000);
  } else if (/[a-z]{3}/i.test(value)) {
    // "Mar 1, 2024 10:00 AM" and the like. Read in the server's zone, which
    // on Vercel is UTC.
    const t = Date.parse(value);
    date = Number.isFinite(t) ? new Date(t) : null;
  }

  if (!date || !Number.isFinite(date.getTime())) return null;
  if (date.getTime() < EARLIEST) return null;
  // Not after the moment of reading, with no allowance. A day's grace let
  // tomorrow's date through (review, 28 Nov 2026), storing a consent_at later
  // than the subscribed_at and the attestation it sits beside. A local time
  // written without its zone can land a few hours ahead of UTC; that reads as
  // no date, and consent_at falls back to the attestation, which says so.
  if (date.getTime() > now.getTime()) return null;
  return date;
}

// ── Classifying ──────────────────────────────────────────────────

/**
 * What happens to one row.
 *
 *  new               imported
 *  existing          already in this workspace, in any status — left exactly
 *                    as it is (never resubscribed, never renamed)
 *  suppressed        bounced, complained or unsubscribed in Postbox; skipped
 *  source_opted_out  the file says they unsubscribed, were cleaned, bounced or
 *                    never opted in; skipped
 *  invalid           not an email address; skipped
 *  duplicate         the same address earlier in the file; skipped
 */
export type RowClass =
  | "new"
  | "existing"
  | "suppressed"
  | "source_opted_out"
  | "invalid"
  | "duplicate";

export const ROW_CLASSES: readonly RowClass[] = [
  "new",
  "existing",
  "suppressed",
  "source_opted_out",
  "invalid",
  "duplicate",
];

/** For the preview's counts, sentence case, read after a number. */
export const ROW_CLASS_LABEL: Record<RowClass, string> = {
  new: "New, will be imported",
  existing: "Already on your list, left as they are",
  suppressed: "Blocked in Postbox (unsubscribed, bounced or complained)",
  source_opted_out: "Unsubscribed or not opted in at the source",
  invalid: "Not an email address",
  duplicate: "Listed twice in the file",
};

export type ClassifiedRow = {
  /** 1-based row in the file as a spreadsheet would number it. */
  row: number;
  /** Normalised (trimmed, lower case). As typed when invalid. */
  email: string;
  name: string | null;
  class: RowClass;
  /** Why it was skipped, when there is more to say than the class. */
  reason: string | null;
  /** The opt-in date cell, verbatim. Kept as evidence even if unreadable. */
  optInRaw: string | null;
  optInAt: Date | null;
};

export type ImportCounts = Record<RowClass, number>;

/** Control characters out, whitespace collapsed, capped. Null when empty. */
function cleanName(value: string): string | null {
  const s = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 200) : null;
}

function cell(row: readonly string[], at: number | undefined): string {
  return at === undefined ? "" : (row[at] ?? "");
}

function nameOf(row: readonly string[], m: ColumnMapping): string | null {
  const full = cleanName(cell(row, m.fullName));
  if (full) return full;
  return cleanName(`${cell(row, m.firstName)} ${cell(row, m.lastName)}`);
}

/** What the file itself says about one row's consent. */
function verdictAtSource(row: readonly string[], m: ColumnMapping): SourceVerdict {
  if (m.optedOut !== undefined && readOptedOut(cell(row, m.optedOut))) {
    return { in: false, reason: "unsubscribed or removed at the source" };
  }
  if (m.status !== undefined) {
    const v = readStatus(cell(row, m.status));
    if (!v.in) return v;
  }
  if (m.acceptsMarketing !== undefined) {
    const v = readAcceptsMarketing(cell(row, m.acceptsMarketing));
    if (!v.in) return v;
  }
  return { in: true };
}

/**
 * Sort every row into exactly one class.
 *
 * Checked in this order: not an address; seen earlier in the file;
 * suppressed in Postbox; already a subscriber; opted out at the source; new.
 *
 * A person listed twice is judged on EVERY line: if any line says they left,
 * the first line is skipped as opted out and the rest as duplicates. The
 * conservative reading, for files that are two exports pasted together.
 */
export function classifyRows(
  table: Pick<ImportTable, "rows" | "hasHeader">,
  m: ColumnMapping,
  ctx: { existing: ReadonlySet<string>; suppressed: ReadonlySet<string>; now: Date },
): { rows: ClassifiedRow[]; counts: ImportCounts } {
  const offset = table.hasHeader ? 2 : 1;
  const order = m.optInDate === undefined ? "dmy" : slashDateOrder(table.rows.map((r) => cell(r, m.optInDate)));

  // First pass: does any line for this address say they left?
  const leftSomewhere = new Map<string, string>();
  for (const r of table.rows) {
    const e = normaliseEmail(cell(r, m.email));
    const v = verdictAtSource(r, m);
    if (!v.in && !leftSomewhere.has(e)) leftSomewhere.set(e, v.reason);
  }

  const seen = new Set<string>();
  const counts: ImportCounts = { new: 0, existing: 0, suppressed: 0, source_opted_out: 0, invalid: 0, duplicate: 0 };
  const rows: ClassifiedRow[] = table.rows.map((r, i) => {
    const typed = cell(r, m.email).trim();
    const email = normaliseEmail(typed);
    const optInRawCell = cell(r, m.optInDate).trim();
    const optInRaw = optInRawCell ? optInRawCell.slice(0, 64) : null;
    const base = {
      row: i + offset,
      name: nameOf(r, m),
      optInRaw,
      optInAt: optInRaw ? parseOptInDate(optInRaw, order, ctx.now) : null,
    };
    let klass: RowClass;
    let reason: string | null = null;
    if (!email || email.length > 254 || !looksLikeEmail(email)) {
      klass = "invalid";
      reason = typed ? null : "no address";
    } else if (seen.has(email)) {
      klass = "duplicate";
    } else if (ctx.suppressed.has(email)) {
      klass = "suppressed";
    } else if (ctx.existing.has(email)) {
      klass = "existing";
    } else if (leftSomewhere.has(email)) {
      klass = "source_opted_out";
      reason = leftSomewhere.get(email) ?? null;
    } else {
      klass = "new";
    }
    if (email && klass !== "invalid") seen.add(email);
    counts[klass]++;
    return { ...base, email: klass === "invalid" ? typed.slice(0, 254) : email, class: klass, reason };
  });
  return { rows, counts };
}

/** A few rows of each class, for the preview. */
export function sampleRows(rows: readonly ClassifiedRow[], perClass = 3): ClassifiedRow[] {
  const taken: Partial<Record<RowClass, number>> = {};
  const out: ClassifiedRow[] = [];
  for (const r of rows) {
    const n = taken[r.class] ?? 0;
    if (n < perClass) {
      out.push(r);
      taken[r.class] = n + 1;
    }
  }
  return out;
}

// ── Where it came from ───────────────────────────────────────────

export const IMPORT_SOURCES = [
  { id: "mailchimp", label: "Mailchimp" },
  { id: "kit", label: "Kit (ConvertKit)" },
  { id: "substack", label: "Substack" },
  { id: "mailerlite", label: "MailerLite" },
  { id: "klaviyo", label: "Klaviyo" },
  { id: "squarespace", label: "Squarespace" },
  { id: "shopify", label: "Shopify" },
  { id: "beehiiv", label: "Beehiiv" },
  { id: "brevo", label: "Brevo" },
  { id: "wix", label: "Wix" },
  { id: "spreadsheet", label: "Our own spreadsheet" },
  { id: "other", label: "Somewhere else" },
] as const;

export type ImportSourceId = (typeof IMPORT_SOURCES)[number]["id"];

export function isImportSource(value: string): value is ImportSourceId {
  return IMPORT_SOURCES.some((s) => s.id === value);
}

export function importSourceLabel(id: ImportSourceId): string {
  return IMPORT_SOURCES.find((s) => s.id === id)?.label ?? "Somewhere else";
}

/**
 * `subscribers.source` for an imported row: a machine tag of the schema's
 * "shopify_import" shape. "Somewhere else" is plain "import", which the
 * People list already labels "Imported from another system".
 */
export function importSourceTag(id: ImportSourceId): string {
  return id === "other" ? "import" : `${id}_import`;
}

/**
 * A pre-selection for "Where is this list from?", from headers only one tool
 * writes. The client still chooses; this only saves them a click.
 */
export function guessSource(headers: readonly string[]): ImportSourceId | null {
  const keys = new Set(headers.map(headerKey));
  if (keys.has("leid") || keys.has("euid") || keys.has("memberrating") || keys.has("optintime")) {
    return "mailchimp";
  }
  if (keys.has("acceptsemailmarketing")) return "shopify";
  if (keys.has("emailmarketingconsent") || keys.has("klaviyoid")) return "klaviyo";
  if (keys.has("emailsubscriberstatus") || keys.has("email1")) return "wix";
  if (keys.has("emaildisabled")) return "substack";
  if (keys.has("contactid") && keys.has("addedtime")) return "brevo";
  if (keys.has("tier") && keys.has("status")) return "beehiiv";
  if (keys.has("subscriber")) return "mailerlite";
  return null;
}

// ── Consent ──────────────────────────────────────────────────────

/** The sentence the client agrees to before an import runs. Stored verbatim. */
export function attestationText(workspaceName: string): string {
  return `Everyone in this file agreed to receive marketing emails from ${workspaceName}, and I can show how and when they agreed if asked.`;
}

/**
 * `subscribers.consent_source` for one imported row: which tool, which file,
 * the opt-in date exactly as the file had it, and who vouched for it when.
 *
 * It says plainly when the file had no readable date, because then
 * `consent_at` is the moment of the attestation, not of the opt-in, and the
 * one column whose job is to say what we can prove must not imply otherwise.
 */
export function importConsentEvidence(i: {
  sourceLabel: string;
  fileName: string;
  attestedBy: string;
  attestedAt: Date;
  optInRaw: string | null;
  optInAt: Date | null;
}): string {
  const file = i.fileName.replace(/[\u0000-\u001f\u007f"]/g, "").slice(0, 80);
  const date = i.optInRaw
    ? i.optInAt
      ? `Opt-in date in the file: ${i.optInRaw}.`
      : `Opt-in date in the file: ${i.optInRaw} (not readable, so the consent date is when this was attested).`
    : "No opt-in date in the file, so the consent date is when this was attested.";
  return `Imported from ${i.sourceLabel}, file "${file}". ${date} Consent attested by ${i.attestedBy}, ${formatDateTime(i.attestedAt)}.`;
}

// ── Allowance ────────────────────────────────────────────────────

/**
 * Why this import may not run, or null if it may.
 *
 * Enforced by the server on both the preview and the confirm, against counts
 * it read itself. The order is the order a person can act on: the plan, then
 * whether there is anything to do, then the plan's size, then the beta cap.
 *
 * On a trial or the beta the cap is where SENDING stops (lib/trial.ts blocks at the
 * subscriber limit, not past it), so an import that reaches it is refused:
 * importing a list you then cannot mail is no use to anyone.
 */
export function importRefusal(i: {
  plan: PlanState;
  /** The trial's time has run out. */
  trialEnded: boolean;
  subscribedNow: number;
  newCount: number;
  /**
   * People the client imported THEMSELVES in the last 24 hours. The beta cap
   * is on these plus this file: per file alone, five files of a thousand went
   * through in a day without anybody at Postbox seeing them (review, 28 Nov
   * 2026). An operator's imports are not counted, and an operator is not held
   * to the cap.
   */
  selfServeImportedToday: number;
  /** A Postbox operator inside the workspace, who has seen the file. */
  asOperator: boolean;
  contactEmail: string;
}): string | null {
  const plan = isUnpaid(i.plan) ? null : PLANS.find((p) => p.id === i.plan) ?? null;
  if (plan && plan.limits.subscribers === 0) {
    return "Newsletters are not part of your plan, so there is nowhere to import a list to. Upgrade to Growth to bring it across.";
  }
  if (i.plan === "trial" && i.trialEnded) {
    return "Your free trial has ended. Choose a plan, then import your list.";
  }
  if (i.newCount === 0) {
    return "There is nobody new to import from this file.";
  }
  const total = i.subscribedNow + i.newCount;
  const n = (x: number) => x.toLocaleString("en-GB");
  if (i.plan === "trial" && total >= TRIAL_LIMITS.subscribers) {
    return `This file would bring you to ${n(total)} subscribers, and the free trial stops sending newsletters at ${n(TRIAL_LIMITS.subscribers)}. Nobody has been imported. Choose a plan, or email ${i.contactEmail} about a longer trial.`;
  }
  if (i.plan === "beta" && total >= BETA_LIMITS.subscribers) {
    return `This file would bring you to ${n(total)} subscribers, and beta testing stops sending newsletters at ${n(BETA_LIMITS.subscribers)}. Nobody has been imported. Choose a plan, or email ${i.contactEmail}.`;
  }
  if (plan && total > plan.limits.subscribers) {
    return `Your ${plan.name} plan covers up to ${n(plan.limits.subscribers)} subscribers, and this file would bring you to ${n(total)}. Nobody has been imported. Upgrade your plan, or email ${i.contactEmail}.`;
  }
  // Last, so a plan that cannot hold the list says so first: that is the
  // limit the person can do something about on their own.
  if (!i.asOperator && i.selfServeImportedToday + i.newCount > SELF_SERVE_IMPORT_MAX) {
    if (i.selfServeImportedToday > 0) {
      return `You have imported ${n(i.selfServeImportedToday)} people in the last day, and this file would bring that to ${n(i.selfServeImportedToday + i.newCount)}. During the beta we import more than ${n(SELF_SERVE_IMPORT_MAX)} new people a day with you. Nobody has been imported. Email ${i.contactEmail} and we will do it together.`;
    }
    return `During the beta we import lists of more than ${n(SELF_SERVE_IMPORT_MAX)} new people with you. Nobody has been imported. Email ${i.contactEmail} and we will do it together.`;
  }
  return null;
}

// ── What the browser is shown ────────────────────────────────────

/** The preview the route returns and the import page renders. */
export type ImportPreview = {
  fileName: string;
  /** SHA-256 of the bytes, hex. The confirm must send the same file. */
  fileSha256: string;
  encoding: CsvEncoding;
  delimiter: CsvDelimiter;
  hasHeader: boolean;
  headers: string[];
  /** The first data row's value per column, to show beside each header. */
  example: string[];
  mapping: ColumnMapping;
  detectedSource: ImportSourceId | null;
  rowsInFile: number;
  counts: ImportCounts;
  samples: { class: RowClass; row: number; email: string; name: string | null; reason: string | null }[];
  /** Of the new rows, how many carry an opt-in date we could read. */
  newWithOptInDate: number;
  unterminatedQuote: boolean;
  /** importRefusal's sentence, or null when Import may be pressed. */
  refusal: string | null;
  /** The sentence the checkbox shows, with the workspace's name in it. */
  attestation: string;
};

/** The confirm's answer. */
export type ImportResult = {
  imported: number;
  counts: ImportCounts;
};

// ── Check-ins ────────────────────────────────────────────────────

/**
 * An import goes into a holding table first (subscriber_import_rows), and is
 * counted twice before it is allowed to stand (Jordan, 30 Nov 2026: "they
 * send a hundred, we first count 100, then compare, and if it all counts,
 * then we put it through").
 *
 * These decide whether the numbers agree; lib/subscriber-import-store.ts
 * reads them from the tables and acts on the answer. A reason is written to
 * the batch for the console, so it names both numbers.
 */
export type CheckIn = { ok: true } | { ok: false; reason: string };

/**
 * Check-in 1, before anything reaches subscribers: every person the preview
 * approved is in the holding table, once.
 *
 * `approved` is the preview's count of new people, `toStage` the rows the
 * write was handed, `staged` what the holding table holds for the batch when
 * counted back. All three must agree.
 */
export function stagingCheckIn(n: { approved: number; toStage: number; staged: number }): CheckIn {
  if (n.toStage !== n.approved) {
    return { ok: false, reason: `staging: ${n.toStage} rows to write for ${n.approved} approved` };
  }
  if (n.staged !== n.approved) {
    return { ok: false, reason: `staging: counted ${n.staged} held for ${n.approved} approved` };
  }
  return { ok: true };
}

/**
 * Check-in 2, after the move into subscribers.
 *
 * - `inserted`: what the move reported adding.
 * - `linked`: subscribers carrying this batch's id, counted back. Must equal
 *   `inserted`.
 * - `accounted`: held people now either a subscriber (added by this batch, or
 *   already there) or suppressed. Must equal `staged`: somebody who is in
 *   neither place went missing in the move.
 *
 * `inserted` below `staged` is NOT a failure on its own. Between the preview
 * and the write a person can sign up through the form or unsubscribe, and the
 * move leaves them alone on purpose; they are counted in `accounted` instead.
 */
export function promotionCheckIn(n: {
  staged: number;
  inserted: number;
  linked: number;
  accounted: number;
}): CheckIn {
  if (n.inserted > n.staged) {
    return { ok: false, reason: `move: added ${n.inserted} from ${n.staged} held` };
  }
  if (n.linked !== n.inserted) {
    return { ok: false, reason: `move: reported ${n.inserted} added, counted ${n.linked}` };
  }
  if (n.accounted !== n.staged) {
    return { ok: false, reason: `move: ${n.accounted} of ${n.staged} held accounted for` };
  }
  return { ok: true };
}

/** What the client is told when a check-in stops an import. */
export function checkInFailedMessage(contactEmail: string): string {
  return `We counted your list before adding it and the numbers did not match, so nobody was added and nothing has changed. Try again, or email ${contactEmail} and we will import it with you.`;
}
