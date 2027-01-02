import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Campaign, Ticket, TicketMessage, Workspace } from "@/db/schema";
import type { RateLimitResult } from "@/lib/rate-limit";
import type { AutoReplyDecision } from "@/lib/auto-reply-guards";
import { EMAIL_FROM_ADDRESS } from "@/lib/config";

/**
 * Every send path asks checkOutbound (lib/outbound-gate-store.ts) before the
 * provider, and does what it says. The rules themselves are pinned in
 * tests/outbound-gate.test.ts; this pins the WIRING, path by path, with the
 * gate stood in for and each module's real code running.
 *
 * The one this was written for is the welcome: until 28 Nov 2026 it went out
 * after a trial had ended and on plans with no newsletter at all.
 */

const h = vi.hoisted(() => {
  const selectResults: unknown[][] = [];
  const limit = vi.fn(async () => selectResults.shift() ?? []);
  const select = vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) }));
  return {
    selectResults,
    select,
    checkOutbound: vi.fn(),
    sendReplyEmail: vi.fn(),
    resendSend: vi.fn(),
    rateLimitDurable: vi.fn(),
    addMessage: vi.fn(),
    recordUsage: vi.fn(),
    retireSender: vi.fn(async () => {}),
  };
});

vi.mock("@/db", () => ({ db: { select: h.select } }));
vi.mock("@/lib/outbound-gate-store", () => ({ checkOutbound: h.checkOutbound }));
vi.mock("@/lib/email", () => ({ sendReplyEmail: h.sendReplyEmail }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: h.rateLimitDurable }));
vi.mock("@/lib/data", () => ({ addMessage: h.addMessage }));
vi.mock("@/lib/usage-store", () => ({ recordUsage: h.recordUsage }));
vi.mock("@/lib/email-quota-store", () => ({ recordTransactionalSend: vi.fn() }));
vi.mock("@/lib/sending-domain-store", () => ({ retireSender: h.retireSender }));
vi.mock("@/lib/suppressions", () => ({ suppressAddress: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: h.resendSend };
  },
}));

const { sendWelcomeEmail } = await import("@/lib/welcome-store");
const { sendConfirmationEmail } = await import("@/lib/subscribe-store");
const { deliverDecidedAutoReply, settlementAfterDelivery } = await import(
  "@/lib/auto-reply-send"
);
const { sendCampaignBatch } = await import("@/lib/campaign-send");

type Verdict = Awaited<ReturnType<typeof import("@/lib/outbound-gate-store").checkOutbound>>;

const allowed = { ok: true, monthlyRemaining: 400 } satisfies Verdict;
const paused = {
  ok: false,
  refusal: { reason: "paused" },
  message: "Postbox has paused sending from this workspace.",
  status: 403,
} satisfies Verdict;
const trialEnded = {
  ok: false,
  refusal: { reason: "billing", blocked: "trial_expired" },
  message: "Your free trial has ended.",
  status: 402,
} satisfies Verdict;

const limiterAllows = {
  ok: true,
  limit: 60,
  remaining: 59,
  retryAfterSeconds: 0,
} satisfies RateLimitResult;

// What the real collaborators return, checked against their types rather
// than left as `any` on a bare vi.fn() (AGENTS.md, "Never cast a fixture").
type SendResult = Awaited<ReturnType<typeof import("@/lib/email").sendReplyEmail>>;
type ResendSendResult = Awaited<ReturnType<import("resend").Resend["emails"]["send"]>>;
const storedMessage = {
  id: 1,
  ticketId: 1,
  direction: "outbound",
  body: "Thanks!",
  messageId: null,
  deliveryStatus: null,
  providerMessageId: null,
  automated: false,
  sentAt: new Date("2026-11-28T10:00:00Z"),
} satisfies TicketMessage;

