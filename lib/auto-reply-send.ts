import { and, eq, inArray, sql } from "drizzle-orm";
import { Resend } from "resend";
import { db } from "@/db";
import {
  autoReplies,
  autoReplyQueue,
  forms,
  ticketMessages,
  tickets,
  workspaces,
  type AutoReply,
  type Ticket,
  type Workspace,
} from "@/db/schema";
import { addMessage } from "./data";
import { recordUsage } from "./usage-store";
import { isProviderRateLimit } from "./email-quota";
import { recordTransactionalSend } from "./email-quota-store";
import { EMAIL_FROM_ADDRESS } from "./config";
import { buildReplyTo } from "./tickets";
import { isValidTimeZone } from "./business-hours";
import {
  DEFERRAL_STALE_AFTER_MS,
  extractHeaders,
  heldReplyMoment,
  planDeferral,
  type AutoReplyConfig,
} from "./auto-reply";
import { rateLimitDurable } from "./rate-limit-store";
import { checkOutbound } from "./outbound-gate-store";
import { senderFor, sendFrom, sentFrom } from "./sender";
import { retireSender } from "./sending-domain-store";
import { sweepDeadlineReached } from "./campaign-cron";
import {
  checkAutoReplyRateLimits,
  decideAutoReply,
  type AutoReplyDecision,
  type AutoReplyLimiter,
  type DecisionInput,
  type SuppressReason,
} from "./auto-reply-guards";

/**
 * Auto-acknowledgement engine — the IO half: read/write the config, and
 * actually send.
 *
 * Split from lib/auto-reply.ts so the decision logic stays importable by the
 * settings screen (a client component) and by the tests, neither of which can
 * pull in the database or the mail provider.
 */

function toConfig(row: AutoReply): AutoReplyConfig {
  return {
    enabled: row.enabled,
    subject: row.subject,
    body: row.body,
    outOfHoursBody: row.outOfHoursBody,
    delay: row.delay,
    scheduleMode: row.scheduleMode,
    businessHours: row.businessHours ?? null,
    // A zone Intl doesn't recognise would silently evaluate as UTC deeper in;
    // normalise here so what we read back matches what we act on.
    timezone: isValidTimeZone(row.timezone) ? row.timezone : "UTC",
    skipIfTeammateReplied: row.skipIfTeammateReplied,
  };
}

/** The workspace's stored config, or null when it has never been set up. */
export async function getAutoReplyConfig(
  workspaceId: number,
): Promise<AutoReplyConfig | null> {
  const rows = await db
    .select()
    .from(autoReplies)
    .where(eq(autoReplies.workspaceId, workspaceId))
    .limit(1);
  return rows[0] ? toConfig(rows[0]) : null;
}

/**
 * Upsert on workspaceId — the unique index is what makes this the single row
 * per workspace the schema promises.
 */
export async function saveAutoReplyConfig(
  workspaceId: number,
  config: AutoReplyConfig,
): Promise<AutoReplyConfig> {
  const values = {
    workspaceId,
    enabled: config.enabled,
    subject: config.subject,
    body: config.body,
    outOfHoursBody: config.outOfHoursBody,
    delay: config.delay,
    scheduleMode: config.scheduleMode,
    businessHours: config.businessHours,
    timezone: config.timezone,
    skipIfTeammateReplied: config.skipIfTeammateReplied,
  };

  const [row] = await db
    .insert(autoReplies)
    .values(values)
    .onConflictDoUpdate({
      target: autoReplies.workspaceId,
      // DB clock, not the app's — mixing the two skews "last saved".
      set: { ...values, updatedAt: sql`now()` },
    })
    .returning();

  return toConfig(row);
}

type OutboundKinds = Pick<
  DecisionInput,
  "hasAutomatedReply" | "hasHumanReply" | "hasSentReply"
>;

/**
 * Who has already spoken on this ticket, split the way the guard needs it:
 * our own acknowledgement (the idempotency check), a human's reply (the
 * `skipIfTeammateReplied` check), and whether one of those replies left (the
 * closed check). One scan — asking twice would read the same rows twice and
 * could disagree with itself under a concurrent insert.
 */
