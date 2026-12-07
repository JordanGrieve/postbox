import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { entitlement } from "@/lib/trial";
import { SENDING_PAUSED_NOTICE } from "@/lib/outbound-gate";

/**
 * The client's side of an operator's pause (28 Nov 2026): every signed-in
 * screen says sending is paused by Postbox and how to reach us. It shares the
 * trial banner's one slot, and outranks it — two fixed bars would sit on each
 * other, and a pause is the more urgent fact.
 *
 * TrialBanner is an async server component, so it is awaited and rendered,
 * with only the billing read stood in for.
 */

const h = vi.hoisted(() => ({ getWorkspaceEntitlement: vi.fn() }));
vi.mock("@/lib/billing-query", () => ({ getWorkspaceEntitlement: h.getWorkspaceEntitlement }));
vi.mock("@/lib/config", () => ({ PUBLIC_CONTACT_EMAIL: "hello@postbox.test" }));

const { default: TrialBanner } = await import("@/components/TrialBanner");

const NOW = new Date();
const DAY = 24 * 60 * 60 * 1000;
// Two days left: on its own this renders the trial's "warn" banner.
const endingTrial = entitlement(
  {
    plan: "trial",
    trialStartedAt: new Date(NOW.getTime() - 28 * DAY),
    stripeSubscriptionId: null,
    subscriptionStatus: null,
    currentPeriodEnd: null,
  },
  { tickets: 0, subscribers: 0 },
  NOW,
);

async function html(sendingPaused: boolean): Promise<string> {
  const el = await TrialBanner({ workspaceId: 3, sendingPaused });
  return el ? renderToStaticMarkup(el) : "";
}

beforeEach(() => {
  h.getWorkspaceEntitlement.mockResolvedValue(endingTrial);
});

describe("a paused workspace's banner", () => {
  it("the fixture is a trial that would show its own banner", async () => {
    expect(endingTrial.daysLeft).toBe(2);
    expect(await html(false)).toContain("days left of your free trial");
  });

  it("says sending is paused by Postbox, what still works, and how to reach us", async () => {
    const out = await html(true);
    expect(out).toContain(SENDING_PAUSED_NOTICE);
    expect(out).toContain("Your inbox is still receiving messages");
    expect(out).toContain('href="mailto:hello@postbox.test"');
    expect(out).toContain('data-tone="block"');
    expect(out).toContain('role="status"');
  });

  it("a subscription paused at Stripe is sent to billing, never to choose a plan", async () => {
    // Checkout refuses a workspace that still holds a subscription, so
    // "Choose a plan" would lead somewhere that cannot help (5 Dec 2026).
    const paused = entitlement(
      {
        plan: "trial",
        trialStartedAt: new Date(NOW.getTime() - 200 * DAY),
        stripeSubscriptionId: "sub_paused",
        subscriptionStatus: "paused",
        currentPeriodEnd: null,
      },
      { tickets: 0, subscribers: 0 },
      NOW,
    );
    expect(paused.blockedReason).toBe("subscription_paused");
    h.getWorkspaceEntitlement.mockResolvedValue(paused);
    const out = await html(false);
    expect(out).toContain("Your subscription is paused");
    expect(out).toContain("Manage billing");
    expect(out).not.toContain("Choose a plan");
    // Said once, by the message itself.
    expect(out.match(/nothing has been deleted/g)).toHaveLength(1);
  });

  it("takes the slot ahead of the trial notice", async () => {
    const out = await html(true);
    expect(out).not.toContain("free trial");
    // One slot, so the shell pays for one banner's height.
    expect(out.match(/class="pbt-slot"/g)).toHaveLength(1);
  });
});
