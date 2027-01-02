import { Resend } from "resend";
import { recordUsage } from "./usage-store";
import { isProviderRateLimit } from "./email-quota";
import { recordTransactionalSend } from "./email-quota-store";
// The one HTML escaper; this file had a byte-identical copy until 21 Nov 2026.
// EMAIL_LANG: one language attribute for every email Postbox sends.
import { EMAIL_LANG, escapeHtml } from "./newsletter";
// The trial terms and the invite's lifetime are said in the invite itself,
// from the constants, never as typed numbers (28 Nov 2026).
import { BETA_LIMITS, TRIAL_DAYS, TRIAL_LIMITS } from "./pricing";
import { TRIAL_DAILY_OUTBOUND_CAP } from "./outbound-gate";
import type { PlanState } from "@/db/schema";
import { INVITE_TTL_HOURS } from "./invite-expiry";
// An invite's button carries its secret (28 Nov 2026); the link is built here
// from the secret, so no caller can send a bare /sign-up link by mistake.
import { inviteLinkUrl } from "./invite-link";
import { APP_URL } from "./config";
import { sendFrom, sentFrom, type Sender } from "./sender";
import { retireSender } from "./sending-domain-store";

/**
 * Resend wrapper. Replies are sent as real email from the workspace's own
 * address, or from Postbox's under its name when it has none or Resend refuses
 * it (lib/sender.ts), with a per-ticket Reply-To so the customer's response
 * threads back into the same ticket. Everything below sendReplyEmail is
 * Postbox's own mail and always comes from Postbox.
 *
 * In development without a real RESEND_API_KEY we skip the network call and
 * report `sent: false` so the dashboard keeps working (the outbound message is
 * still saved by the caller).
 *
 * ── WHY THE USAGE COUNTER LIVES HERE AND NOT IN THE CALLERS ──
 * Ticket replies, notifications, signup confirmations, the welcome email and
 * team invites all send through this module. Metering at each of those means
 * a metering gap every time a sixth is added, and a gap in this counter is a
 * bill we pay and do not charge for. So it is counted here, and the workspace
 * is a parameter. A caller that omits it is asserting "this is not a tenant's
 * mail" — true of exactly one case, an operator inviting somebody into a
 * workspace from the admin console.
 *
 * ── ONE PATH DOES NOT COME THROUGH HERE ──
 * lib/auto-reply-send.ts calls Resend directly, because it needs its own
 * RFC 3834 headers and its own per-ticket reply-to. It counts its own send.
 * A third path must do the same. "Everything goes through lib/email.ts" is
 * very nearly true, and has been false since the auto-reply landed — which is
 * exactly the shape of nearly-true claim that produces an unmetered send.
 *
 * Accepted cost: this module now reaches the database, where before it only
 * reached Resend. Worth it for a count that cannot silently miss a path.
 * `recordUsage` swallows its own errors, so a counter that cannot be written
 * never turns into an email that was not sent.
 */

function hasKey(): boolean {
  const key = process.env.RESEND_API_KEY;
  return !!key && key !== "re_placeholder";
}

export type SendResult = { sent: boolean; id?: string; error?: string };

/**
 * An email from a workspace to one person. `from` and `backupFrom` are what
 * senderFor (lib/sender.ts) gives: whole From headers, the workspace's name
 * already on them. Required, both of them, so a caller cannot send on a
 * workspace's behalf and leave out what happens when its own address fails.
 */
