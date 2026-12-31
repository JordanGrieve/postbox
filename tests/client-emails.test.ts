import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BETA_LIMITS, TRIAL_DAYS, TRIAL_LIMITS } from "@/lib/pricing";
import { INVITE_TTL_HOURS } from "@/lib/invite-expiry";
import { TRIAL_DAILY_OUTBOUND_CAP } from "@/lib/outbound-gate";

/**
 * The emails Postbox sends its own clients (28 Nov 2026).
 *
 * The invite went to three different people with one wording: an
 * operator-created client, an approved access request, and a teammate — who
 * was told to "set up your inbox" for a business that was already set up.
 * Neither owner email said what to do once in, what the trial covered, or
 * that the invite stops working after INVITE_TTL_HOURS.
 *
 * The send is real down to the provider call, which is captured, so every
 * assertion reads the HTML and text a recipient would get.
 */

const send = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));
vi.mock("@/lib/usage-store", () => ({ recordUsage: vi.fn() }));
vi.mock("@/lib/email-quota-store", () => ({ recordTransactionalSend: vi.fn() }));

const { sendInviteEmail, sendTrialEndingEmail } = await import("@/lib/email");

type Sent = { subject: string; html: string; text: string; replyTo: string };
const lastSent = (): Sent => send.mock.calls.at(-1)![0] as Sent;

const base = {
  to: "emma@opendoorbakery.co.uk",
  businessName: "Open Door Bakery",
  from: "replies@postbox.help",
  inviterEmail: "jordan@postbox.help",
};
/** A link secret, the shape generateInviteSecret makes. */
const secret = "0123456789abcdef".repeat(4);

const trialTerms = `${TRIAL_DAYS} days`;
const caps = [
  `${TRIAL_LIMITS.tickets} conversations`,
  `${TRIAL_LIMITS.subscribers} subscribers`,
  `${TRIAL_LIMITS.emails} emails`,
];
const expiry = `works for ${INVITE_TTL_HOURS} hours`;

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue({ data: { id: "em_1" }, error: null });
  process.env.RESEND_API_KEY = "re_test";
});

describe("a client created by an operator", () => {
  it("gets three next steps, the trial terms and how long the invite works, in both parts", async () => {
    await sendInviteEmail({ ...base, kind: "client", secret, plan: "trial" });
    const { subject, html, text } = lastSent();
    expect(subject).toBe("Your Open Door Bakery support inbox is ready");
    for (const part of [html, text]) {
      expect(part).toContain("Connect your website");
      expect(part).toContain("Forward your support email");
      expect(part).toContain("Send yourself a test");
      expect(part).toContain(trialTerms);
      for (const c of caps) expect(part).toContain(c);
      expect(part).toContain(expiry);
      expect(part).toContain("from the day you first sign in");
    }
    expect(html).toContain("Set up your inbox");
    expect(html).toMatch(/<ol [^>]*>[\s\S]*<li[\s\S]*<li[\s\S]*<li[\s\S]*<\/ol>/);
  });

  it("as a beta tester, is told the beta's terms and nothing about a trial", async () => {
    await sendInviteEmail({ ...base, kind: "client", secret, plan: "beta" });
    const { html, text } = lastSent();
    for (const part of [html, text]) {
      expect(part).toContain("a beta tester, so Postbox is free, with no end date");
      expect(part).toContain(`${BETA_LIMITS.seats} people`);
      expect(part).toContain(`${BETA_LIMITS.subscribers} subscribers`);
      expect(part).toContain(`up to ${BETA_LIMITS.newslettersPerMonth} newsletters`);
      expect(part).toContain(`${BETA_LIMITS.emails.toLocaleString("en-GB")} emails in all`);
      expect(part).toContain(
        `Each day that can include up to ${TRIAL_DAILY_OUTBOUND_CAP} replies and ${TRIAL_DAILY_OUTBOUND_CAP} automatic emails`,
      );
      expect(part).toContain("Send yourself a test");
      expect(part).toContain(expiry);
      expect(part).not.toMatch(/trial/i);
      expect(part).not.toContain(trialTerms);
    }
  });

  it("on a plan given to them, is promised neither a trial nor the beta", async () => {
    await sendInviteEmail({ ...base, kind: "client", secret, plan: "growth" });
    const { html, text } = lastSent();
    for (const part of [html, text]) {
      expect(part).not.toMatch(/trial|beta/i);
      expect(part).toContain(expiry);
    }
  });
});