beforeEach(() => {
  vi.clearAllMocks();
  h.selectResults.length = 0;
  process.env.SUBSCRIBE_TOKEN_SECRET = "a-test-signing-secret-of-length";
  process.env.RESEND_API_KEY = "re_test_key";
  h.sendReplyEmail.mockResolvedValue({ sent: true, id: "re_1" } satisfies SendResult);
  h.resendSend.mockResolvedValue({ data: { id: "re_2" }, error: null, headers: null } satisfies ResendSendResult);
  h.rateLimitDurable.mockResolvedValue(limiterAllows);
  h.addMessage.mockResolvedValue(storedMessage);
});

// ── The welcome ──────────────────────────────────────────────────

const mailableWorkspace = {
  name: "Open Door Bakery",
  senderEmail: null,
  inboundEmail: "bakery@inbound.postbox.test",
  legalName: "Open Door Bakery Ltd",
  postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: null,
} satisfies Partial<Workspace>;

/** No welcome row (so the default, which sends) and a mailable workspace. */
function welcomeReady() {
  h.selectResults.push([], [mailableWorkspace]);
}

const subscriber = { workspaceId: 3, email: "new@customer.test", name: "Sam" };

describe("the welcome email", () => {
  it("is skipped, and says why, when the workspace may not send", async () => {
    welcomeReady();
    h.checkOutbound.mockResolvedValue(trialEnded);

    const result = await sendWelcomeEmail(subscriber);

    expect(h.checkOutbound).toHaveBeenCalledWith(3, "welcome");
    expect(h.sendReplyEmail).not.toHaveBeenCalled();
    expect(result).toEqual({
      sent: false,
      reason: "not_allowed",
      refusal: trialEnded.refusal,
      message: trialEnded.message,
    });
  });

  it("is skipped under an operator's pause", async () => {
    welcomeReady();
    h.checkOutbound.mockResolvedValue(paused);
    expect((await sendWelcomeEmail(subscriber)).sent).toBe(false);
    expect(h.sendReplyEmail).not.toHaveBeenCalled();
  });

  it("goes out when allowed, counted against this workspace", async () => {
    welcomeReady();
    h.checkOutbound.mockResolvedValue(allowed);

    expect(await sendWelcomeEmail(subscriber)).toEqual({ sent: true });
    expect(h.sendReplyEmail).toHaveBeenCalledTimes(1);
    // workspaceId is what makes lib/email.ts count it toward the month.
    expect(h.sendReplyEmail.mock.calls[0][0]).toMatchObject({
      workspaceId: 3,
      to: "new@customer.test",
    });
  });

  it("starts with the workspace's logo, when it has one", async () => {
    const key = "0123456789abcdef0123456789abcdef";
    h.selectResults.push([], [
      {
        ...mailableWorkspace,
        brandLogo: { light: { key, width: 648, height: 198 } },
      } satisfies Partial<Workspace>,
    ]);
    h.checkOutbound.mockResolvedValue(allowed);
    await sendWelcomeEmail(subscriber);
    expect(h.sendReplyEmail.mock.calls[0][0].html).toContain(`/logo/${key}.png"`);
  });

  it("comes from the workspace's own address, with ours behind it, when it has one", async () => {
    h.selectResults.push([], [
      { ...mailableWorkspace, senderEmail: "hello@bakery.example" } satisfies Partial<Workspace>,
    ]);
    h.checkOutbound.mockResolvedValue(allowed);
    await sendWelcomeEmail(subscriber);
    expect(h.sendReplyEmail.mock.calls[0][0]).toMatchObject({
      from: "Open Door Bakery <hello@bakery.example>",
      backupFrom: `Open Door Bakery <${EMAIL_FROM_ADDRESS}>`,
    });
  });

  it("does not ask (and so spends no slot of the day) when it was never going to send", async () => {
    // No postal address: refused on the merits before the gate.
    h.selectResults.push([], [{ ...mailableWorkspace, postalAddress: null }]);
    const result = await sendWelcomeEmail(subscriber);
    expect(result).toMatchObject({ sent: false, reason: "no_postal_address" });
    expect(h.checkOutbound).not.toHaveBeenCalled();
  });
});

// ── The confirmation link ────────────────────────────────────────