export async function sendReplyEmail(input: Sender & {
  to: string;
  subject: string;
  text: string;
  /**
   * Optional HTML part. Omitted for ticket replies on purpose — those should
   * read as a message from a person, and a styled shell is what makes a reply
   * look like a mailout. The welcome email (lib/welcome-store.ts) sets it,
   * because that one IS a mailout and should look like the newsletter it
   * introduces.
   */
  html?: string;
  replyTo: string;
  /** Files to go with it. lib/attachments.ts says how much one may carry. */
  files?: { filename: string; bytes: Uint8Array }[];
  /**
   * Email threading. inReplyTo/references must be REAL delivered Message-IDs
   * (the customer's own, or ours learned from their replies) — SES overwrites
   * any Message-ID we set ourselves, so fabricated ids never thread.
   */
  threading?: {
    inReplyTo?: string;
    references?: string[];
  };
  /**
   * Extra headers, merged after the threading ones. `List-Unsubscribe` and
   * `List-Unsubscribe-Post` travel this way: any marketing mail sent through
   * this function needs them, and they are not threading.
   */
  headers?: Record<string, string>;
  /**
   * Whose monthly allowance this spends. Omit only for mail that is not a
   * tenant's — see the header. A successful send without one is invisible to
   * the cap.
   */
  workspaceId?: number;
}): Promise<SendResult> {
  if (!hasKey()) {
    console.warn(
      "[email] RESEND_API_KEY not configured — skipping actual send.",
    );
    return { sent: false, error: "Email sending is not configured." };
  }

  const resend = new Resend(process.env.RESEND_API_KEY);
  const headers: Record<string, string> = {};
  if (input.threading?.inReplyTo) {
    headers["In-Reply-To"] = input.threading.inReplyTo;
  }
  if (input.threading?.references?.length) {
    headers["References"] = input.threading.references.join(" ");
  }
  Object.assign(headers, input.headers ?? {});
  const attachments = input.files?.map((f) => ({
    filename: f.filename,
    content: Buffer.from(f.bytes).toString("base64"),
  }));

  const { data, error } = await sendFrom(
    input,
    (from) =>
      resend.emails.send({
        from,
        to: [input.to],
        subject: input.subject,
        text: input.text,
        ...(input.html ? { html: input.html } : {}),
        ...(attachments?.length ? { attachments } : {}),
        replyTo: input.replyTo,
        headers: { ...sentFrom(from), ...headers },
      }),
    retireSender,
  );

  if (error) {
    /*
      A cap being hit and an address being wrong are opposite problems and
      must not share a log line: one is ours, affects every tenant and
      clears by itself; the other is one customer's and usually does not.
      See isProviderRateLimit.
    */
    if (isProviderRateLimit(error)) {
      console.error(
        "[email] send REFUSED BY THE PROVIDER'S RATE LIMIT — every tenant's transactional mail is affected:",
        error,
      );
    } else {
      console.error("[email] send failed:", error);
    }
    return { sent: false, error: error.message };
  }
  if (input.workspaceId !== undefined) {
    await recordUsage(input.workspaceId, "emails_sent", 1);
  }
  // Platform-wide, not per workspace: the daily ceiling belongs to the shared
  // provider account. See lib/email-quota.ts.
  await recordTransactionalSend();
  return { sent: true, id: data?.id };
}

/**
 * Heads-up to the workspace's people when a customer writes in — a new
 * ticket or a reply on an existing one. Without this, tickets sit unseen
 * until someone happens to open the dashboard.
 */
export async function sendTicketNotification(input: {
  to: string[];
  workspaceName: string;
  kind: "new" | "reply";
  ticketId: number;
  subject: string;
  customerName: string;
  preview: string;
  ticketUrl: string;
  from: string;
  /** Whose allowance this spends. See the header. */
  workspaceId?: number;
}): Promise<SendResult> {
  if (!hasKey() || input.to.length === 0) {
    return { sent: false, error: "Email sending is not configured." };
  }

  const isNew = input.kind === "new";
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await resend.emails.send({
    from: `Postbox <${input.from}>`,
    to: input.to,
    subject: `${isNew ? "New ticket" : "New reply"}: ${input.subject}`,
    text: `${input.customerName} ${isNew ? "opened a new ticket" : "replied to a ticket"} in ${input.workspaceName}:

"${input.preview}"

Reply from your inbox:
${input.ticketUrl}

— Postbox`,
  });

  if (error) {
    /*
      A cap being hit and an address being wrong are opposite problems and
      must not share a log line: one is ours, affects every tenant and
      clears by itself; the other is one customer's and usually does not.
      See isProviderRateLimit.
    */
    if (isProviderRateLimit(error)) {
      console.error(
        "[email] notification send REFUSED BY THE PROVIDER'S RATE LIMIT — every tenant's transactional mail is affected:",
        error,
      );
    } else {
      console.error("[email] notification send failed:", error);
    }
    return { sent: false, error: error.message };
  }
  // Per RECIPIENT, not per call. One API request carrying ten addresses is ten
  // emails on the bill, and a Business workspace with ten people on it spends
  // most of its allowance here rather than on campaigns.
  if (input.workspaceId !== undefined) {
    await recordUsage(input.workspaceId, "emails_sent", input.to.length);
  }
  // One API call, several addresses, several emails against the daily cap.
  for (let i = 0; i < input.to.length; i += 1) await recordTransactionalSend();
  return { sent: true, id: data?.id };
}

