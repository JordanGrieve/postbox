import { describe, expect, it } from "vitest";
import {
  customerForNewConversation,
  isFormNotificationSender,
  parseAddressList,
  type InboundParty,
} from "@/lib/inbound-sender";

/**
 * Who a new conversation is with (lib/inbound-sender.ts, 28 Nov 2026).
 *
 * A Wix or Squarespace form can only reach Postbox as the builder's
 * notification email, which comes From the builder and names the visitor in
 * Reply-To. Reading From alone filed the enquiry under no-reply@crm.wix.com,
 * so the owner's reply went nowhere. The rule is narrow on purpose, and each
 * narrowing has a case here.
 */

const ours = new Set(["replies@postbox.help", "bakery@inbound.postbox.help"]);
const isOurs = (a: string) => ours.has(a) || a.endsWith("@inbound.postbox.help");

const party = (email: string, name = ""): InboundParty => ({ name, email });

function customer(from: InboundParty, replyTo: InboundParty[]) {
  return customerForNewConversation({ from, replyTo, isOurs });
}

describe("a builder's form notification is filed under the visitor", () => {
  for (const from of [
    "no-reply@crm.wix.com",
    "form-submission@squarespace.info",
    "mailer@shopify.com",
    "wordpress@opendoorbakery.co.uk",
    "noreply@opendoorbakery.co.uk",
    "no-reply-forms@webflow.com",
  ]) {
    it(from, () => {
      const c = customer(party(from, "Wix Forms"), [party("jane@example.com", "Jane Doe")]);
      expect(c).toEqual({ name: "Jane Doe", email: "jane@example.com", viaReplyTo: true });
    });
  }
});

describe("everything else keeps the From, as before", () => {
  it("a person with a Reply-To is still filed under the address they wrote from", () => {
    const c = customer(party("ann@example.com", "Ann"), [party("ann.work@example.org")]);
    expect(c).toEqual({ name: "Ann", email: "ann@example.com", viaReplyTo: false });
  });

  it("a notification with no Reply-To", () => {
    expect(customer(party("no-reply@crm.wix.com"), []).email).toBe("no-reply@crm.wix.com");
  });

  it("a notification with two different Reply-Tos", () => {
    const c = customer(party("no-reply@crm.wix.com"), [
      party("jane@example.com"),
      party("owner@opendoorbakery.co.uk"),
    ]);
    expect(c.viaReplyTo).toBe(false);
  });

  it("the same Reply-To twice still counts as one", () => {
    const c = customer(party("no-reply@crm.wix.com"), [
      party("jane@example.com", "Jane"),
      party("jane@example.com"),
    ]);
    expect(c.email).toBe("jane@example.com");
  });

  it("a Reply-To that is one of Postbox's own addresses", () => {
    for (const mine of ["replies@postbox.help", "ticket+TKT-9.abc@inbound.postbox.help"]) {
      expect(customer(party("no-reply@crm.wix.com"), [party(mine)]).viaReplyTo).toBe(false);
    }
  });

  it("a Reply-To that is itself a machine", () => {
    for (const machine of ["reply-to@wixforms.com", "noreply@example.com", "notifications@example.com"]) {
      expect(customer(party("no-reply@crm.wix.com"), [party(machine)]).viaReplyTo).toBe(false);
    }
  });

  it("a Reply-To that is not an email address", () => {
    expect(customer(party("no-reply@crm.wix.com"), [party("not an address")]).viaReplyTo).toBe(false);
  });

  it("a Reply-To the same as the From", () => {
    expect(
      customer(party("mailer@shopify.com"), [party("mailer@shopify.com")]).viaReplyTo,
    ).toBe(false);
  });
});

describe("isFormNotificationSender", () => {
  it("knows the builders and the machine shapes", () => {
    expect(isFormNotificationSender("no-reply@crm.wix.com")).toBe(true);
    expect(isFormNotificationSender("hello@squarespace.info")).toBe(true);
    expect(isFormNotificationSender("forms@example.co.uk")).toBe(true);
  });

  it("does not mistake a person for one", () => {
    expect(isFormNotificationSender("jane@example.com")).toBe(false);
    expect(isFormNotificationSender("hello@opendoorbakery.co.uk")).toBe(false);
    // A domain that merely ends in a builder's name is not the builder.
    expect(isFormNotificationSender("jane@notwix.com")).toBe(false);
  });
});

describe("parseAddressList", () => {
  it("splits on commas outside quotes and angle brackets", () => {
    expect(parseAddressList('"Doe, Jane" <JANE@example.com>, bob@example.com')).toEqual([
      { name: "Doe, Jane", email: "jane@example.com" },
      { name: "", email: "bob@example.com" },
    ]);
  });

  it("reads the list shapes a provider hands over", () => {
    expect(parseAddressList(["Jane <jane@example.com>"])).toEqual([
      { name: "Jane", email: "jane@example.com" },
    ]);
    expect(parseAddressList([{ email: "Jane@Example.com", name: "Jane" }])).toEqual([
      { name: "Jane", email: "jane@example.com" },
    ]);
    expect(parseAddressList(undefined)).toEqual([]);
    expect(parseAddressList("")).toEqual([]);
  });
});
