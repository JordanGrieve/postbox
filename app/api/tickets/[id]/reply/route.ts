import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { replyFilesProblem } from "@/lib/attachments";
import { keepReplyFiles, type ReplyFile } from "@/lib/attachment-store";
import { parseId } from "@/lib/ids";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { getTicket, getMessages, addMessage } from "@/lib/data";
import { activeWorkspace } from "@/lib/viewer";
import { recordOperatorAction } from "@/lib/operator-actions";
import { sendReplyEmail } from "@/lib/email";
import { checkOutbound } from "@/lib/outbound-gate-store";
import { buildReplyTo } from "@/lib/tickets";
import { EMAIL_FROM_ADDRESS } from "@/lib/config";
import { senderFor } from "@/lib/sender";

/**
 * What every refusal answers with, and what a saved reply answers with (201).
 * components/mail/Thread.tsx reads `error` and `emailSent`; its tests type
 * the answers they stand in for by these.
 */
export type ReplyRefused = { error: string };
export type ReplySent = {
  ok: true;
  message: Awaited<ReturnType<typeof addMessage>>;
  emailSent: boolean;
  emailWarning?: string;
};

/**
 * POST /api/tickets/:id/reply  (authed)
 * Body: JSON { message }, or a form with `message` and up to ten `files`.
 * Sends a real email from the workspace's address with a per-ticket Reply-To,
 * then saves an outbound message and moves the ticket to Done (closed) — or,
 * if the email did not leave, keeps it in To reply (in progress).
 */
