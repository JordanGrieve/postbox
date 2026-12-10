import { isUnpaid } from "./pricing";
import { describeBlock, type BlockedReason, type Entitlement } from "./trial";
import { checkAllowance, emailAllowance } from "./usage";

/**
 * May this workspace send mail it authors, right now? The pure half.
 *
 * No database, no clock of its own. lib/outbound-gate-store.ts reads the
 * numbers, claims the day's slot and calls this; every send path a tenant can
 * cause asks THAT module, and nothing else decides.
 *
 * ── WHY THERE IS ONE HOME ──
 * Until 28 Nov 2026 the only gate was in the campaign send loop. A security
 * review found the rest open: the welcome email went out after a trial had
 * ended and on plans with no newsletter at all; ticket replies were limited
 * to 30 a minute and nothing else, to any address a tenant's own public form
 * had created a ticket for; auto-replies likewise. Every tenant sends from
 * replies@postbox.help through one Resend account, so a trial scripting its
 * own signup endpoint with a scraped list would mail every address the
 * tenant's HTML from our domain — and on Resend's free plan
 * (PROVIDER_DAILY_CAP) stop every other tenant's mail for the day. Each path
 * had a gate-shaped hole because each path had its own idea of a gate.
 *
 * ── WHAT IS NEVER BLOCKED ──
 * Receiving. Inbound mail and form submissions are not sends and never reach
 * this module (lib/trial.ts, "THE RULE THAT MATTERS MOST").
 *
 * Replies and acknowledgements are not blocked by BILLING either: an expired
 * trial must not stop a business answering the customer in front of it. They
 * are held only by an operator's pause and, on a trial, by the daily cap
 * below — a ceiling far above what answering real enquiries needs and far
 * below what a spam run does.
 */

/** Every kind of mail a tenant can cause to leave. */
export type OutboundKind =
  /** An agent's reply in a conversation. */
  | "reply"
  /** The automatic acknowledgement of a new enquiry. */
  | "auto_reply"
  /** The double opt-in confirmation link, when an operator has required one. */
  | "confirmation"
  /** The welcome email to a new subscriber, and its test send. */
  | "welcome"
  /** A campaign sent to the viewer's own address. */
  | "test_send"
  /** A campaign batch, from "Send now" or the scheduled sweep. */
  | "campaign"
  /** A team invitation. */
  | "team_invite";

type OutboundPolicy = {
  /**
   * Stops for billing: an ended trial, a lapsed card, a plan without
   * newsletters, or this month's email allowance spent. Marketing mail only.
   */
  billing: boolean;
  /**
   * Which of the day's two counts it goes in, which a trial caps; false for
   * neither. See DailyLane.
   */
  daily: DailyLane | false;
};

/**
 * The two daily counts a trial is capped on, kept apart (28 Nov 2026,
 * review of this gate).
 *
 * `replies` is mail a signed-in person wrote and sent: a reply, a test send.
 * `automatic` is mail a stranger can trigger: a welcome, a confirmation, an
 * auto-reply, each set off by anyone posting to the workspace's public form
 * or signup key, both of which sit in its website's HTML. In one bucket, 25
 * scripted signups would use up the day and every reply the business then
 * wrote would be refused until midnight — a stranger ending somebody else's
 * support for them. Apart, the worst a stranger can do is stop the automatic
 * mail; the business can still answer its customers.
 */
export type DailyLane = "replies" | "automatic";
export const DAILY_LANES = ["replies", "automatic"] as const satisfies readonly DailyLane[];

/**
 * Which rules apply to which kind.
 *
 * `welcome: billing` reverses a decision, on purpose and with Jordan's
 * agreement (28 Nov 2026). The welcome used to be "never blocked for billing"
 * on the grounds that it is one message to one person who just asked for it.
 * That is true of a real signup and false of a scraped list pushed through a
 * public endpoint, and the welcome is marketing content from our domain
 * either way. The SUBSCRIBER is still recorded when it stops; only the email
 * is skipped, and the newsletter overview says so.
 *
 * `confirmation` is in the daily count although its words are ours: it goes
 * to whatever address a public form posts, which is the same abuse with a
 * different template. It is not billing-blocked, because a confirmation that
 * never arrives is a signup that never completes, and signups are never
 * blocked for billing.
 *
 * `campaign` is out of the daily count because it has its own ceiling — the
 * monthly allowance, spent partially batch by batch in sendCampaignBatch —
 * and leaves from the marketing domain, not replies@.
 *
 * `team_invite` is out of both: the plan's seat limit already bounds it to a
 * handful. An operator's pause still stops it.
 */
