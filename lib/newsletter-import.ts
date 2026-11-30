import { parseCsv } from "./csv";
import { CAMPAIGN_BODY_MAX, CAMPAIGN_PREHEADER_MAX, CAMPAIGN_SUBJECT_MAX } from "./newsletter";

/**
 * Bringing a client's PAST newsletters across from the tool they used before
 * (30 Nov 2026) — the pure half. The IO is lib/newsletter-import-store.ts
 * and lib/mailchimp-import.ts; the routes are under app/api/campaigns/import.
 *
 * Jordan's calls: past issues appear in the Newsletters rail marked
 * "Imported", readable and duplicable but never sendable (campaign status
 * "imported"); first from Substack, Mailchimp and Beehiiv.
 *
 * How each tool gives them up (docs/NEWSLETTER-IMPORT.md):
 * - Substack: its export ZIP holds posts.csv (one row per post) and
 *   posts/<post_id>.html. Read in the BROWSER (lib/zip-browser.ts), because
 *   the same ZIP carries the subscriber list and is often over the 4 MB a
 *   request may be; only the posts are sent, a batch at a time.
 * - Beehiiv: its posts export is metadata only, no content. Each post's
 *   "Download HTML" file is uploaded instead, which also serves any other
 *   tool ("html").
 * - Mailchimp: no export of past campaigns at all. The client pastes an API
 *   key; the server lists their sent campaigns and reads each one's text.
 *   The key is used for that request and never stored.
 *
 * A Postbox body is plain text: paragraphs, with bare URLs turned into links
 * when rendered (lib/newsletter.ts). So every imported issue is converted to
 * that, and pictures and formatting do not come across. That is the price of
 * an issue that can be duplicated and edited like any other.
 */

export const NEWSLETTER_IMPORT_SOURCES = ["substack", "mailchimp", "html"] as const;
export type NewsletterImportSource = (typeof NEWSLETTER_IMPORT_SOURCES)[number];

export function isNewsletterImportSource(v: unknown): v is NewsletterImportSource {
  return (NEWSLETTER_IMPORT_SOURCES as readonly unknown[]).includes(v);
}

export const NEWSLETTER_IMPORT_SOURCE_LABEL: Record<NewsletterImportSource, string> = {
  substack: "Substack",
  mailchimp: "Mailchimp",
  html: "HTML files",
};

/** Issues per request. Each is one row and one conversion. */
export const ISSUES_PER_BATCH = 20;
/** The most HTML one issue may carry to the server. */
export const ISSUE_HTML_MAX = 1024 * 1024;
/** What one inflated file from a Substack ZIP may be, in the browser. */
export const ISSUE_FILE_MAX = 4 * 1024 * 1024;

// ── HTML to a Postbox body ───────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  pound: "£",
  euro: "€",
  times: "×",
  deg: "°",
  zwj: "",
  zwnj: "",
  shy: "",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return "";
      return String.fromCodePoint(n);
    }
    const named = NAMED_ENTITIES[code.toLowerCase()];
    return named ?? whole;
  });
}

/** Whole elements that hold nothing a reader sees. */
const DROP_ELEMENTS = /<(script|style|head|noscript|template|svg|iframe|object|title)\b[\s\S]*?<\/\1\s*>/gi;

/**
 * Elements, by class, that are the old tool's furniture rather than the
 * issue: Substack's subscribe and share widgets and buttons, Beehiiv's and
 * Mailchimp's footers. Their text ("Subscribe now", "Share") would otherwise
 * land in the middle of the body.
 */
const FURNITURE_CLASS =
  /\b(subscription-widget[\w-]*|subscribe-widget|button-wrapper|share-dialog|post-ufi|footer[\w-]*|mcnFollow\w*|unsubscribe\w*|social[\w-]*)\b/i;

const VOID = new Set(["br", "img", "hr", "input", "meta", "link", "source", "wbr", "col", "area", "base", "embed", "track"]);
const BLOCK = new Set([
  "p", "div", "section", "article", "header", "footer", "main", "aside", "nav",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "figure", "figcaption",
  "table", "thead", "tbody", "tr", "ul", "ol", "dl", "dt", "dd", "hr", "center", "address",
]);

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  if (!m) return null;
  return decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
}

/**
 * An issue's HTML as a Postbox body: paragraphs separated by a blank line,
 * line breaks kept, list items as "- " (or "1. " in a numbered list), and a
 * link's address in brackets after its words, so the rendered email links it
 * (bare URLs are linked when a body is rendered). Pictures are dropped; a
 * caption stays as its own paragraph.
 *
 * Not an HTML parser, and does not need to be: the output is plain text that
 * is escaped again when rendered, so the worst a malformed input can do is
 * read oddly. Nothing from the input is ever emitted as markup.
 */