/**
 * Tell Postbox's operators that somebody asked for access (/no-access, 21 Nov
 * 2026). Without it a request waits until somebody happens to open the
 * console, and the requester has been told they will hear back.
 *
 * Plain text, to the operators only. The note is the requester's own words
 * and goes in as text; Reply-To is the requester, so answering the email
 * reaches them.
 */
export async function sendAccessRequestAlert(input: {
  to: string[];
  from: string;
  requesterEmail: string;
  businessName: string;
  message: string | null;
  consoleUrl: string;
}): Promise<SendResult> {
  if (!hasKey() || input.to.length === 0) {
    return { sent: false, error: "Email sending is not configured." };
  }

  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await resend.emails.send({
    from: `Postbox <${input.from}>`,
    to: input.to,
    replyTo: input.requesterEmail,
    subject: `Access request: ${input.businessName}`,
    text: `${input.requesterEmail} asked for a Postbox workspace for ${input.businessName}.
${input.message ? `\nTheir note:\n${input.message}\n` : ""}
Approve or decline it here:
${input.consoleUrl}

Replying to this email reaches them.

— Postbox`,
  });

  if (error) {
    if (isProviderRateLimit(error)) {
      console.error(
        "[email] access-request alert REFUSED BY THE PROVIDER'S RATE LIMIT — every tenant's transactional mail is affected:",
        error,
      );
    } else {
      console.error("[email] access-request alert failed:", error);
    }
    return { sent: false, error: error.message };
  }
  for (let i = 0; i < input.to.length; i += 1) await recordTransactionalSend();
  return { sent: true, id: data?.id };
}

/**
 * Tell the operators about a new "Report a bug" (account menu, 22 Nov 2026),
 * so it is read the same day rather than when somebody next opens the
 * console. Shaped like sendAccessRequestAlert: plain text, the reporter's own
 * words as text, Reply-To the reporter so answering reaches them.
 */
export async function sendBugReportAlert(input: {
  to: string[];
  from: string;
  reporterEmail: string;
  workspaceName: string | null;
  message: string;
  page: string | null;
  consoleUrl: string;
}): Promise<SendResult> {
  if (!hasKey() || input.to.length === 0) {
    return { sent: false, error: "Email sending is not configured." };
  }

  const where = input.workspaceName ?? "no workspace";
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await resend.emails.send({
    from: `Postbox <${input.from}>`,
    to: input.to,
    replyTo: input.reporterEmail,
    subject: `Bug report: ${where}`,
    text: `${input.reporterEmail} (${where}) reported a bug${input.page ? ` on ${input.page}` : ""}:

${input.message}

Read it and mark it fixed here:
${input.consoleUrl}

Replying to this email reaches them.

— Postbox`,
  });

  if (error) {
    if (isProviderRateLimit(error)) {
      console.error(
        "[email] bug-report alert REFUSED BY THE PROVIDER'S RATE LIMIT — every tenant's transactional mail is affected:",
        error,
      );
    } else {
      console.error("[email] bug-report alert failed:", error);
    }
    return { sent: false, error: error.message };
  }
  for (let i = 0; i < input.to.length; i += 1) await recordTransactionalSend();
  return { sent: true, id: data?.id };
}