export async function ticketOutboundKinds(ticketId: number): Promise<OutboundKinds> {
  const rows = await db
    .select({
      automated: ticketMessages.automated,
      deliveryStatus: ticketMessages.deliveryStatus,
    })
    .from(ticketMessages)
    .where(
      and(
        eq(ticketMessages.ticketId, ticketId),
        eq(ticketMessages.direction, "outbound"),
      ),
    );
  return {
    hasAutomatedReply: rows.some((r) => r.automated),
    // Rows written before ticket_messages.automated existed default to false
    // and so count as human here. See the column's note in db/schema.ts.
    hasHumanReply: rows.some((r) => !r.automated),
    // A reply that could not be sent is saved too, as `failed`.
    hasSentReply: rows.some((r) => !r.automated && r.deliveryStatus !== "failed"),
  };
}

/** The named form a ticket arrived through, scoped to its workspace. */
async function getFormName(
  workspaceId: number,
  formId: number | null,
): Promise<string | null> {
  if (formId == null) return null;
  const rows = await db
    .select({ name: forms.name })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.workspaceId, workspaceId)))
    .limit(1);
  return rows[0]?.name ?? null;
}

/**
 * The mail-loop counters, and the ONE place that decides they must be durable.
 *
 * `rateLimitDurable` fails open by design: on a database error it quietly falls
 * back to the per-instance in-memory limiter and returns a perfectly ordinary
 * `ok` result. For the public contact form that is correct. For a mail-loop
 * guard it is not — see the block comment on `checkAutoReplyRateLimits` — so
 * this wrapper turns the silent degradation back into a hard error by
 * confirming the counter actually landed in the shared table.
 *
 * One extra indexed read per check, on a path that runs at most a few times an
 * hour per workspace. If the database is unreachable this SELECT throws, which
 * is exactly the signal the guard needs; if the write silently fell back to
 * memory, the row is absent and we throw ourselves.
 */
export const durableAutoReplyLimit: AutoReplyLimiter = async (key, opts) => {
  const result = await rateLimitDurable(key, opts);

  // FAIL CLOSED, unlike the public endpoints.
  //
  // rateLimitDurable degrades to a per-instance Map when the database is
  // unreachable, and reports that as `degraded`. For a contact form that is
  // right: refusing everyone through an outage loses real enquiries silently.
  // Here the cost of refusing is a courtesy acknowledgement — the ticket still
  // exists, the mail is still in the inbox, a human still replies — while the
  // cost of allowing is a mail loop against the shared sending domain, which
  // damages the reputation carrying every other tenant's ticket replies.
  //
  // The failure modes also correlate: a running loop generates exactly the load
  // that makes the counter stop answering, so the moment it degrades is the
  // moment it matters most, and the fallback at that moment is per-instance —
  // no real ceiling at all.
  if (result.degraded) {
    throw new Error(
      `rate limit for "${key}" fell back to per-instance counting; refusing rather than risk a mail loop`,
    );
  }

  return result;
};

export type AutoReplyOutcome =
  | { sent: true; providerId?: string }
  /** Held for the next working period; see `enqueueDeferredAutoReply`. */
  | { sent: false; reason: "deferred"; dueAt: Date }
  | {
      sent: false;
      reason:
        | SuppressReason
        | "rate_limited"
        | "send_failed"
        /**
         * checkOutbound said no: an operator's pause, or a trial's daily cap
         * (lib/outbound-gate-store.ts). Never billing — an acknowledgement is
         * part of answering a customer.
         */
        | "outbound_refused";
    };

function hasResendKey(): boolean {
  const key = process.env.RESEND_API_KEY;
  return !!key && key !== "re_placeholder";
}

/**
 * Rate-limit, send, record. The ONE place an acknowledgement leaves the
 * building, shared by the immediate path and the deferred sweep.
 *
 * It is shared deliberately rather than duplicated: the rate limits, the
 * RFC 3834 headers, the per-ticket Reply-To and the "record only after the
 * provider accepted it" rule are all loop-safety machinery, and a second copy
 * of them would drift. The deferred path is precisely the one where drift is
 * dangerous — see the sweep's header.
 */