export function htmlToNewsletterText(html: string): string {
  let src = html.replace(/<!--[\s\S]*?-->/g, "").replace(DROP_ELEMENTS, "");
  // Only what is inside <body>, when there is one.
  const body = /<body\b[^>]*>([\s\S]*?)(<\/body\s*>|$)/i.exec(src);
  if (body) src = body[1]!;

  const out: string[] = [];
  const lists: { ordered: boolean; n: number }[] = [];
  const links: { href: string | null; at: number }[] = [];
  let skip: { tag: string; depth: number } | null = null;

  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const text = (t: string) => {
    if (skip) return;
    const decoded = decodeEntities(t.replace(/\s+/g, " "));
    if (decoded) out.push(decoded);
  };
  const breakBlock = () => {
    if (!skip) out.push("\n\n");
  };

  while ((m = tagRe.exec(src))) {
    text(src.slice(last, m.index));
    last = tagRe.lastIndex;
    const closing = m[1] === "/";
    const tag = m[2]!.toLowerCase();
    const attrs = m[3] ?? "";
    const selfClosing = m[4] === "/" || VOID.has(tag);

    if (skip) {
      if (tag === skip.tag && !selfClosing) skip.depth += closing ? -1 : 1;
      if (skip.depth === 0) skip = null;
      continue;
    }
    if (!closing && !selfClosing && FURNITURE_CLASS.test(attr(attrs, "class") ?? "")) {
      skip = { tag, depth: 1 };
      continue;
    }

    if (tag === "br") {
      out.push("\n");
    } else if (tag === "ul" || tag === "ol") {
      if (closing) lists.pop();
      else lists.push({ ordered: tag === "ol", n: 0 });
      breakBlock();
    } else if (tag === "li") {
      if (!closing) {
        const list = lists[lists.length - 1];
        out.push("\n");
        if (list?.ordered) out.push(`${++list.n}. `);
        else out.push("- ");
      }
    } else if (tag === "a") {
      if (!closing) {
        links.push({ href: attr(attrs, "href"), at: out.length });
      } else {
        const link = links.pop();
        if (link?.href && /^https?:\/\//i.test(link.href)) {
          const words = out.slice(link.at).join("").trim();
          const bare = (u: string) => u.replace(/^https?:\/\//i, "").replace(/\/$/, "");
          if (words && bare(words) !== bare(link.href)) out.push(` (${link.href})`);
          else if (!words) out.push(link.href);
        }
      }
    } else if (tag === "td" || tag === "th") {
      if (closing) out.push(" ");
    } else if (BLOCK.has(tag)) {
      breakBlock();
    }
  }
  text(src.slice(last));

  return out
    .join("")
    .split(/\n{2,}/)
    .map((block) =>
      block
        .split("\n")
        .map((line) => line.replace(/[ \t ]+/g, " ").trim())
        .filter((line, i, all) => line !== "" || (i > 0 && i < all.length - 1))
        .join("\n")
        .trim(),
    )
    .filter((block) => block !== "" && !/^[-–—_=*·•\s]+$/.test(block))
    .join("\n\n");
}

// ── Mailchimp's own plain text ───────────────────────────────────

/** Lines from where a Mailchimp footer starts. */
const MAILCHIMP_FOOTER =
  /^(copyright\b|©|\(c\)|our mailing address is|want to change how you receive|you are receiving this|you received this|why did i get this|unsubscribe from this list|update subscription preferences)/i;

/**
 * Mailchimp's plain-text version of a campaign, as a Postbox body. Its
 * first-name tag becomes Postbox's {first_name}, so a duplicated issue still
 * greets people by name. A line carrying one of Mailchimp's own links in
 * brackets ("View this email in your browser (*|ARCHIVE|*)", the unsubscribe
 * and forward lines) or nothing but merge tags goes entirely; other tags are
 * removed from the line they are in. Ruled separators and "** " heading marks
 * are dropped, and the footer is cut from where it starts in the last part of
 * the issue.
 */
export function mailchimpTextToNewsletterText(plain: string): string {
  const lines = plain.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (const raw of lines) {
    const named = raw.replace(/\*\|FNAME\|\*/gi, "{first_name}");
    const systemLink = /\(\s*\*\|[^|]*\|\*\s*\)/.test(named);
    const onlyTags = /\*\|/.test(named) && named.replace(/\*\|[^|]*\|\*/g, "").trim() === "";
    if (systemLink || onlyTags) continue;
    const line = named.replace(/\*\|[^|]*\|\*/g, "").replace(/^\*\*\s+/, "").trimEnd();
    if (/^\s*[-=_*]{5,}\s*$/.test(line)) {
      kept.push("");
      continue;
    }
    kept.push(line);
  }
  const from = Math.floor(kept.length * 0.6);
  const footerAt = kept.findIndex((l, i) => i >= from && MAILCHIMP_FOOTER.test(l.trim()));
  const body = footerAt >= 0 ? kept.slice(0, footerAt) : kept;
  return body
    .join("\n")
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .join("\n\n");
}

// ── Substack's posts.csv ─────────────────────────────────────────

export type SubstackPost = {
  /** "123456.my-first-post": also the HTML file's name in posts/. */
  postId: string;
  title: string;
  subtitle: string | null;
  /** ISO. When it was emailed, else when it was published. */
  sentAt: string | null;
  htmlPath: string;
};

/**
 * The published posts in a Substack export's posts.csv, newest first.
 * Columns are found by name (post_id, post_date, is_published,
 * email_sent_at, title, subtitle), so a column Substack adds or reorders
 * changes nothing. Drafts are left out. Null when the file has no post_id or
 * title column: not the file we think it is.
 */
export function readSubstackPosts(csvText: string): SubstackPost[] | null {
  const { rows } = parseCsv(csvText, { maxRows: 20_000 });
  const header = rows[0]?.map((h) => h.trim().toLowerCase());
  if (!header) return null;
  const col = (name: string) => header.indexOf(name);
  const id = col("post_id");
  const title = col("title");
  if (id < 0 || title < 0) return null;
  const published = col("is_published");
  const emailed = col("email_sent_at");
  const posted = col("post_date");
  const subtitle = col("subtitle");

  const posts: SubstackPost[] = [];
  for (const row of rows.slice(1)) {
    const postId = (row[id] ?? "").trim();
    if (!postId || /[\\/]|\.\./.test(postId)) continue;
    if (published >= 0 && (row[published] ?? "").trim().toLowerCase() !== "true") continue;
    const when = parseIssueDate(row[emailed] ?? "") ?? parseIssueDate(row[posted] ?? "");
    posts.push({
      postId,
      title: (row[title] ?? "").trim(),
      subtitle: subtitle >= 0 ? (row[subtitle] ?? "").trim() || null : null,
      sentAt: when ? when.toISOString() : null,
      htmlPath: `posts/${postId}.html`,
    });
  }
  return posts.sort((a, b) => (b.sentAt ?? "").localeCompare(a.sentAt ?? ""));
}

// ── An uploaded HTML file ────────────────────────────────────────

/**
 * The title and date of an issue saved as an HTML file (Beehiiv's "Download
 * HTML", or a page saved from any archive). Title from the page's <title>,
 * else its first heading, else the file name. Date from the usual published
 * markers when present; otherwise none, and the rail says "Sent before
 * Postbox" without a date rather than inventing one.
 */
export function readHtmlIssue(fileName: string, html: string): { title: string; sentAt: string | null } {
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1];
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(html)?.[1];
  const clean = (s: string | undefined) =>
    s ? decodeEntities(s.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim() : "";
  const title =
    clean(titleTag) || clean(heading) || fileName.replace(/\.html?$/i, "").replace(/[-_]+/g, " ").trim();

  const meta =
    /<meta\b[^>]*(?:property|name|itemprop)\s*=\s*["'](?:article:published_time|datePublished|date|pubdate)["'][^>]*>/i.exec(html)?.[0];
  const timeTag = /<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  const raw = (meta && attr(meta, "content")) || timeTag || "";
  const when = parseIssueDate(raw);
  return { title, sentAt: when ? when.toISOString() : null };
}

// ── Dates ────────────────────────────────────────────────────────

/** The earliest issue date believed: before this it is a placeholder. */
const EARLIEST_ISSUE = Date.UTC(1995, 0, 1);

/** An ISO-ish date from an export, or null. Never a future date. */
export function parseIssueDate(raw: string, now = new Date()): Date | null {
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const d = new Date(s.includes("T") || s.length === 10 ? s : s.replace(" ", "T"));
  const t = d.getTime();
  if (!Number.isFinite(t) || t < EARLIEST_ISSUE || t > now.getTime() + 24 * 3600_000) return null;
  return d;
}

// ── What the server accepts ──────────────────────────────────────

/** One issue as the browser sends it. */
export type IssueInput = {
  sourceId: string;
  title: string;
  subtitle?: string | null;
  sentAt?: string | null;
  html?: string;
};

/** One issue ready to be a campaign row. */
export type NormalisedIssue = {
  sourceId: string;
  subject: string;
  preheader: string | null;
  body: string;
  sentAt: Date | null;
};

export type IssueVerdict = { ok: NormalisedIssue } | { skip: "empty" | "invalid"; sourceId: string };

/**
 * Everything the browser sent, checked. A field of the wrong type or length
 * is "invalid"; an issue with no words once converted (a podcast episode, an
 * image-only post) is "empty". Neither is written, and both are counted, so
 * the client is told what happened to every issue they sent.
 */
export function normaliseIssue(raw: unknown, convert: (html: string) => string = htmlToNewsletterText): IssueVerdict {
  const r = (raw ?? {}) as Record<string, unknown>;
  const sourceId = typeof r.sourceId === "string" ? r.sourceId.trim() : "";
  if (!sourceId || sourceId.length > 200) return { skip: "invalid", sourceId: sourceId.slice(0, 200) };
  if (typeof r.title !== "string") return { skip: "invalid", sourceId };
  if (r.html !== undefined && (typeof r.html !== "string" || r.html.length > ISSUE_HTML_MAX)) {
    return { skip: "invalid", sourceId };
  }
  const body = convert(typeof r.html === "string" ? r.html : "").slice(0, CAMPAIGN_BODY_MAX).trim();
  return finishIssue({
    sourceId,
    title: r.title,
    subtitle: typeof r.subtitle === "string" ? r.subtitle : null,
    sentAt: typeof r.sentAt === "string" ? r.sentAt : null,
    body,
  });
}

/** The shared end of every source: subject, preheader, date, body. */
export function finishIssue(i: {
  sourceId: string;
  title: string;
  subtitle: string | null;
  sentAt: string | null;
  body: string;
}): IssueVerdict {
  const body = i.body.slice(0, CAMPAIGN_BODY_MAX).trim();
  if (!body) return { skip: "empty", sourceId: i.sourceId };
  const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
  const subject = oneLine(i.title).slice(0, CAMPAIGN_SUBJECT_MAX) || oneLine(body.split("\n")[0]!).slice(0, CAMPAIGN_SUBJECT_MAX);
  const preheader = i.subtitle ? oneLine(i.subtitle).slice(0, CAMPAIGN_PREHEADER_MAX) || null : null;
  return {
    ok: {
      sourceId: i.sourceId,
      subject,
      preheader,
      body,
      sentAt: i.sentAt ? parseIssueDate(i.sentAt) : null,
    },
  };
}

// ── What the client is told ──────────────────────────────────────

export type IssueBatchResult = {
  /** Written now. */
  imported: number;
  /** Already here from an earlier import: left as they are. */
  alreadyHere: number;
  /** Had no words once converted. */
  empty: number;
  /** Not usable as sent. */
  invalid: number;
};

/**
 * The batch's count check (the same principle as the subscriber import's,
 * Jordan 30 Nov 2026): every issue sent is accounted for exactly once.
 */
export function issueBatchAddsUp(sent: number, r: IssueBatchResult): boolean {
  return r.imported + r.alreadyHere + r.empty + r.invalid === sent && Object.values(r).every((n) => n >= 0);
}

export function describeIssueImport(r: IssueBatchResult): string {
  const parts = [`${r.imported.toLocaleString("en-GB")} imported`];
  if (r.alreadyHere) parts.push(`${r.alreadyHere.toLocaleString("en-GB")} already here`);
  if (r.empty) parts.push(`${r.empty.toLocaleString("en-GB")} with no text to bring across`);
  if (r.invalid) parts.push(`${r.invalid.toLocaleString("en-GB")} we could not read`);
  return parts.join(", ") + ".";
}

// ── Mailchimp keys ───────────────────────────────────────────────

/**
 * The data centre in a Mailchimp API key ("…-us21" → "us21"), or null when
 * it is not shaped like one. The request goes to https://<dc>.api.mailchimp.com,
 * so this is also what stops a pasted value from choosing the host: only a
 * short letters-and-digits suffix gets through.
 */
export function mailchimpDataCentre(apiKey: string): string | null {
  const m = /^[0-9a-f]{32}-([a-z]{2,4}[0-9]{1,3})$/.exec(apiKey.trim());
  return m ? m[1]! : null;
}