/**
 * The layout every email Postbox sends its OWN clients wears: the invites
 * and the trial notices (inline styles only — email clients).
 *
 * ── THE COLOURS HERE ARE MEASURED, NOT PICKED ──
 * Every pairing below is asserted in tests/email-colour.test.ts. Three of them
 * failed AA when they were first measured on 6 Sep 2026, in the first email a
 * new client ever receives from Postbox:
 *
 *  - White on the brand orange #d6552f was 4.04:1 — the "Set up your inbox"
 *    button, which is the single action this email exists to produce, and the
 *    logo tile beside it. The ground is now #c14d2a: 4.81:1, and near enough
 *    the same orange that nothing about the design changed.
 *  - #a49a89 at 13px was 2.78:1 on the white card.
 *  - #b3a999 at 12px was 2.19:1 on the page — the worst measured anywhere in
 *    the product.
 *
 * Both greys are now #746d61, which clears on the white card (5.12:1) and on
 * the #faf8f4 page (4.83:1), so the small print does not need two values to
 * keep track of.
 *
 * ── AND AAA, AND THE CURRENT BRAND, FROM 28 NOV 2026 ──
 * The product is held to AAA and this email was held to AA: the button at
 * 4.81:1, the body at 6.93:1, the small print at 5.12:1. It also still wore
 * the retired terracotta. Now: Postbox green #174a33 under white (10.18:1)
 * for the button and the tile, body #4a443b (9.63:1), small print #57503f
 * (8.00:1 on the card, 7.54:1 on the page — the newsletter's small print
 * too), and the address chip in the green on #e4eee8 (8.57:1). It also had
 * no <head> at all and no lang: it has both now, with a <title>.
 *
 * ── ONE LAYOUT, SINCE 28 NOV 2026 ──
 * It was the invite's own markup until the trial notices needed the same
 * frame. Shared rather than copied, so a colour cannot be fixed in one and
 * left in the other, and the colour test reads one function. Every string
 * that reaches it is escaped by the caller; `paragraphs` and `steps` are
 * HTML for that reason, and nothing here interpolates raw input.
 *
 * An email has no cascade and no second chance: whatever hex ships is what a
 * stranger reads. Do not add a colour here without adding it to that test.
 */