export const OUTBOUND_POLICY = {
  reply: { billing: false, daily: "replies" },
  auto_reply: { billing: false, daily: "automatic" },
  confirmation: { billing: false, daily: "automatic" },
  welcome: { billing: true, daily: "automatic" },
  test_send: { billing: true, daily: "replies" },
  campaign: { billing: true, daily: false },
  team_invite: { billing: false, daily: false },
} as const satisfies Record<OutboundKind, OutboundPolicy>;

/**
 * Tenant-authored emails a TRIAL workspace may send in one UTC day, in EACH
 * of the two lanes (DailyLane).
 *
 * 25 a lane, so one trial can spend at most half of the shared provider's
 * daily ceiling (PROVIDER_DAILY_CAP, 100 on Resend Free) across both — while
 * a lane still covers a dozen enquiries answered and a dozen acknowledged,
 * more than a business evaluating Postbox receives in a day.
 *
 * A literal rather than a fraction of PROVIDER_DAILY_CAP, because moving to
 * Resend Pro raises that constant to a monthly figure divided by thirty and
 * this cap must not rise with it: it exists to bound what a stranger can do
 * with a free account, not to share out our allowance.
 * tests/outbound-gate.test.ts fails if both lanes together ever exceed half
 * the provider's ceiling.
 *
 * A beta tester has the same cap (10 Dec 2026): no card has been taken for
 * that account either. Paid and comped workspaces are counted in the same
 * buckets and never refused by them.
 */
export const TRIAL_DAILY_OUTBOUND_CAP = 25;

/** The cap for this workspace, or null when it is counted but not capped. */
export function dailyCapFor(entitlement: Entitlement | null): number | null {
  // Null entitlement means the row could not be found, which
  // getWorkspaceEntitlement documents as "do not block".
  if (!entitlement) return null;
  return isUnpaid(entitlement.plan) ? TRIAL_DAILY_OUTBOUND_CAP : null;
}

/**
 * The rate_limits bucket holding one workspace's count in one lane for one
 * UTC day.
 *
 * The date is in the KEY, like providerDayBucket in lib/email-quota.ts, so a
 * new day is a new row and the count resets at midnight UTC rather than 24
 * hours after the day's first send. pruneRateLimits clears yesterday's.
 */
export function outboundDayBucket(workspaceId: number, lane: DailyLane, now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `outbound:ws:${workspaceId}:${lane}:${y}-${m}-${d}`;
}

export type OutboundRefusal =
  | { reason: "paused" }
  | { reason: "billing"; blocked: BlockedReason }
  | { reason: "allowance_spent"; allowance: number }
  | { reason: "daily_cap"; cap: number }
  /**
   * Something needed to decide could not be read. Refused rather than
   * allowed, for the reason usedThisMonth gives: an unreadable counter must
   * never mean "unlimited".
   */
  | { reason: "unavailable" };

export type OutboundDecision =
  | {
      ok: true;
      /**
       * Emails left this month, for a billing kind; null for the others,
       * which this allowance does not hold back.
       */
      monthlyRemaining: number | null;
    }
  | { ok: false; refusal: OutboundRefusal };

/**
 * Everything except the day's count, which has to be claimed atomically and
 * so is the store's job.
 *
 * Order matters, and is the order a person needs to hear about it: a pause
 * is Postbox's decision and nothing the client does will lift it, so it is
 * reported ahead of a trial having ended.
 */
