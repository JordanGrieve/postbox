import { describe, it, expect } from "vitest";
import { checkoutRefusal, operatorBillingRefusal } from "../lib/stripe";

/**
 * Postbox operators never touch a client's billing (21 Nov 2026). A checkout
 * started while impersonating made the client's Stripe customer with the
 * operator's email, so receipts and dunning went to Postbox staff; the portal
 * let them change the card or cancel. That both routes ask this before Stripe
 * is tests/db/checkout.test.ts.
 */
describe("operatorBillingRefusal", () => {
  it("refuses an operator and lets a client through", () => {
    expect(operatorBillingRefusal({ isAdmin: true })).toMatch(/only be changed by the client/);
    expect(operatorBillingRefusal({ isAdmin: false })).toBeNull();
  });
});

/**
 * A workspace that already pays must not be able to open a second checkout.
 *
 * Checkout creates a NEW subscription every time. "Change plan" on
 * Settings → Billing used to post to it for paying clients too, so choosing
 * Growth while on Starter left them billed for both — and cancelling either in
 * the portal dropped the workspace to trial while the other was still paid.
 */
describe("checkoutRefusal", () => {
  it("lets a workspace with no subscription check out", () => {
    expect(checkoutRefusal({ stripeSubscriptionId: null })).toBeNull();
  });

  it("refuses a workspace that already has a subscription, and says where to go", () => {
    const reason = checkoutRefusal({ stripeSubscriptionId: "sub_123" });
    expect(reason).toMatch(/already have a subscription/i);
    expect(reason).toMatch(/Manage billing/);
  });
});