function clientEmailHtml(input: {
  /** <title> and the h1. Escaped HTML. */
  title: string;
  /** The inbox preview line. Escaped HTML. */
  preheader: string;
  /** Paragraphs above the address chip. Escaped HTML each. */
  paragraphs: string[];
  /** The address the person must sign in with, shown as a chip. Escaped. */
  chip?: string;
  cta: { href: string; label: string };
  /** A short numbered list under the button: "once you're in". */
  steps?: { heading: string; items: string[] };
  /** Paragraphs under the steps, before "just reply". Escaped HTML each. */
  after?: string[];
}): string {
  const para = (html: string, margin = "0 0 18px") =>
    `<p style="margin:${margin};font:400 14.5px/1.65 Arial,sans-serif;color:#4a443b;">
              ${html}
            </p>`;
  const lead = input.paragraphs
    .map((p, i) =>
      para(p, input.chip && i === input.paragraphs.length - 1 ? "0 0 8px" : "0 0 18px"),
    )
    .join("\n            ");
  const chip = input.chip
    ? `<p style="margin:0 0 24px;">
              <span style="display:inline-block;background:#e4eee8;border:1px solid #cfe0d6;border-radius:8px;padding:8px 14px;font:600 14px Arial,sans-serif;color:#174a33;">${input.chip}</span>
            </p>`
    : "";
  const steps = input.steps
    ? `<p style="margin:26px 0 6px;font:700 14.5px/1.65 Arial,sans-serif;color:#26221d;">${input.steps.heading}</p>
            <ol style="margin:0 0 18px;padding-left:22px;font:400 14.5px/1.65 Arial,sans-serif;color:#4a443b;">
              ${input.steps.items.map((s) => `<li style="margin:0 0 6px;">${s}</li>`).join("\n              ")}
            </ol>`
    : "";
  const after = (input.after ?? []).map((p) => para(p)).join("\n            ");
  return `<!doctype html>
<html lang="${EMAIL_LANG}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <title>${input.title}</title>
  </head>
  <body style="margin:0;padding:0;background:#faf8f4;">
    <div style="display:none;max-height:0;overflow:hidden;">${input.preheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf8f4;padding:32px 16px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
          <tr><td style="padding:0 8px 18px;">
            <table role="presentation" cellpadding="0" cellspacing="0"><tr>
              <td style="width:34px;height:34px;background:#174a33;border-radius:9px;text-align:center;vertical-align:middle;font:800 18px Arial,sans-serif;color:#ffffff;">p</td>
              <td style="padding-left:10px;font:700 19px Arial,sans-serif;color:#26221d;">postbox</td>
            </tr></table>
          </td></tr>
          <tr><td style="background:#ffffff;border:1px solid #e7e1d7;border-radius:16px;padding:32px;">
            <h1 style="margin:0 0 14px;font:700 21px/1.35 Arial,sans-serif;color:#26221d;">${input.title}</h1>
            ${lead}
            ${chip}
            <table role="presentation" cellpadding="0" cellspacing="0"><tr>
              <td style="background:#174a33;border-radius:10px;">
                <a href="${input.cta.href}" style="display:inline-block;padding:13px 26px;font:600 15px Arial,sans-serif;color:#ffffff;text-decoration:none;">${input.cta.label} &rarr;</a>
              </td>
            </tr></table>
            ${steps}
            ${after}
            <p style="margin:26px 0 0;font:400 13px/1.6 Arial,sans-serif;color:#57503f;">
              Any questions, just reply to this email.
            </p>
          </td></tr>
          <tr><td style="padding:18px 8px 0;font:400 12px Arial,sans-serif;color:#57503f;">
            &mdash; Postbox &middot; postbox.help
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

/**
 * Which invite this is. Three people get one, and until 28 Nov 2026 all
 * three got the owner's "Set up your inbox":
 *  - "client": an operator created the workspace for them (or resent it).
 *  - "approved": an operator approved their access request. They already
 *    have a login, and there is no invite to expire.
 *  - "teammate": an owner (or member) added them from Settings → Team. The
 *    business is already set up; their job is to sign in and answer.
 */
export type InviteKind = "client" | "approved" | "teammate";

/**
 * Who an invite goes to, and what differs by kind: a "client" or "teammate"
 * invite carries the SECRET of its link (lib/invite-link.ts), and the claim
 * needs it, so the type will not let one be sent without it.
 * An "approved" request has no invite to claim — the workspace is already on
 * the requester's own login — so its button is simply the inbox.
 *
 * A "client" invite also names the workspace's `plan`, because it states the
 * terms (29 Dec 2026). Until then every one promised the free trial, and the
 * first beta tester was told theirs would end. An approved request
 * always starts on the trial.
 */
export type InviteEmail = {
  to: string;
  businessName: string;
  from: string;
  inviterEmail: string;
} & (
  | { kind: "client"; secret: string; plan: PlanState }
  | { kind: "teammate"; secret: string }
  | { kind: "approved" }
);

/** Where the invite's button goes. */
function inviteHref(input: InviteEmail): string {
  return input.kind === "approved" ? `${APP_URL}/inbox` : inviteLinkUrl(input.secret);
}

/**
 * The trial in one sentence, from the constants: TRIAL_DAYS and
 * TRIAL_LIMITS in lib/pricing.ts. Never a typed number.
 */
export function trialTermsLine(startsAt: "first_sign_in" | "today"): string {
  const from = startsAt === "today" ? "from today" : "from the day you first sign in";
  return (
    `Your free trial runs for ${TRIAL_DAYS} days ${from}, with room for ` +
    `${TRIAL_LIMITS.tickets} conversations, ${TRIAL_LIMITS.subscribers} subscribers ` +
    `and ${TRIAL_LIMITS.emails} emails. No card needed.`
  );
}

/**
 * A beta tester's terms, from BETA_LIMITS in lib/pricing.ts and the daily cap
 * in lib/outbound-gate.ts. The daily cap was missing until 31 Dec 2026, and
 * it is the one a busy day meets first: 1,500 a month sounds like plenty.
 */
function betaTermsLine(): string {
  const n = (value: number) => value.toLocaleString("en-GB");
  return (
    "You're a beta tester, so Postbox is free, with no end date. You have room for " +
    `${n(BETA_LIMITS.seats)} people and ${n(BETA_LIMITS.subscribers)} subscribers. Each month you can ` +
    `send up to ${n(BETA_LIMITS.newslettersPerMonth)} newsletters, and ` +
    `${n(BETA_LIMITS.emails)} emails in all. Each day that can include up to ` +
    `${n(TRIAL_DAILY_OUTBOUND_CAP)} replies and ${n(TRIAL_DAILY_OUTBOUND_CAP)} automatic emails, ` +
    "such as auto-replies. No card needed."
  );
}

/**
 * What a client's invite says about paying. Nothing for a workspace given a
 * paid plan before its first sign-in (a resent invite can find one): there is
 * no trial to describe, and Settings → Billing shows what they have.
 */
function clientTerms(plan: PlanState): string[] {
  if (plan === "trial") return [trialTermsLine("first_sign_in")];
  if (plan === "beta") return [betaTermsLine()];
  return [];
}

/** The three things to do once in, as plain text. Shared by both parts. */
const OWNER_STEPS = [
  "Connect your website's contact form: Settings, then Website & email, has the steps for Wix, Squarespace, Shopify, WordPress and more.",
  "Forward your support email to your Postbox address, so customer emails arrive in the same place.",
  "Send yourself a test: email your Postbox address from your phone and watch it arrive as a conversation.",
];

/** What each kind of invite says, in plain text. The HTML escapes it. */
function inviteContent(input: InviteEmail): {
  subject: string;
  title: string;
  preheader: string;
  intro: string;
  signIn: string;
  cta: string;
  steps: string[] | null;
  /** The plan's terms, then (for an invite that expires) how long it works. */
  after: string[];
} {
  const b = input.businessName;
  // The link is what connects the sign-up to the invite (lib/invite-link.ts),
  // so it has to be opened where the sign-up happens.
  const expiry =
    `Open the link on the device you'll sign up on. It works for ${INVITE_TTL_HOURS} hours. After that, ` +
    (input.kind === "teammate"
      ? `ask ${input.inviterEmail} to send a new one.`
      : "reply to this email and we'll send a new one.");

  if (input.kind === "teammate") {
    return {
      subject: `${b} has added you to their Postbox inbox`,
      title: `${b} has added you to their Postbox inbox`,
      preheader: `${input.inviterEmail} has added you to the ${b} inbox on Postbox.`,
      intro: `${input.inviterEmail} has added you to the ${b} inbox on Postbox, where the business's customer emails and website messages arrive and are answered. You'll see every conversation and reply as ${b}.`,
      signIn: "Sign up using this email address — that's how your account finds the inbox:",
      cta: "Join the inbox",
      steps: null,
      after: [expiry],
    };
  }
  if (input.kind === "approved") {
    return {
      subject: `You're in: your ${b} support inbox is ready`,
      title: `Your ${b} support inbox is ready`,
      preheader: `Your request was approved — your ${b} support inbox is ready.`,
      intro: `Your request for Postbox has been approved, and a support inbox has been set up for ${b} — a simple place where your website's contact-form messages and customer emails become conversations you can reply to.`,
      signIn: "Sign in with the same email address you used to ask:",
      cta: "Open your inbox",
      steps: OWNER_STEPS,
      after: [trialTermsLine("today")],
    };
  }
  return {
    subject: `Your ${b} support inbox is ready`,
    title: `Your ${b} support inbox is ready`,
    preheader: `Your ${b} support inbox is ready — sign up to start replying to customers.`,
    intro: `A support inbox has been set up for ${b} on Postbox — a simple place where your website's contact-form messages and customer emails become conversations you can reply to.`,
    signIn: "Sign up using this email address — that's how your account connects to your inbox:",
    cta: "Set up your inbox",
    steps: OWNER_STEPS,
    after: [...clientTerms(input.plan), expiry],
  };
}

