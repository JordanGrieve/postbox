import { describe, expect, it } from "vitest";
import {
  addedFromHere,
  addressIn,
  dnsProviderName,
  domainStatus,
  parseSenderAddress,
  recordsFromProvider,
  statusFromProvider,
} from "@/lib/sending-domain";

/** Which addresses a workspace may send from, and what Resend's words mean. */

const OURS = ["postbox.help", "inbound.postbox.test"];
const parse = (input: unknown) => parseSenderAddress(input, OURS);

describe("an address a workspace may use", () => {
  it.each([
    ["hello@shop.example.com", "hello", "shop.example.com"],
    ["  Hello@Shop.Example.COM\n", "hello", "shop.example.com"],
    ["orders+news@bakery.example", "orders+news", "bakery.example"],
    ["a@b.co", "a", "b.co"],
    ["first.last_2-3@my-shop.co.uk", "first.last_2-3", "my-shop.co.uk"],
    ["hello@xn--caf-dma.example", "hello", "xn--caf-dma.example"],
    [`${"a".repeat(64)}@shop.example.com`, "a".repeat(64), "shop.example.com"],
    // Only ours and what is under it, whatever else the name ends with.
    ["hello@notpostbox.help", "hello", "notpostbox.help"],
    ["hello@postbox.help.example.com", "hello", "postbox.help.example.com"],
  ])("%j", (typed, localPart, domain) => {
    expect(parse(typed)).toEqual({ ok: true, value: { localPart, domain } });
  });
});

describe("an address it may not", () => {
  const NOT_AN_ADDRESS = "That doesn’t look like an email address. Try one like hello@yourshop.com.";

  it.each([
    ["no @", "shop.example.com"],
    ["nothing before the @", "@shop.example.com"],
    ["nothing after it", "hello@"],
    ["two @", "hello@there@shop.example.com"],
    ["a space inside", "hel lo@shop.example.com"],
    ["a display name", "Shop <hello@shop.example.com>"],
    ["angle brackets", "<hello@shop.example.com>"],
    ["quotes", '"hello"@shop.example.com'],
    ["a comma", "a,b@shop.example.com"],
    ["a second header", "hello@shop.example.com\r\nBcc: everybody@bakery.example"],
    ["a second header in the name", "hello\r\nBcc:x@shop.example.com"],
    ["a null byte", "hello\u0000@shop.example.com"],
    ["a letter outside ASCII before the @", "héllo@shop.example.com"],
    ["a letter outside ASCII after it", "hello@café.example"],
    ["a look-alike letter", "hello@shоp.example.com"],
    ["an invisible character", "hello@shop​.example.com"],
    ["two dots before the @", "a..b@shop.example.com"],
    ["two dots after it", "hello@shop..example.com"],
    ["a dot at the start", ".hello@shop.example.com"],
    ["a dot before the @", "hello.@shop.example.com"],
    ["a dot at the end", "hello@shop.example.com."],
    ["a name with no dot in it", "hello@localhost"],
    ["an IP address", "hello@192.168.0.1"],
    ["an IP address in brackets", "hello@[192.168.0.1]"],
    ["a hyphen at the edge of a label", "hello@-shop.example.com"],
    ["a label over 63 characters", `hello@${"a".repeat(64)}.example.com`],
    ["65 characters before the @", `${"a".repeat(65)}@shop.example.com`],
    ["254 characters after the @", `hello@${"a.".repeat(125)}help`],
    ["a port", "hello@shop.example.com:25"],
    ["a path", "hello@shop.example.com/../domains"],
  ])("%s", (_why, typed) => {
    expect(parse(typed)).toEqual({ ok: false, error: NOT_AN_ADDRESS });
  });

  it.each([[""], ["   "], [null], [undefined], [42], [["hello@shop.example.com"]], [{}]])(
    "%j, which is nothing typed",
    (typed) => {
      expect(parse(typed)).toEqual({ ok: false, error: "Type an email address." });
    },
  );

  it.each(["hello@postbox.help", "hello@POSTBOX.help", "hello@mail.postbox.help", "x@inbound.postbox.test"])(
    "%s, which is ours",
    (typed) => {
      expect(parse(typed)).toEqual({ ok: false, error: expect.stringContaining("Postbox’s own") });
    },
  );

  it.each(["myshop@gmail.com", "MyShop@Hotmail.co.uk", "me@icloud.com"])(
    "%s, where nobody can add a DNS record",
    (typed) => {
      const domain = typed.split("@")[1]!.toLowerCase();
      expect(parse(typed)).toEqual({ ok: false, error: expect.stringContaining(`An @${domain} address`) });
    },
  );
});