export async function deliverDecidedAutoReply(
  workspace: Pick<Workspace, "id" | "name" | "senderEmail">,
  ticket: Pick<Ticket, "id" | "customerEmail" | "replyToken">,
  decision: Extract<AutoReplyDecision, { send: true }>,
): Promise<AutoReplyOutcome> {
  // Rate limits are consumed only once we've decided to send, so suppressed
  // enquiries don't eat a workspace's budget.
  const limits = await checkAutoReplyRateLimits(
    workspace.id,
    ticket.customerEmail,
    durableAutoReplyLimit,
  );
  if (!limits.ok) {
    console.warn(
      `[auto-reply] rate limit hit (${limits.scope}) for workspace ${workspace.id}`,
    );
    return { sent: false, reason: "rate_limited" };
  }

  if (!hasResendKey()) {
    console.warn("[auto-reply] RESEND_API_KEY not configured — not sending.");
    return { sent: false, reason: "send_failed" };
  }

  // The question every send asks, last, right before the provider: an
  // operator's pause, or a trial's day spent (lib/outbound-gate-store.ts).
  // After the loop guards, so the day's slot is only taken by a message that
  // would otherwise have gone. checkOutbound logs the refusal itself.
  if (!(await checkOutbound(workspace.id, "auto_reply")).ok) {
    return { sent: false, reason: "outbound_refused" };
  }

  const resend = new Resend(process.env.RESEND_API_KEY);
  // Per-ticket Reply-To. If the far end IS a robot, its reply threads into
  // this existing ticket rather than opening a new one — and we only ever
  // acknowledge ticket CREATION, so the exchange dies there.
  const replyTo = buildReplyTo(ticket.id, ticket.replyToken);
  const { data, error } = await sendFrom(
    senderFor(workspace, EMAIL_FROM_ADDRESS),
    (from) =>
      resend.emails.send(
        {
          from,
          to: [ticket.customerEmail],
          subject: decision.subject,
          text: decision.body,
          replyTo,
          headers: {
            ...sentFrom(from),
            // RFC 3834 — tells other well-behaved responders not to reply to this.
            "Auto-Submitted": "auto-replied",
            Precedence: "auto_reply",
            // Exchange/Outlook's equivalent.
            "X-Auto-Response-Suppress": "All",
          },
        },
        // One acknowledgement per ticket, so one key per ticket. A connection that
        // drops before the answer comes back here as an error, though the email
        // may have gone, and the sweep tries it again. For 24 hours Resend sends
        // nothing for a key it has seen: it repeats its first answer, or refuses
        // if the message was edited in between. The reply address and not the
        // ticket id: ids repeat from one database to the next, and the address
        // carries the ticket's own token.
        { idempotencyKey: `auto-reply/${replyTo}` },
      ),
    retireSender,
  );

  if (error) {
    // Named separately for the same reason as in lib/email.ts: a cap being
    // hit is ours and affects every tenant; a bad address is one
    // customer's. See isProviderRateLimit.
    if (isProviderRateLimit(error)) {
      console.error(
        "[auto-reply] REFUSED BY THE PROVIDER'S RATE LIMIT — every tenant's transactional mail is affected:",
        error,
      );
    } else {
      console.error("[auto-reply] send failed:", error);
    }
    return { sent: false, reason: "send_failed" };
  }

  // Recorded only after the provider accepted it: this outbound row IS the
  // "already answered" guard, so writing it on a failed send would
  // permanently suppress an acknowledgement that never went out.
  await addMessage({
    workspaceId: workspace.id,
    ticketId: ticket.id,
    direction: "outbound",
    body: decision.body,
    // The flag that makes this row distinguishable from an agent's reply,
    // and so the thing that makes skipIfTeammateReplied mean anything. If
    // this is ever dropped the guard silently reverts to treating our own
    // acknowledgement as a human answer.
    automated: true,
    // The provider's id, so a bounce on this acknowledgement can be matched
    // back to it. Reached only after the provider accepted, so there is always
    // an id and the status is always 'sent'.
    providerMessageId: data?.id ?? null,
    deliveryStatus: "sent",
    // Deliberately no status change — a robot acknowledging receipt has not
    // put the ticket "in progress".
  });

  // The allowance. This module talks to Resend directly rather than through
  // lib/email.ts — it needs its own RFC 3834 headers and its own per-ticket
  // reply-to — so the counter has to be here too. It is the one send path
  // that does not pass through sendReplyEmail, and lib/email.ts says so.
  await recordUsage(workspace.id, "emails_sent", 1);
  // And the shared provider's daily ceiling, which is platform-wide rather
  // than per workspace. Same reason this counter is here at all.
  await recordTransactionalSend();

  return { sent: true, providerId: data?.id };
}

/**
 * Hold an acknowledgement until the workspace is next open.
 *
 * `onConflictDoNothing` on the unique ticket index is the idempotency: a
 * retried inbound webhook, or a second call for the same ticket, must not
 * queue a second acknowledgement. It also means an already-terminal row (one
 * we sent, suppressed or failed this morning) is never resurrected.
 */