/** The invite's HTML part. Every value is escaped here, once. */
function inviteHtml(input: InviteEmail): string {
  const c = inviteContent(input);
  const bold = (s: string) =>
    escapeHtml(s).replace(
      escapeHtml(input.businessName),
      `<b style="color:#26221d;">${escapeHtml(input.businessName)}</b>`,
    );
  return clientEmailHtml({
    title: escapeHtml(c.title),
    preheader: escapeHtml(c.preheader),
    paragraphs: [bold(c.intro), escapeHtml(c.signIn)],
    chip: escapeHtml(input.to),
    cta: { href: escapeHtml(inviteHref(input)), label: escapeHtml(c.cta) },
    steps: c.steps
      ? { heading: "Once you&rsquo;re in", items: c.steps.map(escapeHtml) }
      : undefined,
    after: c.after.map(escapeHtml),
  });
}

/** The invite's plain-text part, saying exactly what the HTML says. */
function inviteText(input: InviteEmail): string {
  const c = inviteContent(input);
  const lines = [
    "Hi,",
    "",
    c.intro,
    "",
    `${c.signIn.replace(/:$/, "")}: ${input.to}`,
    "",
    `${c.cta}: ${inviteHref(input)}`,
  ];
  if (c.steps) {
    lines.push("", "Once you're in:", ...c.steps.map((s, i) => `${i + 1}. ${s}`));
  }
  for (const p of c.after) lines.push("", p);
  lines.push("", "Any questions, just reply to this email.", "", "— Postbox");
  return lines.join("\n");
}

/**
 * An invitation into a workspace: an operator-created client, an approved
 * access request, or a teammate. Tells them to sign up WITH THIS EMAIL; a
 * client's or teammate's button is the invite link with its secret, which
 * the claim also needs (InviteEmail). `kind` decides every sentence. Reply-To
 * is the inviting person, so questions come back to a human.
 *
 * The link is in the email only: never log `input` or the rendered parts.
 */
