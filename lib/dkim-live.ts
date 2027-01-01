import { Resolver } from "node:dns/promises";
import type { DnsRecord } from "@/db/schema";
import { signingKey } from "./sending-domain";

/** What DNS answers for a name: each value it holds, or none. */
export type LookUp = (host: string, type: DnsRecord["type"]) => Promise<string[]>;

/**
 * Whether the signing key Resend has just given for a domain is in that
 * domain's DNS already.
 *
 * ── WHY ASK ──
 * Resend gives a domain the same key each time it is added (tried against the
 * real thing, 1 Jan 2027). So a key that is there before anybody has been told
 * what to add was put there by whoever had the domain last, and the person
 * adding it now has shown nothing. Resend would still pass them, and they could
 * send as somebody else's business.
 *
 * Throws when DNS does not say, because "don't know" must not count as "no".
 */
export async function dkimIsLive(
  domain: string,
  records: readonly DnsRecord[],
  lookUp: LookUp = askDns,
): Promise<boolean> {
  const key = signingKey(records);
  if (!key) throw new Error("Resend gave no signing key to look for");
  // Resend's name for it leaves off some of the domain, and how much depends on
  // the domain: "resend._domainkey.shop" for shop.example.com.
  const selector = key.name.slice(0, key.name.indexOf("._domainkey"));
  const there = await lookUp(`${selector}._domainkey.${domain}`, key.type);
  return there.some((value) => plain(value).includes(plain(key.value)));
}

/** Without what a DNS provider may add round it: spaces, quotes, a last dot. */
const plain = (value: string) =>
  value
    .replace(/[\s"]/g, "")
    .replace(/[.;]+$/, "")
    .toLowerCase();

const NOTHING_THERE = new Set(["ENOTFOUND", "ENODATA"]);

async function askDns(host: string, type: DnsRecord["type"]): Promise<string[]> {
  const dns = new Resolver({ timeout: 2_000, tries: 2 });
  try {
    if (type === "CNAME") return await dns.resolveCname(host);
    // A long one comes in pieces.
    return (await dns.resolveTxt(host)).map((pieces) => pieces.join(""));
  } catch (err) {
    if (NOTHING_THERE.has((err as NodeJS.ErrnoException).code ?? "")) return [];
    throw err;
  }
}