async function enqueueDeferredAutoReply(input: {
  workspaceId: number;
  ticketId: number;
  dueAt: Date;
  headers: Record<string, string> | null;
}): Promise<void> {
  await db
    .insert(autoReplyQueue)
    .values({
      workspaceId: input.workspaceId,
      ticketId: input.ticketId,
      dueAt: input.dueAt,
      headers: input.headers,
    })
    .onConflictDoNothing({ target: autoReplyQueue.ticketId });
}

/**
 * The IO `maybeSendAutoReply` needs, injectable so the wiring can be tested.
 *
 * ── WHY THIS EXISTS ──
 * The decision chain — token substitution, schedule evaluation, every loop
 * guard — has been thoroughly covered for a while. The WIRING had no test at
 * all: reading config, looking up the form name, checking what has already
 * been sent, choosing between deferring and dropping, and calling the
 * provider. It needed a database and a mail provider, so it was verified by
 * the type checker and nothing else.
 *
 * That is the wrong half to leave untested. This function sends email
 * automatically to addresses supplied by the public internet, and its worst
 * failure mode is a mail loop — two robots answering each other at machine
 * speed, from our sending domain, on the reputation every other tenant's mail
 * depends on. Finding that out in production is not an acceptable plan.
 *
 * Defaults are the real implementations, so both production callers
 * (app/api/inbound and app/api/tickets/[id]) pass nothing and are unchanged.
 * Tests pass fakes. Same pattern as the rate limiter injected into
 * lib/auto-reply-guards.ts, and for the same reason.
 */
export type AutoReplyDeps = {
  loadConfig: (workspaceId: number) => Promise<AutoReplyConfig | null>;
  loadFormName: (
    workspaceId: number,
    formId: number | null,
  ) => Promise<string | null>;
  loadOutboundKinds: (
    ticketId: number,
  ) => Promise<OutboundKinds>;
  enqueueDeferred: (input: {
    workspaceId: number;
    ticketId: number;
    dueAt: Date;
    headers: Record<string, string> | null;
  }) => Promise<void>;
  deliver: (
    workspace: Workspace,
    ticket: Ticket,
    decision: Extract<AutoReplyDecision, { send: true }>,
  ) => Promise<AutoReplyOutcome>;
  /** Injected so schedule-dependent behaviour is testable without waiting. */
  now: () => Date;
};

function realDeps(): AutoReplyDeps {
  return {
    loadConfig: getAutoReplyConfig,
    loadFormName: getFormName,
    loadOutboundKinds: ticketOutboundKinds,
    enqueueDeferred: enqueueDeferredAutoReply,
    deliver: deliverDecidedAutoReply,
    now: () => new Date(),
  };
}

/**
 * Send the acknowledgement for a freshly created ticket, if every guard says
 * yes. Strictly best-effort: ticket creation must never fail because of this,
 * so everything is wrapped and failures are logged rather than thrown.
 *
 * `inboundPayload` is the raw webhook body for email-sourced tickets — its
 * headers are what the bulk/automated check reads. Form submissions carry no
 * headers and pass that check trivially, which is correct: a form POST is a
 * human action, not a machine talking to us.
 */