export async function sendInviteEmail(input: InviteEmail): Promise<SendResult> {
  if (!hasKey()) {
    console.warn("[email] RESEND_API_KEY not configured — skipping invite.");
    return { sent: false, error: "Email sending is not configured." };
  }

  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await resend.emails.send({
    from: `Postbox <${input.from}>`,
    to: [input.to],
    subject: inviteContent(input).subject,
    html: inviteHtml(input),
    // Plain-text fallback for clients that don't render HTML.
    text: inviteText(input),
    replyTo: input.inviterEmail,
  });

  if (error) {
    /*
      A cap being hit and an address being wrong are opposite problems and
      must not share a log line: one is ours, affects every tenant and
      clears by itself; the other is one customer's and usually does not.
      See isProviderRateLimit.
    */
    if (isProviderRateLimit(error)) {
      console.error(
        "[email] invite send REFUSED BY THE PROVIDER'S RATE LIMIT — every tenant's transactional mail is affected:",
        error,
      );
    } else {
      console.error("[email] invite send failed:", error);
    }
    return { sent: false, error: error.message };
  }
  await recordTransactionalSend();
  return { sent: true, id: data?.id };
}

/**
 * What the trial-ending notice says (lib/trial-reminder.ts decides when).
 * Plain text; the HTML escapes it.
 */
function trialEndingContent(input: {
  businessName: string;
  daysLeft: number;
  endsAt: Date;
}): { subject: string; title: string; paragraphs: string[]; keeps: string[] } {
  const when =
    input.daysLeft <= 1 ? "tomorrow" : `in ${input.daysLeft} days`;
  const date = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Europe/London",
  }).format(input.endsAt);
  return {
    subject: `Your Postbox trial ends ${when}`,
    title: `Your Postbox trial ends ${when}`,
    paragraphs: [
      `The free trial for ${input.businessName} ends on ${date}. Choose a plan before then to keep sending newsletters.`,
    ],
    keeps: [
      "Whatever you decide, messages from your website and your email keep arriving, and you can reply to every one. Nothing is deleted.",
      "Newsletters and welcome emails stop until you choose a plan.",
    ],
  };
}

/**
 * The notice a client gets 7 days and 1 day before their trial ends
 * (28 Nov 2026; until then only the in-app banner said so, and only to
 * somebody who happened to sign in that week).
 *
 * Postbox's own mail to its client, like an invite: it does not ask
 * checkOutbound, and is not metered against the workspace — only against the
 * provider's daily ceiling, like every transactional send.
 */
export async function sendTrialEndingEmail(input: {
  to: string;
  businessName: string;
  daysLeft: number;
  endsAt: Date;
  billingUrl: string;
  from: string;
  replyTo: string;
}): Promise<SendResult> {
  if (!hasKey()) {
    console.warn("[email] RESEND_API_KEY not configured — skipping trial notice.");
    return { sent: false, error: "Email sending is not configured." };
  }
  const c = trialEndingContent(input);
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await resend.emails.send({
    from: `Postbox <${input.from}>`,
    to: [input.to],
    subject: c.subject,
    html: clientEmailHtml({
      title: escapeHtml(c.title),
      preheader: escapeHtml(c.paragraphs[0]!),
      paragraphs: c.paragraphs.map(escapeHtml),
      cta: { href: escapeHtml(input.billingUrl), label: "Choose a plan" },
      after: c.keeps.map(escapeHtml),
    }),
    text: [
      "Hi,",
      "",
      ...c.paragraphs,
      "",
      `Choose a plan: ${input.billingUrl}`,
      ...c.keeps.flatMap((p) => ["", p]),
      "",
      "Any questions, just reply to this email.",
      "",
      "— Postbox",
    ].join("\n"),
    replyTo: input.replyTo,
  });
  if (error) {
    if (isProviderRateLimit(error)) {
      console.error(
        "[email] trial notice REFUSED BY THE PROVIDER'S RATE LIMIT — every tenant's transactional mail is affected:",
        error,
      );
    } else {
      console.error("[email] trial notice failed:", error);
    }
    return { sent: false, error: error.message };
  }
  await recordTransactionalSend();
  return { sent: true, id: data?.id };
}