export async function POST(
  req: Request,
  ctx: RouteContext<"/api/tickets/[id]/reply">,
) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" } satisfies ReplyRefused, { status: 401 });

  // int4 digits only (lib/ids.ts): 99999999999 used to reach Postgres and 500.
  const ticketId = parseId((await ctx.params).id);
  if (ticketId === null) {
    return json({ error: "Invalid ticket id" } satisfies ReplyRefused, { status: 400 });
  }

  const { message, files } = await readReply(req);
  if (!message) {
    return json({ error: "Message is required." } satisfies ReplyRefused, { status: 400 });
  }
  if (message.length > 10_000) {
    return json(
      { error: "Message is too long (10,000 character max)." } satisfies ReplyRefused,
      { status: 400 },
    );
  }
  const problem = replyFilesProblem(files);
  if (problem) return json({ error: problem } satisfies ReplyRefused, { status: 400 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." } satisfies ReplyRefused, { status: 400 });
  }

  // Replies send real email through our mail account — cap the blast radius of
  // a compromised or runaway account.
  const limit = await rateLimitDurable(`reply:${workspace.id}`, { max: 30 });
  if (!limit.ok) {
    return json(
      { error: "Too many replies at once — try again in a minute." } satisfies ReplyRefused,
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds) },
      },
    );
  }
  const ticket = await getTicket(workspace.id, ticketId);
  if (!ticket) return json({ error: "Not found" } satisfies ReplyRefused, { status: 404 });

  /*
    The one question every send asks (lib/outbound-gate-store.ts). For a
    reply that is an operator's pause and, on a trial, the day's cap — never
    billing: an expired trial must not stop a business answering the customer
    in front of it.

    Refused BEFORE anything is saved, unlike a provider failure below. Nothing
    has happened yet, so the composer keeps the text and shows the reason,
    rather than the thread gaining a message the customer will never get.
  */
  const gate = await checkOutbound(workspace.id, "reply");
  if (!gate.ok) {
    return json({ error: gate.message } satisfies ReplyRefused, { status: gate.status });
  }

  // A Postbox operator replying as the client is recorded first, or refused.
  const unrecorded = await recordOperatorAction(
    "operator_replied",
    `Replied in conversation TKT-${ticket.id}`,
  );
  if (unrecorded) return json({ error: unrecorded } satisfies ReplyRefused, { status: 503 });

  // Kept before the email goes, so the conversation never shows a reply whose
  // files we do not have.
  const sending: ReplyFile[] = await Promise.all(
    files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
  );
  const kept = await keepReplyFiles(workspace.id, sending);
  if (!kept) {
    return json(
      { error: "Your files couldn’t be added, so nothing was sent. Please try again." } satisfies ReplyRefused,
      { status: 503 },
    );
  }

  // Threading: reference only REAL delivered Message-IDs — the customer's own
  // (captured by the inbound webhook) and ours learned from their replies'
  // In-Reply-To (SES overwrites any Message-ID we set, so we can't mint ids).
  // The customer's mail client threads on ids it has seen, so this groups the
  // conversation on their side.
  const { messages: history } = await getMessages(ticket.id);
  const chain = history
    .map((m) => m.messageId)
    .filter((id): id is string => !!id);

  // Send the email (best-effort — the outbound message is saved regardless so
  // the thread stays accurate even if delivery is misconfigured in dev).
  // From the workspace's own address when it has one, and ours when it does not.
  const emailResult = await sendReplyEmail({
    workspaceId: workspace.id,
    ...senderFor(workspace, EMAIL_FROM_ADDRESS),
    to: ticket.customerEmail,
    subject: ticket.subject.startsWith("Re:")
      ? ticket.subject
      : `Re: ${ticket.subject}`,
    text: message,
    files: kept.map(({ filename }, i) => ({ filename, bytes: sending[i]!.bytes })),
    replyTo: buildReplyTo(ticket.id, ticket.replyToken),
    threading: {
      inReplyTo: chain.at(-1),
      // Keep the header a sane size on long tickets: first + last few.
      references: chain.length > 8 ? [chain[0], ...chain.slice(-7)] : chain,
    },
  });

  if (emailResult.error) {
    console.error("[reply] email for ticket %d not sent: %s", ticket.id, emailResult.error);
  }

  const saved = await addMessage({
    workspaceId: workspace.id,
    ticketId: ticket.id,
    direction: "outbound",
    body: message,
    files: kept,
    /*
      Replying moves the conversation to Done — Jordan's mockup, 19 Nov 2026:
      "Sends as {business} and moves this to Done. If they write back, it
      comes back to To reply." The coming back is the inbound route's
      existing `status: "open"` on a customer reply.

      Only when the email actually LEFT. A reply that failed to send stays in
      To reply (in_progress), so a message the customer never received is not
      filed away as handled.
    */
    status: emailResult.sent
      ? "closed"
      : ticket.status === "closed"
        ? "closed"
        : "in_progress",
    /*
     * Both of these are known here and nowhere else afterwards.
     *
     * The provider id is the ONLY key a delivery webhook can match on — it was
     * being thrown away, which is what made every transactional bounce
     * unattributable by construction.
     *
     * 'failed' rather than leaving it null when the send errored: null means
     * "not applicable" on this column, so a failed send with a null status is
     * indistinguishable from an inbound message, and the thread would show
     * nothing at all about a reply that never left.
     */
    providerMessageId: emailResult.sent ? (emailResult.id ?? null) : null,
    deliveryStatus: emailResult.sent ? "sent" : "failed",
  });

  return json(
    {
      ok: true,
      message: saved,
      emailSent: emailResult.sent,
      // Plain words for the browser; the provider's error is logged below
      // rather than returned (21 Nov 2026).
      ...(emailResult.error
        ? { emailWarning: "Saved, but the email could not be sent to the customer." }
        : {}),
    } satisfies ReplySent,
    { status: 201 },
  );
}

/** What was written and chosen. Anything that cannot be read is an empty
 *  reply, which is refused. */
async function readReply(req: Request): Promise<{ message: string; files: File[] }> {
  try {
    if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) {
      const { message } = (await req.json()) as { message?: unknown };
      return { message: typeof message === "string" ? message.trim() : "", files: [] };
    }
    const form = await req.formData();
    const message = form.get("message");
    return {
      // A form sends every line ending as two characters. JSON sends one.
      message: typeof message === "string" ? message.replaceAll("\r\n", "\n").trim() : "",
      files: form.getAll("files").filter((f) => f instanceof File),
    };
  } catch {
    return { message: "", files: [] };
  }
}