export function decideOutbound(input: {
  kind: OutboundKind;
  paused: boolean;
  entitlement: Entitlement | null;
  /**
   * This month's emails_sent. Read only for a billing kind; "unreadable"
   * when the read threw.
   */
  usedThisMonth: number | "unreadable" | null;
}): OutboundDecision {
  if (input.paused) return { ok: false, refusal: { reason: "paused" } };

  const policy = OUTBOUND_POLICY[input.kind];
  if (!policy.billing) return { ok: true, monthlyRemaining: null };

  const e = input.entitlement;
  if (e && !e.maySendCampaigns) {
    return {
      ok: false,
      // blockedReason is set whenever maySendCampaigns is false (lib/trial.ts);
      // the fallback is for the type, and names the commonest real case.
      refusal: { reason: "billing", blocked: e.blockedReason ?? "trial_expired" },
    };
  }

  if (input.usedThisMonth === "unreadable" || input.usedThisMonth === null) {
    return { ok: false, refusal: { reason: "unavailable" } };
  }
  // A missing entitlement is judged as a trial, the way sendCampaignBatch
  // always has: the smallest allowance, never "unlimited".
  const allowance = emailAllowance(e?.plan ?? "trial");
  const left = checkAllowance(input.usedThisMonth, allowance);
  if (left.exhausted) {
    return { ok: false, refusal: { reason: "allowance_spent", allowance } };
  }
  return { ok: true, monthlyRemaining: left.remaining };
}

/**
 * What the client is told when Postbox has paused their sending, wherever it
 * is said. Never the operator's own reason (see the schema note on
 * sending_paused_reason).
 */
export const SENDING_PAUSED_NOTICE =
  "Postbox has paused sending from this workspace, so replies, newsletters and automatic emails are not going out.";

/** The account holder's wording for a refusal. Names what they can do. */
export function describeOutboundRefusal(
  refusal: OutboundRefusal,
  /** PUBLIC_CONTACT_EMAIL, passed in so this file stays free of config. */
  contactEmail: string,
): string {
  switch (refusal.reason) {
    case "paused":
      return `${SENDING_PAUSED_NOTICE} Nothing was sent. Your inbox is still receiving messages. Email ${contactEmail} and we'll sort it out with you.`;
    case "billing":
      return describeBlock(refusal.blocked);
    case "allowance_spent":
      return `This workspace has sent this month's ${refusal.allowance.toLocaleString("en-GB")} emails, so nothing more can go out until the 1st. Choose a plan with a bigger allowance to send more sooner.`;
    case "daily_cap":
      return `A workspace on a free trial or beta testing can send ${refusal.cap} emails a day, and today's have been used, so this one was not sent. It resets at midnight UTC, or choose a plan to lift the limit. Your inbox is still receiving messages.`;
    case "unavailable":
      return "Postbox could not check whether this workspace may send right now, so nothing was sent. Try again in a minute.";
  }
}

/** The HTTP status a route answers a refusal with. */
export function refusalStatus(refusal: OutboundRefusal): number {
  switch (refusal.reason) {
    case "paused":
      return 403;
    case "billing":
    case "allowance_spent":
      return 402;
    case "daily_cap":
      return 429;
    case "unavailable":
      return 503;
  }
}

/**
 * One line for the newsletter overview, beside the welcome email, while it is
 * not going out. The subscriber is still added either way, and the line says
 * so, because "is my signup form broken?" is the question it raises.
 */
export function welcomeHeldNote(refusal: OutboundRefusal): string {
  const why = (() => {
    switch (refusal.reason) {
      case "paused":
        return "Postbox has paused sending from this workspace";
      case "billing":
        return BILLING_SHORT[refusal.blocked];
      case "allowance_spent":
        return "this month's emails are used up";
      case "daily_cap":
        return "today's free sending limit is reached";
      case "unavailable":
        return "Postbox could not check whether it can send";
    }
  })();
  return `Not sending: ${why}. New subscribers are still added.`;
}

const BILLING_SHORT: Record<BlockedReason, string> = {
  trial_expired: "your free trial has ended",
  trial_ticket_limit: "your trial's conversation limit is reached",
  trial_subscriber_limit: "your trial's subscriber limit is reached",
  beta_subscriber_limit: "your subscriber limit as a beta tester is reached",
  subscription_lapsed: "your last payment did not go through",
  subscription_paused: "your subscription is paused",
  subscription_unmapped: "your subscription's plan needs checking",
  plan_excludes_newsletters: "your plan does not include newsletters",
};