export async function maybeSendAutoReply(input: {
  workspace: Workspace;
  ticket: Ticket;
  inboundPayload?: Record<string, unknown> | null;
}, deps: AutoReplyDeps = realDeps()): Promise<AutoReplyOutcome> {
  try {
    const { workspace, ticket } = input;
    const config = await deps.loadConfig(workspace.id);
    if (!config || !config.enabled) {
      return { sent: false, reason: config ? "disabled" : "not_configured" };
    }

    const [formName, outbound] = await Promise.all([
      deps.loadFormName(workspace.id, ticket.formId),
      deps.loadOutboundKinds(ticket.id),
    ]);

    const now = deps.now();
    const headers = extractHeaders(input.inboundPayload);
    const decision = decideAutoReply({
      config,
      workspace,
      ticket: {
        customerName: ticket.customerName,
        customerEmail: ticket.customerEmail,
        source: ticket.source,
      },
      formName,
      headers,
      hasAutomatedReply: outbound.hasAutomatedReply,
      hasHumanReply: outbound.hasHumanReply,
      hasSentReply: outbound.hasSentReply,
      closed: ticket.status === "closed",
      now,
    });

    if (!decision.send) {
      if (decision.reason === "delay_unsupported") {
        console.warn(
          `[auto-reply] workspace ${workspace.id} is stored with delay "${config.delay}", which needs a scheduler this deployment does not have. Nothing was sent.`,
        );
      }

      // Closed right now, and the schedule is the ONLY thing stopping us:
      // hold it rather than drop it. Every other suppression reason is a
      // refusal on the merits (a robot, a loop, an answer already sent) and
      // must stay a refusal — queueing one would just delay the wrong send.
      if (decision.reason === "schedule") {
        const dueAt = planDeferral(config, now);
        if (dueAt) {
          await deps.enqueueDeferred({
            workspaceId: workspace.id,
            ticketId: ticket.id,
            dueAt,
            // Stored because the automated/bulk guard re-runs at send time and
            // the webhook payload will be long gone by then.
            headers: Object.keys(headers).length > 0 ? headers : null,
          });
          return { sent: false, reason: "deferred", dueAt };
        }
        // No window to wait for (none configured, or nothing inside the
        // horizon). This really is a drop, and the settings screen says so.
        console.warn(
          `[auto-reply] workspace ${workspace.id}: enquiry suppressed by schedule with nothing to defer to; no acknowledgement will be sent for ticket ${ticket.id}.`,
        );
      }

      return { sent: false, reason: decision.reason };
    }

    return await deps.deliver(workspace, ticket, decision);
  } catch (err) {
    console.error("[auto-reply] failed:", err);
    return { sent: false, reason: "send_failed" };
  }
}

// ── The deferred sweep ───────────────────────────────────────────

/**
 * Rows claimed per pass. Small on purpose: if the function dies half-way, the
 * rows it had claimed and not reached are replies nobody gets. Running out of
 * time is not that: workThroughPass puts those rows back.
 *
 * A tick runs as many passes as fit (drainAutoReplyQueue). It was one pass of
 * 25 while the sweep ran every fifteen minutes, 100 rows an hour. The sweep
 * went hourly on 31 December 2026 to stay inside the Neon free compute
 * allowance, and one pass of 25 an hour would have left the 26th customer of
 * a Monday morning waiting until ten o'clock, the 51st until eleven.
 */
export const AUTO_REPLY_SWEEP_LIMIT = 5;

/**
 * No pass and no reply starts once a tick has run this long. A row took 0.8
 * seconds against the Docker database (31 December 2026, with no provider
 * call), which makes a tick good for about fifty.
 */
export const AUTO_REPLY_START_DEADLINE_MS = 45_000;

/**
 * When a tick stops waiting for the reply in hand, so a send that hangs does
 * not take the rest of its pass down with it. Ten seconds after the last one
 * may start, and five before the route's sixty are up, to put the rest back.
 */
export const AUTO_REPLY_GIVE_UP_MS = 55_000;

/** Provider failures we will re-attempt before giving up on a held reply. */
const MAX_SEND_ATTEMPTS = 3;
/**
 * The least a retry waits. With an hourly sweep it is the next tick in
 * practice; what this does is keep a failed row out of the same tick's later
 * passes. A retry that falls due after closing is given up on: see
 * processDeferredAutoReply.
 */
const RETRY_BACKOFF_MS = 15 * 60 * 1000;

type ClaimedQueueRow = {
  id: number;
  workspaceId: number;
  ticketId: number;
  dueAt: Date;
  attempts: number;
  headers: Record<string, string> | null;
};

export type SweepAutoReplySummary = {
  claimed: number;
  sent: number;
  suppressed: number;
  requeued: number;
  failed: number;
  errored: number;
  /** Claimed and not started, for want of time. The next tick has them. */
  putBack: number;
};

async function settleQueueRow(
  id: number,
  status: "sent" | "suppressed" | "failed",
  reason: string | null,
): Promise<void> {
  await db
    .update(autoReplyQueue)
    .set({ status, reason, updatedAt: sql`now()` })
    .where(eq(autoReplyQueue.id, id));
}

async function requeueQueueRow(
  id: number,
  dueAt: Date,
  attempts: number,
  reason: string,
): Promise<void> {
  await db
    .update(autoReplyQueue)
    .set({
      status: "pending",
      dueAt,
      attempts,
      reason,
      claimedAt: null,
      updatedAt: sql`now()`,
    })
    .where(eq(autoReplyQueue.id, id));
}