describe("the address in a From header", () => {
  it.each([
    ["Bakery <hello@bakery.example>", "hello@bakery.example"],
    ['"Smith, Jones & Co" <Hello@Bakery.example>', "hello@bakery.example"],
    // The name is the client's to choose, and may look like an address.
    ['"<other@shop.example.com>" <hello@bakery.example>', "hello@bakery.example"],
    [" hello@bakery.example ", "hello@bakery.example"],
  ])("%s", (from, address) => {
    expect(addressIn(from)).toBe(address);
  });
});

describe("what Resend calls a domain", () => {
  it.each([
    ["verified", "verified"],
    ["partially_verified", "verified"],
    ["not_started", "pending"],
    ["pending", "pending"],
    ["failed", "failed"],
    // Neither one nor the other, so the signing key decides.
    ["temporary_failure", null],
    ["partially_failed", null],
    ["a word it has not used yet", null],
  ])("%s is %s", (theirs, ours) => {
    expect(statusFromProvider(theirs)).toBe(ours);
  });
});

it("is not working until its signing key has been found, whatever Resend calls it", () => {
  const key = (found: boolean) => ({
    type: "TXT" as const,
    name: "resend._domainkey.mail",
    value: "p=abc",
    priority: null,
    found,
  });
  const spf = { ...key(true), name: "send.mail", value: "v=spf1 include:mail.example ~all" };
  for (const status of ["verified", "partially_verified"]) {
    expect(domainStatus({ status, records: [spf, key(true)] }), status).toBe("verified");
    expect(domainStatus({ status, records: [spf, key(false)] }), status).toBe("pending");
    expect(domainStatus({ status, records: [spf] }), status).toBe("pending");
  }
  expect(domainStatus({ status: "failed", records: [key(true)] })).toBe("failed");
  // A record has gone from one that worked, and it matters which.
  for (const status of ["temporary_failure", "partially_failed", "a word it has not used yet"]) {
    expect(domainStatus({ status, records: [spf, key(false)] }), status).toBe("pending");
    expect(domainStatus({ status, records: [{ ...spf, found: false }, key(true)] }), status).toBeNull();
  }
});

describe("one in our Resend account that there is no row for", () => {
  const at = (seconds: number) => new Date(Date.UTC(2027, 0, 1, 12, 0, seconds));
  const there = { id: "dom_1", name: "shop.example.com", createdAt: at(30) };
  const note = { domain: "shop.example.com", providerId: null, askedAt: null };

  it("is ours when its id is the one we wrote down", () => {
    expect(addedFromHere({ ...note, providerId: "dom_1" }, there)).toBe(true);
    expect(addedFromHere({ ...note, providerId: "dom_2" }, there)).toBe(false);
  });

  it("is ours when it was made since we asked and never heard, allowing for two clocks", () => {
    expect(addedFromHere({ ...note, askedAt: at(29) }, there)).toBe(true);
    expect(addedFromHere({ ...note, providerId: "dom_0", askedAt: at(29) }, there)).toBe(true);
    expect(addedFromHere({ ...note, askedAt: at(32) }, there)).toBe(true);
    expect(addedFromHere({ ...note, askedAt: at(40) }, there)).toBe(false);
  });

  it("is never ours for its name alone, or for its age alone", () => {
    expect(addedFromHere(note, there)).toBe(false);
    expect(addedFromHere({ ...note, askedAt: at(29) }, { ...there, name: "postbox.help" })).toBe(false);
    // A date we could not read.
    expect(addedFromHere({ ...note, askedAt: at(29) }, { ...there, createdAt: new Date("soon") })).toBe(false);
  });
});

it("keeps the records a person can add, as they are to be typed", () => {
  expect(
    recordsFromProvider([
      { type: "MX", name: "send", value: "feedback-smtp.example", status: "pending", priority: 10 },
      { type: "TXT", name: "resend._domainkey", value: "p=abc", status: "verified" },
      { type: "CNAME", name: "links", value: "links.example", status: "temporary_failure" },
      { type: "CAA", name: "", value: "0 issue", status: "not_started" },
    ]),
  ).toEqual([
    { type: "MX", name: "send", value: "feedback-smtp.example", priority: 10, found: false },
    { type: "TXT", name: "resend._domainkey", value: "p=abc", priority: null, found: true },
    { type: "CNAME", name: "links", value: "links.example", priority: null, found: false },
  ]);
});

it("writes a DNS provider's name as the company does", () => {
  expect(["godaddy", "GoDaddy", "ionos", "namecheap"].map(dnsProviderName)).toEqual([
    "GoDaddy",
    "GoDaddy",
    "IONOS",
    "Namecheap",
  ]);
});