const confirmation = {
  workspaceId: 3,
  workspaceName: "Open Door Bakery",
  workspaceSenderEmail: null,
  workspaceReplyTo: "hello@opendoorbakery.test",
  email: "maybe@customer.test",
  name: null,
  consentSource: "website",
  secret: "a-test-signing-secret-of-length",
};

describe("the double opt-in confirmation", () => {
  it("is not sent when the workspace may not send", async () => {
    h.checkOutbound.mockResolvedValue(paused);
    expect(await sendConfirmationEmail(confirmation)).toEqual({ sent: false });
    expect(h.checkOutbound).toHaveBeenCalledWith(3, "confirmation");
    expect(h.sendReplyEmail).not.toHaveBeenCalled();
  });

  it("is sent when it may", async () => {
    h.checkOutbound.mockResolvedValue(allowed);
    expect(await sendConfirmationEmail(confirmation)).toEqual({ sent: true });
    expect(h.sendReplyEmail).toHaveBeenCalledTimes(1);
  });

  it("comes from the workspace's own address, with ours behind it, when it has one", async () => {
    h.checkOutbound.mockResolvedValue(allowed);
    await sendConfirmationEmail({ ...confirmation, workspaceSenderEmail: "hello@bakery.example" });
    expect(h.sendReplyEmail.mock.calls[0][0]).toMatchObject({
      from: "Open Door Bakery <hello@bakery.example>",
      backupFrom: `Open Door Bakery <${EMAIL_FROM_ADDRESS}>`,
    });
  });
});

// ── The acknowledgement ──────────────────────────────────────────

const ws = { id: 3, name: "Open Door Bakery", senderEmail: null } satisfies Partial<Workspace>;
const ticket = {
  id: 41,
  customerEmail: "someone@customer.test",
  replyToken: "tok",
} satisfies Partial<Ticket>;
const decision = {
  send: true,
  subject: "We got your message",
  body: "Thanks.",
  inHours: true,
} satisfies AutoReplyDecision;