/** Undo a claim on rows nothing was done with: due when they were, no attempt used. */
async function putBackQueueRows(rows: ClaimedQueueRow[]): Promise<void> {
  await db
    .update(autoReplyQueue)
    .set({ status: "pending", claimedAt: null, updatedAt: sql`now()` })
    .where(
      and(
        inArray(
          autoReplyQueue.id,
          rows.map((r) => r.id),
        ),
        eq(autoReplyQueue.status, "sending"),
      ),
    );
}

/**
 * Claim a bounded batch of due rows, latching `pending → sending` inside the
 * UPDATE itself.
 *
 * Read-then-write would let two overlapping ticks both see the same pending row
 * and both mail it. `FOR UPDATE SKIP LOCKED` on the inner select means a
 * concurrent sweep steps over rows this one is taking rather than blocking
 * behind them. Same claim-before-send discipline as lib/campaign-send.ts, for
 * the same reason: the safe direction of failure is "not sent", never "sent
 * twice".
 *
 * The cron claims for every workspace. `workspaceId` narrows it to one, for
 * tests/db, which shares its database with the dev server.
 */
async function claimDueAutoReplies(
  limit: number,
  workspaceId?: number,
): Promise<ClaimedQueueRow[]> {
  const only =
    workspaceId === undefined ? sql`` : sql`AND workspace_id = ${workspaceId}`;
  const res = await db.execute(sql`
    UPDATE auto_reply_queue SET
      status = 'sending',
      claimed_at = now(),
      updated_at = now()
    WHERE id IN (
      SELECT id FROM auto_reply_queue
      WHERE status = 'pending' AND due_at <= now() ${only}
      ORDER BY due_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, workspace_id, ticket_id, due_at, attempts, headers
  `);

  return res.rows.map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: Number(row.id),
      workspaceId: Number(row.workspace_id),
      ticketId: Number(row.ticket_id),
      dueAt: new Date(row.due_at as string),
      attempts: Number(row.attempts),
      headers: (row.headers as Record<string, string> | null) ?? null,
    };
  });
}

/**
 * Send one held acknowledgement, or decide not to.
 *
 * ── EVERY GUARD RUNS AGAIN, HERE, NOW ──
 *
 * This is the whole risk of deferral, and the reason this function re-derives
 * almost everything. A queue that froze its decision at 21:00 and replayed it
 * at 09:00 would be a mail loop with a timer on it: overnight two
 * autoresponders each open a ticket, nothing is sent, the per-recipient limiter
 * never fires because it only counts SENDS — and then the morning sweep fires
 * the whole accumulated pile at once, while nobody is watching. That is
 * strictly worse than looping at 21:00, when the limiter would have killed it
 * within two rounds.
 *
 * So, at SEND time and not at queue time:
 *  • the config is re-read — switched off, retemplated or rescheduled since
 *    last night, all honoured, and the body is rendered from today's template;
 *  • `decideAutoReply` runs in full: self and role addresses, the stored
 *    inbound headers, "have we already acknowledged this ticket", "did a human
 *    reply overnight", "was it closed meanwhile", and the schedule itself;
 *  • the DURABLE rate limiters are consumed here, inside
 *    `deliverDecidedAutoReply` — one per address per ten minutes, three an
 *    hour, sixty per workspace an hour. They therefore do their counting in the
 *    morning burst, where the sends actually are, and they still fail CLOSED.
 *
 * The only thing carried over from queue time is the inbound header map, which
 * cannot be re-derived because the webhook payload is gone.
 */
