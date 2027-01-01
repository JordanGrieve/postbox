import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DnsRecord } from "@/db/schema";

/**
 * Is a domain's signing key in its DNS already (lib/dkim-live.ts)? Nearly every
 * case here is about not answering "no" by mistake, which would let somebody
 * add a domain that another business has set up.
 */

const dns = vi.hoisted(() => ({
  txt: vi.fn<(host: string) => Promise<string[][]>>(),
  cname: vi.fn<(host: string) => Promise<string[]>>(),
}));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolveTxt = dns.txt;
    resolveCname = dns.cname;
  },
}));

const { dkimIsLive } = await import("@/lib/dkim-live");

const KEY = "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDabc+def/GHI";
const record = (over: Partial<DnsRecord> = {}): DnsRecord => ({
  type: "TXT",
  name: "resend._domainkey",
  value: KEY,
  priority: null,
  found: false,
  ...over,
});
const OTHERS = [
  record({ type: "MX", name: "send", value: "feedback-smtp.example", priority: 10 }),
  record({ name: "send", value: "v=spf1 include:mail.example ~all" }),
];
const live = (over: Partial<DnsRecord> = {}) =>
  dkimIsLive("shop.example.com", [...OTHERS, record(over)]);

const dnsError = (code: string) => Object.assign(new Error(`queryTxt ${code}`), { code });

beforeEach(() => {
  dns.txt.mockReset();
  dns.cname.mockReset();
});

describe("a domain's signing key", () => {
  it("is there when DNS gives the one Resend does", async () => {
    dns.txt.mockResolvedValue([["v=spf1 -all"], [KEY]]);
    expect(await live()).toBe(true);
    expect(dns.txt).toHaveBeenCalledExactlyOnceWith("resend._domainkey.shop.example.com");
  });

  it("is there however it was written down", async () => {
    for (const [name, answer] of [
      ["in pieces", [KEY.slice(0, 20), KEY.slice(20)]],
      ["with a version in front", [`v=DKIM1; k=rsa; ${KEY};`]],
      ["with spaces", [KEY.replace("=", " = ")]],
      ["in quotes", [`"${KEY}"`]],
    ] as const) {
      dns.txt.mockResolvedValue([[...answer]]);
      expect(await live(), name).toBe(true);
    }
  });

  it("is looked for at the whole name, which Resend shortens for a subdomain", async () => {
    dns.txt.mockResolvedValue([]);
    await live({ name: "resend._domainkey.shop" });
    expect(dns.txt).toHaveBeenCalledExactlyOnceWith("resend._domainkey.shop.example.com");
  });

  it("can be a pointer to where the key is kept", async () => {
    const pointer = { type: "CNAME", value: "shop.dkim.example.net" } as const;
    dns.cname.mockResolvedValue(["Shop.dkim.example.net."]);
    expect(await live(pointer)).toBe(true);
    dns.cname.mockResolvedValue(["elsewhere.example.net"]);
    expect(await live(pointer)).toBe(false);
    expect(dns.txt).not.toHaveBeenCalled();
  });

  it("is not there when DNS says so, or holds a different one", async () => {
    for (const code of ["ENOTFOUND", "ENODATA"]) {
      dns.txt.mockRejectedValueOnce(dnsError(code));
      expect(await live(), code).toBe(false);
    }
    dns.txt.mockResolvedValue([["p=somethingElse"]]);
    expect(await live()).toBe(false);
  });

  it("is never taken as missing when DNS did not answer, or there was no key to look for", async () => {
    for (const code of ["ETIMEOUT", "ESERVFAIL", "EREFUSED", "ECONNREFUSED"]) {
      dns.txt.mockRejectedValueOnce(dnsError(code));
      await expect(live(), code).rejects.toThrow(code);
    }
    await expect(dkimIsLive("shop.example.com", OTHERS)).rejects.toThrow(/no signing key/);
  });
});
