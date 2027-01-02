import { after } from "next/server";
import { json } from "@/lib/http";
import { incomingFiles, wordsOrFiles } from "@/lib/attachments";
import { copyEmailFiles } from "@/lib/attachment-store";
import { verifySvixSignature } from "@/lib/svix";
import { tokensEqual } from "@/lib/tokens";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { workspaceForInboundAddress } from "@/lib/inbound-address";
import {
  getWorkspaceById,
  getTicket,
  createTicket,
  addMessage,
  upsertContact,
  backfillOutboundMessageId,
  messageIdExists,
  findTicketByReferencedMessageIds,
} from "@/lib/data";
import { notifyWorkspace } from "@/lib/notify";
import { maybeSendAutoReply } from "@/lib/auto-reply-send";
import { EMAIL_FROM_ADDRESS } from "@/lib/config";
import {
  classifyInbound,
  parseTicketRefFromAddress,
  previewText,
  stripQuotedReply,
  unwrapHardWrappedText,
} from "@/lib/tickets";
import { customerForNewConversation, parseAddressList } from "@/lib/inbound-sender";
import { isSelfAddress } from "@/lib/auto-reply-guards";
import { SENT_FROM_HEADER } from "@/lib/sender";
import { db } from "@/db";
import { tickets, type Ticket, type Workspace } from "@/db/schema";
import { eq } from "drizzle-orm";

/**
 * POST /api/inbound — Resend inbound-email webhook.
 *
 * Two cases, decided by the recipient address:
 *   • ticket+TKT-<id>@inbound…  → append an inbound message to that thread.
 *   • <workspace>@inbound…      → open a NEW ticket (source email/order).
 *
 * Order detection: subject/body is scanned for ORD-\d+ or #\d{3,}; a match
 * makes the ticket source="order" (higher priority) with the order id stored.
 *
 * The customer on a new ticket is the From address, unless the From is a
 * website builder's notification sender with a single Reply-To, in which
 * case it is that Reply-To (lib/inbound-sender.ts, 28 Nov 2026).
 */