async function processDeferredAutoReply(
  row: ClaimedQueueRow,
  now: Date,
): Promise<"sent" | "suppressed" | "requeued" | "failed"> {
  // Far too late. A sweep that has been dead for a day must not wake up and
  // mail acknowledgements for enquiries a human has long since answered.
  if (now.getTime() - row.dueAt.getTime() > DEFERRAL_STALE_AFTER_MS) {
    await settleQueueRow(row.id, "suppressed", "expired");
    return "suppressed";
  }

  // Both ids in the WHERE: the queue row names its workspace, and the ticket is
  // only ever loaded through it. A mismatch reads as "gone", never as another
  // tenant's ticket.
  const found = await db
    .select({ ticket: tickets, workspace: workspaces })
    .from(tickets)
    .innerJoin(workspaces, eq(workspaces.id, tickets.workspaceId))
    .where(
      and(eq(tickets.id, row.ticketId), eq(tickets.workspaceId, row.workspaceId)),
    )
    .limit(1);

  const pair = found[0];
  if (!pair) {
    await settleQueueRow(row.id, "suppressed", "ticket_gone");
    return "suppressed";
  }
  const { ticket, workspace } = pair;

  const config = await getAutoReplyConfig(workspace.id);
  const [formName, outbound] = await Promise.all([
    getFormName(workspace.id, ticket.formId),
    ticketOutboundKinds(ticket.id),
  ]);

  const decision = decideAutoReply({
    config,
    workspace,
    ticket: {
      customerName: ticket.customerName,
      customerEmail: ticket.customerEmail,
      source: ticket.source,
    },
    formName,
    headers: row.headers,
    hasAutomatedReply: outbound.hasAutomatedReply,
    hasHumanReply: outbound.hasHumanReply,
    hasSentReply: outbound.hasSentReply,
    closed: ticket.status === "closed",
    // Only the schedule reads this. A window can open and close between two
    // ticks, and such a row was due while they were open.
    now: config ? heldReplyMoment(config, row.dueAt, now) : now,
  });

  if (!decision.send) {
    // Still closed, for a row already tried. Its first try may have gone, and
    // Resend knows a repeat for 24 hours only. The next opening can be a
    // weekend away, so this one stops here.
    if (decision.reason === "schedule" && row.attempts > 0) {
      await settleQueueRow(row.id, "failed", "send_failed");
      return "failed";
    }
    // Still closed. Either the sweep arrived a minute early, or the workspace
    // changed its hours overnight; re-plan against the CURRENT window rather
    // than dropping something we promised to hold.
    if (decision.reason === "schedule" && config) {
      const dueAt = planDeferral(config, now);
      if (dueAt) {
        await requeueQueueRow(row.id, dueAt, row.attempts, "rescheduled");
        return "requeued";
      }
    }
    await settleQueueRow(row.id, "suppressed", decision.reason);
    return "suppressed";
  }

  const outcome = await deliverDecidedAutoReply(workspace, ticket, decision);
  const next = settlementAfterDelivery(outcome, row.attempts);
  if (next.kind === "requeue") {
    await requeueQueueRow(
      row.id,
      new Date(now.getTime() + RETRY_BACKOFF_MS),
      next.attempts,
      next.reason,
    );
    return "requeued";
  }
  await settleQueueRow(row.id, next.status, next.reason);
  return next.status;
}

/**
 * Where a held acknowledgement goes after one delivery attempt. Pure, so the
 * which-refusals-are-terminal rule is testable without a queue.
 */
export function settlementAfterDelivery(
  outcome: AutoReplyOutcome,
  attempts: number,
):
  | { kind: "settle"; status: "sent" | "suppressed" | "failed"; reason: string | null }
  | { kind: "requeue"; attempts: number; reason: string } {
  if (outcome.sent) return { kind: "settle", status: "sent", reason: null };

  // `rate_limited` is TERMINAL, not a retry. The limiter is the mail-loop
  // brake; retrying past it later would be a way of eventually sending
  // everything it refused, which is the same as not having it.
  //
  // `outbound_refused` is terminal too (28 Nov 2026). A pause is lifted by a
  // person who has looked into why it was needed, and a backlog of held
  // acknowledgements firing the moment they press Resume is not what they
  // agreed to; a trial's spent day is a cap, and retrying past a cap is a way
  // of not having one.
  if (outcome.reason === "rate_limited" || outcome.reason === "outbound_refused") {
    return { kind: "settle", status: "suppressed", reason: outcome.reason };
  }

  const next = attempts + 1;
  if (next >= MAX_SEND_ATTEMPTS) {
    return { kind: "settle", status: "failed", reason: outcome.reason };
  }
  return { kind: "requeue", attempts: next, reason: outcome.reason };
}

/**
 * One pass of the deferred-acknowledgement worker. Bounded and resumable: it
 * claims at most `limit` rows, deals with every one it has time for, puts the
 * others back, and returns.
 */
export async function sweepAutoReplyQueue({
  limit = AUTO_REPLY_SWEEP_LIMIT,
  now = new Date(),
  tickStartedAt,
  workspaceId,
}: {
  limit?: number;
  now?: Date;
  /** Required: a pass timed from its own start would never run out of time. */
  tickStartedAt: number;
  workspaceId?: number;
}): Promise<SweepAutoReplySummary> {
  const claimed = await claimDueAutoReplies(limit, workspaceId);
  return workThroughPass(claimed, tickStartedAt, {
    handle: (row) => processDeferredAutoReply(row, now),
    putBack: putBackQueueRows,
    nowMs: () => Date.now(),
  });
}