describe("the auto-reply", () => {
  it("is not sent, and nothing is recorded, when the gate refuses", async () => {
    h.checkOutbound.mockResolvedValue({
      ok: false,
      refusal: { reason: "daily_cap", cap: 25 },
      message: "A workspace on a free trial can send 25 emails a day.",
      status: 429,
    } satisfies Verdict);

    const outcome = await deliverDecidedAutoReply(ws, ticket, decision);

    expect(outcome).toEqual({ sent: false, reason: "outbound_refused" });
    expect(h.checkOutbound).toHaveBeenCalledWith(3, "auto_reply");
    expect(h.resendSend).not.toHaveBeenCalled();
    expect(h.addMessage).not.toHaveBeenCalled();
    expect(h.recordUsage).not.toHaveBeenCalled();
  });

  it("is sent when the gate allows it", async () => {
    h.checkOutbound.mockResolvedValue(allowed);
    const outcome = await deliverDecidedAutoReply(ws, ticket, decision);
    expect(outcome).toEqual({ sent: true, providerId: "re_2" });
    expect(h.resendSend).toHaveBeenCalledTimes(1);
  });

  it("carries one key per ticket, so a retry cannot send it twice", async () => {
    // What the SDK gives back when the connection drops before the answer: an
    // error, though the email may have gone. The sweep tries that one again.
    h.checkOutbound.mockResolvedValue(allowed);
    h.resendSend.mockResolvedValueOnce({
      data: null,
      error: { name: "application_error", message: "Unable to fetch data.", statusCode: null },
      headers: null,
    } satisfies ResendSendResult);
    const outcome = await deliverDecidedAutoReply(ws, ticket, decision);
    expect(outcome).toEqual({ sent: false, reason: "send_failed" });
    expect(h.addMessage).not.toHaveBeenCalled();

    // The template was edited in between. It is still the same acknowledgement.
    await deliverDecidedAutoReply(ws, ticket, { ...decision, body: "Thank you." });
    // Another database's ticket 41 is not.
    await deliverDecidedAutoReply(ws, { ...ticket, replyToken: "other" }, decision);

    const [first, retry, elsewhere] = h.resendSend.mock.calls.map(
      (call) => (call[1] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(first).toMatch(/^auto-reply\/.*-tok@/);
    expect(retry).toBe(first);
    expect(elsewhere).not.toBe(first);
  });

  it("still goes, from ours and under the same key, when the workspace's own address is refused", async () => {
    h.checkOutbound.mockResolvedValue(allowed);
    h.resendSend.mockResolvedValueOnce({
      data: null,
      error: {
        name: "validation_error",
        message: "The bakery.example domain is not verified. Please, add and verify your domain",
        statusCode: 403,
      },
      headers: null,
    } satisfies ResendSendResult);

    const outcome = await deliverDecidedAutoReply(
      { ...ws, senderEmail: "hello@bakery.example" },
      ticket,
      decision,
    );

    expect(outcome).toEqual({ sent: true, providerId: "re_2" });
    const [theirs, ours] = h.resendSend.mock.calls;
    expect(theirs![0].from).toBe("Open Door Bakery <hello@bakery.example>");
    expect(ours![0]).toEqual({
      ...theirs![0],
      from: `Open Door Bakery <${EMAIL_FROM_ADDRESS}>`,
      headers: { ...theirs![0].headers, "X-Postbox-From": EMAIL_FROM_ADDRESS },
    });
    expect(theirs![0].headers).toMatchObject({ "X-Postbox-From": "hello@bakery.example" });
    expect(ours![1]).toEqual(theirs![1]);
    expect(h.retireSender.mock.calls).toEqual([["Open Door Bakery <hello@bakery.example>"]]);
    // One email left, so one is counted.
    expect(h.recordUsage).toHaveBeenCalledTimes(1);
  });

  it("a held acknowledgement the gate refused is settled for good, not retried", () => {
    // A retry would fire the whole backlog the moment a pause is lifted, or
    // send past a trial's cap the next morning.
    expect(settlementAfterDelivery({ sent: false, reason: "outbound_refused" }, 0)).toEqual({
      kind: "settle",
      status: "suppressed",
      reason: "outbound_refused",
    });
    // The neighbours are unchanged: a provider failure is still retried.
    expect(settlementAfterDelivery({ sent: false, reason: "send_failed" }, 0)).toEqual({
      kind: "requeue",
      attempts: 1,
      reason: "send_failed",
    });
    expect(settlementAfterDelivery({ sent: false, reason: "rate_limited" }, 0)).toMatchObject({
      kind: "settle",
      status: "suppressed",
    });
  });
});

// ── A campaign batch ─────────────────────────────────────────────

const campaignRow = {
  id: 9,
  workspaceId: 3,
  status: "sending",
} satisfies Partial<Campaign>;

describe("a campaign batch", () => {
  it("claims nothing and stays queued when the workspace may not send", async () => {
    h.selectResults.push([campaignRow]);
    h.checkOutbound.mockResolvedValue(paused);
    const deliver = vi.fn();

    const result = await sendCampaignBatch({
      workspaceId: 3,
      campaignId: 9,
      limit: 50,
      deliver,
      from: "Open Door Bakery <news@mail.postbox.test>",
      backupFrom: null,
      workspaceName: "Open Door Bakery",
      appUrl: "https://postbox.test",
      unsubscribeMailto: null,
      replyTo: null,
      sender: {
        workspaceName: "Open Door Bakery",
        legalName: "Open Door Bakery Ltd",
        postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
      },
      brand: { accentHex: null, signOff: null, logo: null },
    });

    expect(h.checkOutbound).toHaveBeenCalledWith(3, "campaign");
    // more: true — the rows are untouched, so the campaign must not be
    // settled as sent.
    expect(result).toEqual({
      claimed: 0,
      delivered: 0,
      failed: 0,
      suppressed: 0,
      putBack: 0,
      providerDown: false,
      more: true,
    });
    expect(deliver).not.toHaveBeenCalled();
  });
});

vi.spyOn(console, "warn").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});