describe("an approved access request", () => {
  it("gets the steps and the trial from today, and no expiry: there is no invite to expire", async () => {
    await sendInviteEmail({ ...base, kind: "approved" });
    const { subject, html, text } = lastSent();
    expect(subject).toMatch(/^You're in/);
    for (const part of [html, text]) {
      expect(part).toContain("Send yourself a test");
      expect(part).toContain(trialTerms);
      expect(part).toContain("from today");
      expect(part).not.toContain(expiry);
    }
    expect(html).toContain("Open your inbox");
  });
});

describe("a teammate", () => {
  it("is told who added them, and is not sent the owner's setup", async () => {
    await sendInviteEmail({ ...base, kind: "teammate", secret });
    const { subject, html, text, replyTo } = lastSent();
    expect(subject).toBe("Open Door Bakery has added you to their Postbox inbox");
    expect(replyTo).toBe("jordan@postbox.help");
    for (const part of [html, text]) {
      expect(part).toContain("jordan@postbox.help has added you");
      expect(part).toContain(expiry);
      expect(part).toContain("ask jordan@postbox.help to send a new one");
      expect(part).not.toContain("Set up your inbox");
      expect(part).not.toContain(trialTerms);
      expect(part).not.toContain("Forward your support email");
    }
    expect(html).toContain("Join the inbox");
  });
});

describe("the button (28 Nov 2026)", () => {
  /*
    A client's or teammate's invite is claimed with the secret in its link,
    so the button must carry it — in the HTML and in the plain-text part,
    which is the link for anyone whose mail client shows no HTML. An approved
    request has no invite to claim: its button is the inbox, with no secret.
  */
  it.each(["client", "teammate"] as const)("of a %s invite is the invite link with its secret", async (kind) => {
    await sendInviteEmail(
      kind === "client"
        ? { ...base, kind, secret, plan: "trial" }
        : { ...base, kind, secret },
    );
    const { html, text } = lastSent();
    const link = `/invite/${secret}`;
    expect(html).toMatch(new RegExp(`href="[^"]*${link}"`));
    expect(text).toContain(link);
    // Never the bare sign-up page, which would claim nothing now.
    expect(html).not.toContain("/sign-up");
    expect(text).not.toContain("/sign-up");
    // Where to open it, said in both parts (the HTML escapes the apostrophe).
    expect(text).toContain("Open the link on the device you'll sign up on");
    expect(html).toContain("Open the link on the device you&#39;ll sign up on");
  });

  it("of an approved request is the inbox, with no secret in it", async () => {
    await sendInviteEmail({ ...base, kind: "approved" });
    const { html, text } = lastSent();
    expect(html).toMatch(/href="[^"]*\/inbox"/);
    expect(text).toMatch(/\/inbox$/m);
    expect(html).not.toContain("/invite/");
    expect(text).not.toContain("/invite/");
  });
});

describe("every invite", () => {
  it("keeps its language and title, and escapes the business name", async () => {
    await sendInviteEmail({ ...base, businessName: 'Tea & <b>"Cake"</b>', kind: "client", secret, plan: "trial" });
    const { html } = lastSent();
    expect(html).toMatch(/<html lang="[a-z-]+">/i);
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html).not.toContain("<b>\"Cake\"</b>");
    expect(html).toContain("Tea &amp; &lt;b&gt;");
  });

  it("states no trial number or invite lifetime by hand", () => {
    // The numbers come from TRIAL_DAYS, TRIAL_LIMITS and INVITE_TTL_HOURS. A
    // typed "30 days" would survive the next change to any of them.
    const src = readFileSync(join(process.cwd(), "lib", "email.ts"), "utf8");
    expect(src).not.toContain(`${TRIAL_DAYS} days`);
    expect(src).not.toContain(`${INVITE_TTL_HOURS} hours`);
    expect(src).not.toContain(`${TRIAL_LIMITS.tickets} conversations`);
  });
});

describe("the trial-ending notice", () => {
  const endsAt = new Date(Date.UTC(2026, 11, 28, 14, 0));

  it("says when, what keeps working and what stops, in both parts", async () => {
    await sendTrialEndingEmail({
      to: base.to,
      businessName: base.businessName,
      daysLeft: 7,
      endsAt,
      billingUrl: "https://postbox.help/settings/billing",
      from: base.from,
      replyTo: "hello@postbox.help",
    });
    const { subject, html, text } = lastSent();
    expect(subject).toBe("Your Postbox trial ends in 7 days");
    for (const part of [html, text]) {
      expect(part).toContain("Monday 28 December");
      expect(part).toContain("keep arriving");
      expect(part).toContain("reply to every one");
      expect(part).toContain("Newsletters and welcome emails stop");
      expect(part).toContain("https://postbox.help/settings/billing");
    }
  });

  it("says tomorrow on the last day", async () => {
    await sendTrialEndingEmail({
      to: base.to,
      businessName: base.businessName,
      daysLeft: 1,
      endsAt,
      billingUrl: "https://postbox.help/settings/billing",
      from: base.from,
      replyTo: "hello@postbox.help",
    });
    expect(lastSent().subject).toBe("Your Postbox trial ends tomorrow");
  });
});