/** The IO `workThroughPass` needs, injectable so the clock can be tested. */
export type PassDeps<Row> = {
  handle: (row: Row) => Promise<"sent" | "suppressed" | "requeued" | "failed">;
  putBack: (rows: Row[]) => Promise<void>;
  nowMs: () => number;
};

/**
 * Deal with a pass's rows in turn, for as long as the tick has time.
 *
 * A claimed row is `sending`, and nothing ever claims it again. So the rows
 * not started go back to `pending`. The one in hand when time runs out does
 * not: it cannot be cancelled, and may still settle itself. If it fails and
 * queues itself again, the key in deliverDecidedAutoReply is what stops the
 * customer hearing twice.
 */
export async function workThroughPass<
  Row extends Pick<ClaimedQueueRow, "id" | "workspaceId">,
>(
  rows: Row[],
  tickStartedAt: number,
  { handle, putBack, nowMs }: PassDeps<Row>,
): Promise<SweepAutoReplySummary> {
  const summary: SweepAutoReplySummary = {
    claimed: rows.length,
    sent: 0,
    suppressed: 0,
    requeued: 0,
    failed: 0,
    errored: 0,
    putBack: 0,
  };

  for (const [i, row] of rows.entries()) {
    if (sweepDeadlineReached(tickStartedAt, nowMs(), AUTO_REPLY_START_DEADLINE_MS)) {
      const left = rows.slice(i);
      try {
        await putBack(left);
        summary.putBack = left.length;
      } catch (err) {
        // Not tried again: if it did go through and another tick has claimed
        // them since, a second go would release rows being sent.
        console.error(
          `[cron/auto-replies] queue rows ${left.map((r) => r.id).join(", ")} were not started, and putting them back failed. Any still marked as sending will not be sent:`,
          err,
        );
        summary.errored += left.length;
      }
      break;
    }

    const which = `queue row ${row.id} (workspace ${row.workspaceId})`;
    // One bad row must not abandon the rest: they belong to different
    // tenants. The row is left in `sending` deliberately — it will not be
    // re-claimed, so a row that reliably throws cannot become a poison pill
    // that mails the same person on every tick.
    const work = handle(row).catch((err: unknown) => {
      console.error(`[cron/auto-replies] ${which} failed:`, err);
      return "errored" as const;
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      const left = tickStartedAt + AUTO_REPLY_GIVE_UP_MS - nowMs();
      timer = setTimeout(() => resolve("late"), left);
    });
    const result = await Promise.race([work, late]);
    clearTimeout(timer);

    if (result === "late") {
      console.error(
        `[cron/auto-replies] ${which} was still sending when the tick ran out of time. It may or may not have gone.`,
      );
    }
    summary[result === "late" ? "errored" : result] += 1;
  }

  return summary;
}

/** The IO `drainAutoReplyQueue` needs, injectable so the loop can be tested. */
export type DrainDeps = {
  sweep: (tickStartedAt: number) => Promise<SweepAutoReplySummary>;
  nowMs: () => number;
};

/**
 * One tick: passes of the sweep until the queue is empty or time is short.
 * Driven by GET /api/cron/auto-replies.
 *
 * Whatever a tick has no time for is still `pending`, or put back to it, for
 * the next one.
 *
 * A pass that claims fewer than the limit has emptied the queue. Rows it queued
 * again are due in the future, so they cannot come round again in this tick,
 * and one that put rows back had already reached the deadline checked here.
 */
export async function drainAutoReplyQueue({
  workspaceId,
  sweep = (tickStartedAt) => sweepAutoReplyQueue({ workspaceId, tickStartedAt }),
  nowMs = () => Date.now(),
}: Partial<DrainDeps> & { workspaceId?: number } = {}): Promise<SweepAutoReplySummary> {
  const startedAt = nowMs();
  const total = await sweep(startedAt);
  let last = total.claimed;

  while (
    last >= AUTO_REPLY_SWEEP_LIMIT &&
    !sweepDeadlineReached(startedAt, nowMs(), AUTO_REPLY_START_DEADLINE_MS)
  ) {
    const pass = await sweep(startedAt);
    total.claimed += pass.claimed;
    total.sent += pass.sent;
    total.suppressed += pass.suppressed;
    total.requeued += pass.requeued;
    total.failed += pass.failed;
    total.errored += pass.errored;
    total.putBack += pass.putBack;
    last = pass.claimed;
  }

  return total;
}