export async function POST(req: Request) {
  // Authenticate the caller. Two accepted proofs, in preference order:
  //  1. Resend's Svix signature (RESEND_WEBHOOK_SIGNING_SECRET) — cryptographic,
  //     immune to URL copy/paste accidents. Needs the RAW request body.
  //  2. Shared secret in an x-webhook-secret HEADER (INBOUND_WEBHOOK_SECRET)
  //     — kept for manual testing. Placeholder value disables checks (dev).
  //     The ?secret= query form was retired on 13 Oct 2026: a query string
  //     lands in access logs, proxy logs and Referer headers, which is the
  //     one place a credential that can post mail into any workspace must
  //     not be. Production has had the signature configured since July, so
  //     every Resend delivery is authorised by (1) whatever its URL says.
  const raw = await req.text();

  const signingSecret = process.env.RESEND_WEBHOOK_SIGNING_SECRET;
  const sharedSecret = process.env.INBOUND_WEBHOOK_SECRET;
  const sharedEnabled = !!sharedSecret && sharedSecret !== "dev-secret-change-me";

  // FAIL CLOSED. This previously read `if (signingSecret || sharedEnabled)`,
  // so with neither configured the check was skipped entirely and the webhook
  // was world-writable — anyone could POST a fabricated inbound email into any
  // workspace. It failed OPEN, and silently: nothing logged, and the build was
  // perfectly happy. A missing secret is a deployment fault, not permission to
  // accept everything.
  if (!signingSecret && !sharedEnabled) {
    console.error(
      "[inbound] No verification configured — set RESEND_WEBHOOK_SIGNING_SECRET " +
        "or INBOUND_WEBHOOK_SECRET. Refusing all inbound mail until then.",
    );
    return json({ error: "Inbound not configured." }, { status: 503 });
  }

  // Constant-time, like every other secret the product verifies; a short-
  // circuiting compare leaks how many leading bytes matched, and this
  // endpoint is public with unlimited attempts.
  const provided = req.headers.get("x-webhook-secret");
  const sharedOk =
    sharedEnabled && provided !== null && tokensEqual(provided, sharedSecret);
  const svixOk =
    !!signingSecret && verifySvixSignature(raw, req.headers, signingSecret);
  if (!sharedOk && !svixOk) {
    return json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Resend wraps events as { type, data: {...} }; inbound test posts may be flat.
  let data = (payload.data as Record<string, unknown>) ?? payload;

  // Idempotency: webhook deliveries are retried on timeout even after we
  // processed them. The check is per WORKSPACE, at the point each one is
  // written to below — not here, once, across the platform. A global check
  // dropped an email CC'd to two clients for whichever came second
  // (AUDIT-REPORT.md, 21 Nov 2026). The cost is that a retried delivery may
  // fetch the body again before it is recognised; retries are rare.

  // Resend's email.received event carries METADATA ONLY — no body, no headers.
  // When the body is missing, fetch the full email from the Received Emails
  // API and merge it in (adds text/html and the headers record).
  let unread = false;
  let mayStillCome = false;
  if (!extractBody(data)) {
    const emailId = asString(data.email_id);
    if (emailId) {
      const full = await fetchReceivedEmail(emailId);
      /*
        ── NOTHING IS FILED WITHOUT ITS WORDS (28 Dec 2026) ──
        Until then a moment's trouble at Resend filed the enquiry as "(empty
        message)" and answered 201, so Resend never sent it again and the
        customer's words were gone from the inbox for good. Refused before
        anything is written, Resend delivers it again (its retries run from
        seconds to hours), and it arrives late but whole.

        Not for ever: once Resend's retries run out nothing would be left to
        say that anybody wrote. So one that has waited long enough is filed
        without its words.
      */
      if (full === "unavailable" && !waitedLongEnough(payload, data)) {
        return json(
          { error: "Could not read the email yet. Try again shortly." },
          { status: 503, headers: { "Retry-After": "60" } },
        );
      }
      unread = full === null || full === "unavailable";
      mayStillCome = full === "unavailable";
      if (full && full !== "unavailable") {
        const nonNull = Object.fromEntries(
          Object.entries(full).filter(([, v]) => v != null),
        );
        data = { ...data, ...nonNull };
      }
    }
  }

  // Length caps: email is attacker-controlled input; don't let one message
  // bloat the database.
  const sender = extractAddress(data.from);
  // Resend's `from` on a received email is the bare address; the display name
  // is only in the raw From header. Taken from there when `from` has none —
  // and only when the header names the SAME address, so a mismatched header
  // can never put one person's name on another's mail. Until 22 Nov 2026
  // every emailed enquiry was filed under its address.
  if (!sender.name) {
    const header = extractAddress(extractHeaderValue(data, "from"));
    if (header.name && header.email === sender.email) sender.name = header.name;
  }
  sender.name = sender.name.slice(0, 120);
  const subject = (asString(data.subject) || "(no subject)").slice(0, 200);
  const body = unwrapHardWrappedText(stripQuotedReply(extractBody(data))).slice(0, 20_000);
  // Named here and saved with the message. The files themselves are copied
  // once Resend has its answer, so a big one cannot make it give up on us.
  const files = incomingFiles(data);
  if (files.length > 0) after(() => copyEmailFiles(asString(data.email_id)));
  // One whose words could not be read is not said to have had none.
  const words = wordsOrFiles(body, unread ? [] : files);
  const recipients = normalizeRecipients(data.to);
  const messageId = extractMessageId(data);
  // Resend's received email carries `reply_to` as a list; the raw header is
  // the fallback for a payload without it. Read only for new conversations.
  const replyTo = parseAddressList(
    data.reply_to ?? data.replyTo ?? extractHeaderValue(data, "reply-to"),
  ).slice(0, 10);

  if (!sender.email) {
    return json({ error: "Missing sender" }, { status: 400 });
  }

  // Loop guard: never ingest our own outbound mail. Clients are told to
  // auto-forward their support inbox here — without this, our notification
  // and reply emails would bounce back in as new tickets, forever. What we sent
  // from a client's own address is caught below, once we know whose it is.
  if (sender.email === EMAIL_FROM_ADDRESS.toLowerCase()) {
    return json({ ok: true, ignored: true, reason: "self" });
  }

  // 1) Reply to an existing thread? The address token must match the
  // ticket's secret — ids are guessable, tokens are not.
  for (const addr of recipients) {
    const ref = parseTicketRefFromAddress(addr);
    if (ref != null) {
      const ticket = await lookupTicketAnyWorkspace(ref.id);
      if (ticket && ticket.replyToken && ref.token && tokensEqual(ref.token, ticket.replyToken)) {
        // Already threaded into this workspace: a retried delivery. Checked
        // before the rate limit so a retry does not spend the budget.
        if (messageId && (await messageIdExists(messageId, ticket.workspaceId))) {
          return json({ ok: true, duplicate: true });
        }
        const limited = await inboundLimited(ticket.workspaceId, sender.email);
        if (limited) return limited;
        // The customer's reply tells us the real Message-ID SES assigned to
        // OUR last reply (their In-Reply-To). Learn it so future replies can
        // reference the full chain.
        const inReplyTo = extractHeaderValue(data, "in-reply-to");
        if (inReplyTo) {
          await backfillOutboundMessageId(ticket.id, normalizeMsgId(inReplyTo));
        }
        await addMessage({
          workspaceId: ticket.workspaceId,
          ticketId: ticket.id,
          direction: "inbound",
          body: words,
          files,
          status: "open", // customer replied → needs attention again
          messageId,
        });
        const workspace = await getWorkspaceById(ticket.workspaceId);
        if (workspace) {
          await notifyWorkspace({ workspace, ticket, kind: "reply", body: words });
        }
        return json({ ok: true, threadedInto: ticket.id });
      }
    }
  }

  // 2) New ticket to a workspace inbound address — EVERY one addressed, not
  //    only the first. One email can be sent to two clients' Postbox
  //    addresses (CC'd, or forwarded from two shared inboxes), and each
  //    client gets their own ticket. Each is deduplicated in its own
  //    workspace, so a retry after a partial run (say a 429 on the second)
  //    files only what is still missing.
  const created: number[] = [];
  const seen = new Set<number>();
  let duplicate = false;
  let threadedInto: number | null = null;
  let ours = false;
  let firstSource: string | null = null;
  for (const addr of recipients) {
    // A workspace's own address, or hello@ for Postbox's own workspace
    // (lib/inbound-address.ts).
    const workspace = await workspaceForInboundAddress(addr);
    if (workspace && !seen.has(workspace.id)) {
      seen.add(workspace.id);
      if (messageId && (await messageIdExists(messageId, workspace.id))) {
        duplicate = true;
        continue;
      }
      if (sentForThem(workspace, data)) {
        ours = true;
        continue;
      }
      const limited = await inboundLimited(workspace.id, sender.email);
      if (limited) return limited;
      const thread = await conversationAnswered(workspace, sender.email, data);
      if (thread) {
        await addMessage({
          workspaceId: workspace.id,
          ticketId: thread.id,
          direction: "inbound",
          body: words,
          files,
          status: "open",
          messageId,
        });
        await notifyWorkspace({ workspace, ticket: thread, kind: "reply", body: words });
        threadedInto = thread.id;
        continue;
      }
      const { source, orderId } = classifyInbound(subject, body);
      // Who the conversation is with: the From, or — for a website
      // builder's form notification — the visitor in its single Reply-To
      // (lib/inbound-sender.ts, 28 Nov 2026). The rate limit above stays on
      // the From that was received, as before.
      const customer = customerForNewConversation({
        from: sender,
        replyTo,
        isOurs: (addr) => isSelfAddress(addr, workspace),
      });
      await upsertContact(
        workspace.id,
        customer.name || customer.email,
        customer.email,
      );
      const ticket = await createTicket({
        workspaceId: workspace.id,
        source,
        orderId,
        customerName: customer.name || customer.email,
        customerEmail: customer.email,
        subject: subject || previewText(body, 60),
        body: words,
        files,
        messageId,
      });
      await notifyWorkspace({ workspace, ticket, kind: "new", body: words });
      // Acknowledge the sender. The raw payload goes through so the engine can
      // read Auto-Submitted / Precedence / List-* and refuse to answer bulk or
      // automated mail — see lib/auto-reply.ts. Only NEW tickets get one:
      // replies into an existing thread never do, which is what stops two
      // autoresponders from talking to each other. An email we never read has
      // no headers to check, so it is not answered either.
      if (!unread) await maybeSendAutoReply({ workspace, ticket, inboundPayload: data });
      created.push(ticket.id);
      firstSource ??= source;
    }
  }

  if (created.length > 0) {
    return json(
      { ok: true, ticket: created[0], tickets: created, source: firstSource },
      { status: 201 },
    );
  }
  if (threadedInto !== null) return json({ ok: true, threadedInto });
  if (duplicate) return json({ ok: true, duplicate: true });
  if (ours) return json({ ok: true, ignored: true, reason: "self" });

  // 3) A reply that reached us without its per-ticket address — sent to our
  //    From (replies@) by a client that ignored Reply-To. Until 22 Nov 2026
  //    this fell through to "ignored" and the customer's reply vanished. Its
  //    In-Reply-To / References name Message-IDs the conversation holds, and
  //    only people in that conversation know them. See
  //    findTicketByReferencedMessageIds.
  const referenced = referencedMessageIds(data);
  if (referenced.length > 0) {
    const ticket = await findTicketByReferencedMessageIds(referenced);
    if (ticket) {
      if (messageId && (await messageIdExists(messageId, ticket.workspaceId))) {
        return json({ ok: true, duplicate: true });
      }
      const limited = await inboundLimited(ticket.workspaceId, sender.email);
      if (limited) return limited;
      await addMessage({
        workspaceId: ticket.workspaceId,
        ticketId: ticket.id,
        direction: "inbound",
        body: words,
        files,
        status: "open",
        messageId,
      });
      const workspace = await getWorkspaceById(ticket.workspaceId);
      if (workspace) {
        await notifyWorkspace({ workspace, ticket, kind: "reply", body: words });
      }
      return json({ ok: true, threadedInto: ticket.id });
    }
    // A reply to something, matching nothing: said out loud in the logs
    // rather than acknowledged as if it were noise. The sender is left out,
    // as in inboundLimited: it is a customer's address.
    console.warn(
      "[inbound] unrouted reply: %d referenced id(s) matched no single conversation",
      referenced.length,
    );
    return json({ ok: true, ignored: true, reason: "unrouted-reply" });
  }

  // Unread, it may be a reply whose thread only its headers name. Nothing has
  // been filed, so saying yes would lose it: let Resend's last tries run.
  if (mayStillCome) {
    console.warn("[inbound] an unread email matched no address; asked for it again");
    return json(
      { error: "Could not read the email yet. Try again later." },
      { status: 503, headers: { "Retry-After": "3600" } },
    );
  }

  // Nothing matched — acknowledge so Resend doesn't retry endlessly.
  return json({ ok: true, ignored: true });
}

// ── a workspace's own address ────────────────────────────────────

/*
  A workspace can send from its own address (1 Jan 2027, lib/sender.ts), and
  that address may well be one it forwards here. So two things that only ever
  came back to replies@ can now arrive as if they were new enquiries.
*/

/**
 * Something we sent for them, come back: the welcome email to an owner who
 * signed up to their own newsletter, say. They write in from that address too,
 * so it is our own mark on it that says so.
 */
function sentForThem(workspace: Workspace, data: Record<string, unknown>): boolean {
  const from = extractHeaderValue(data, SENT_FROM_HEADER.toLowerCase());
  return from !== "" && from === workspace.senderEmail;
}

/**
 * The conversation this answers, for a customer whose mail app replied to the
 * From address instead of the Reply-To. Without it each answer would open a
 * conversation of its own, and be acknowledged as if it were a first message.
 *
 * Only the same customer, in the same workspace, and not one in the trash,
 * where nobody would see it. Anything less certain is filed as new.
 */
async function conversationAnswered(
  workspace: Workspace,
  from: string,
  data: Record<string, unknown>,
): Promise<Ticket | null> {
  const ticket = await findTicketByReferencedMessageIds(referencedMessageIds(data), workspace.id);
  return ticket?.customerEmail.toLowerCase() === from && ticket.deletedAt === null ? ticket : null;
}

// ── rate limit ───────────────────────────────────────────────────

/**
 * Two durable buckets, the same pair the form route uses, checked at the point
 * a message is about to be written. Every accepted message here writes a row,
 * sends the workspace a notification and may send the customer an auto-reply,
 * and until 11 Nov 2026 nothing bounded how often.
 *
 * The workspace bucket is the real bound: it stops a flood at one client from
 * spending the shared mail allowance. The sender bucket is the cheap one that
 * catches a single runaway mailbox first; a From address is forgeable, so it
 * cannot be the only one.
 *
 * There is no IP bucket because every delivery comes from Resend.
 *
 * A refusal is a 429 with Retry-After, never a 200. Resend redelivers a
 * webhook that was not acknowledged, so a real customer's email caught by this
 * arrives late; answering 200 would drop it for good.
 *
 * Returns the response to send, or null to carry on.
 */
const INBOUND_PER_SENDER = { max: 10, windowMs: 60_000 };

async function inboundLimited(
  workspaceId: number,
  senderEmail: string,
): Promise<Response | null> {
  const buckets: Array<[string, { max: number; windowMs: number } | undefined]> = [
    [`inbound:ws:${workspaceId}`, undefined],
    // Capped: the address is the sender's to choose and this is a key.
    [`inbound:from:${workspaceId}:${senderEmail.slice(0, 254)}`, INBOUND_PER_SENDER],
  ];
  for (const [bucket, opts] of buckets) {
    const limit = opts
      ? await rateLimitDurable(bucket, opts)
      : await rateLimitDurable(bucket);
    if (!limit.ok) {
      // Logged with the workspace so the operator can see WHOSE inbox is being
      // throttled. The sender is left out: it is a customer's address.
      console.warn(
        "[inbound] rate limited: workspace %d, bucket %s",
        workspaceId,
        bucket.startsWith("inbound:ws:") ? "workspace" : "sender",
      );
      return json(
        { error: "Too many messages. Try again shortly." },
        {
          status: 429,
          headers: { "Retry-After": String(limit.retryAfterSeconds) },
        },
      );
    }
  }
  return null;
}

// ── auth helpers ─────────────────────────────────────────────────

// verifySvixSignature moved to lib/svix.ts — a second Resend webhook needed it,
// and two copies of a signature verifier is how one of them quietly weakens.

/**
 * True once an email has been refused for so long that Resend may not offer it
 * again. Its last tries come about 2.5, 7.5, 17.5 and 27.5 hours after the
 * first, so six hours files it at 7.5, with two more behind that one.
 *
 * With no readable time on it, false: the retries are there to be used.
 */
function waitedLongEnough(
  payload: Record<string, unknown>,
  data: Record<string, unknown>,
): boolean {
  const announced = Date.parse(asString(payload.created_at) || asString(data.created_at));
  return Date.now() - announced > WAIT_FOR_WORDS_MS;
}

const WAIT_FOR_WORDS_MS = 6 * 60 * 60_000;

/**
 * Fetch the full received email (text/html body + headers) from Resend —
 * the webhook event itself only carries metadata.
 *
 * "unavailable" means asking again later could work: no answer, a rate limit,
 * a server error, or a key Resend refuses, which somebody will put right.
 *
 * Null means it never will (no key on this machine, or Resend has no such
 * email), so the ticket is still created, with an empty-body marker: a
 * customer wrote, and that is worth knowing even without the words.
 */
async function fetchReceivedEmail(
  emailId: string,
): Promise<Record<string, unknown> | "unavailable" | null> {
  const key = process.env.RESEND_API_KEY;
  if (!key || key === "re_placeholder") return null;
  try {
    const res = await fetch(
      // Pictures inside the email as references. Written out in full, which is
      // how Resend sends them otherwise, a few photos are too slow to read.
      `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}?html_format=cid`,
      {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(RECEIVED_EMAIL_TIMEOUT_MS),
      },
    );
    if (!res.ok) {
      console.error("[inbound] fetch received email failed:", res.status);
      if (RETRY_LATER.has(res.status) || res.status >= 500) return "unavailable";
      // Resend answers 400, not 401, to a wrong key when asked for an email.
      if (res.status === 400 && /api key/i.test(await res.text())) return "unavailable";
      return null;
    }
    return (await res.json()) as Record<string, unknown>;
  } catch (err) {
    console.error("[inbound] fetch received email error:", err);
    return "unavailable";
  }
}

/** Shorter than the time Resend waits for this webhook to answer. */
const RECEIVED_EMAIL_TIMEOUT_MS = 8_000;

/** Statuses under 500 that are about us or the moment, not about the email. */
const RETRY_LATER = new Set([401, 403, 408, 429]);

// ── parsing helpers ──────────────────────────────────────────────

async function lookupTicketAnyWorkspace(id: number) {
  // Reply addresses embed the ticket id directly, so the workspace is implied
  // by the ticket. Still verify the ticket exists before appending.
  const rows = await db.select().from(tickets).where(eq(tickets.id, id)).limit(1);
  const t = rows[0];
  if (!t) return null;
  // Reuse the scoped getter to keep a single source of truth.
  return getTicket(t.workspaceId, id);
}

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/**
 * Read a header from the webhook payload, tolerating the shapes providers
 * use: a headers list (array of {name,value}) or a plain record.
 */
function extractHeaderValue(
  data: Record<string, unknown>,
  name: string,
): string {
  if (Array.isArray(data.headers)) {
    for (const h of data.headers as Array<Record<string, unknown>>) {
      if (asString(h?.name).toLowerCase() === name) return asString(h?.value);
    }
  } else if (data.headers && typeof data.headers === "object") {
    const rec = data.headers as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (key.toLowerCase() === name) return asString(rec[key]);
    }
  }
  return "";
}

/**
 * The Message-IDs a reply points back at: In-Reply-To first, then each
 * References entry, normalised and de-duplicated. Capped, because the header
 * is the sender's to write and becomes a query.
 */
function referencedMessageIds(data: Record<string, unknown>): string[] {
  const raw = [
    extractHeaderValue(data, "in-reply-to"),
    extractHeaderValue(data, "references"),
  ].join(" ");
  const ids = (raw.match(/<[^<>\s]+>/g) ?? []).map((id) => normalizeMsgId(id));
  return [...new Set(ids)].slice(0, 20);
}

/** Ensure an id is wrapped in angle brackets, RFC-style. */
function normalizeMsgId(raw: string): string {
  const s = raw.trim();
  return s.startsWith("<") ? s : `<${s}>`;
}

/**
 * Pull the RFC Message-ID out of the webhook payload: a top-level
 * message_id/messageId field, or the headers. Null when absent.
 */
function extractMessageId(data: Record<string, unknown>): string | null {
  const raw =
    asString(data.message_id) ||
    asString(data.messageId) ||
    extractHeaderValue(data, "message-id");
  return raw.trim() ? normalizeMsgId(raw) : null;
}

/** Parse "Name <a@b.com>" | "a@b.com" | { email/address, name }. */
function extractAddress(v: unknown): { name: string; email: string } {
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const email = asString(o.email || o.address).toLowerCase();
    return { name: asString(o.name), email };
  }
  const s = asString(v);
  const angled = s.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (angled) {
    return { name: angled[1].trim(), email: angled[2].trim().toLowerCase() };
  }
  return { name: "", email: s.trim().toLowerCase() };
}

/** `to` may be a string, comma list, array of strings, or array of objects. */
function normalizeRecipients(v: unknown): string[] {
  const out: string[] = [];
  const push = (x: unknown) => {
    const { email } = extractAddress(x);
    if (email) out.push(email);
  };
  if (Array.isArray(v)) {
    for (const item of v) push(item);
  } else if (typeof v === "string") {
    for (const part of v.split(",")) push(part);
  } else if (v) {
    push(v);
  }
  return out;
}

/** Prefer plain text; fall back to a rough strip of HTML. */
function extractBody(data: Record<string, unknown>): string {
  const text = asString(data.text);
  if (text.trim()) return text.trim();
  const html = asString(data.html);
  if (html.trim()) {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return "";
}
