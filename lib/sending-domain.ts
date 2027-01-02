import type { DnsRecord, SendingDomainStatus } from "@/db/schema";
import { looksLikeEmail } from "./email-address";

/**
 * A workspace sending from its own address: which addresses it may use, and
 * what the mail provider's answers mean to us. Pure, so the settings screen can
 * import it. The database half is lib/sending-domain-store.ts, and the calls to
 * Resend are lib/resend-domains.ts.
 */

/** What the settings screen shows. */
export type SendingDomainView = {
  /** "hello@shop.com". In use only when `status` is verified. */
  address: string;
  domain: string;
  status: SendingDomainStatus;
  records: DnsRecord[];
  /** Whoever runs its DNS, if they can add the records for the owner. */
  dnsProvider: string | null;
  /** It has worked before, so a failure is something that broke. */
  workedBefore: boolean;
};

/** How long a domain nobody finished setting up keeps its place. Each one
 *  takes one of the few the provider's plan allows. */
export const ABANDONED_AFTER_DAYS = 30;

/** How long a domain that never worked stays with whoever was given its records.
 *  Long enough for somebody to get round to adding them, after which the next
 *  workspace to add it would be sending on their DNS. */
export const FORGOTTEN_AFTER_DAYS = 90;

/** And how many of those one workspace can have. Room for a few typing
 *  mistakes, and not for collecting other people's. */
export const KEPT_UNFINISHED = 3;

/** Mailboxes anybody can have. Nobody can add a DNS record to one of these, so
 *  it is refused on the spot instead of waiting for ever. */
const PUBLIC_MAILBOXES = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.co.uk",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "live.co.uk",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "aol.co.uk",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "gmx.co.uk",
  "zoho.com",
  "mail.com",
  "btinternet.com",
  "sky.com",
  "talktalk.net",
  "virginmedia.com",
  "ntlworld.com",
  "blueyonder.co.uk",
]);

/** The plain form of each part. An address may hold more; a From line written
 *  for other people's mail apps is safer without it. */
const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export type SenderAddress = { localPart: string; domain: string };

export type SenderAddressResult =
  | { ok: true; value: SenderAddress }
  | { ok: false; error: string };

/**
 * Read the address somebody typed. `ours` is Postbox's own domains: a workspace
 * sending from one of those would be sending as us.
 */
export function parseSenderAddress(input: unknown, ours: readonly string[]): SenderAddressResult {
  const typed = typeof input === "string" ? input.trim().toLowerCase() : "";
  if (!typed) return { ok: false, error: "Type an email address." };
  const at = typed.lastIndexOf("@");
  const localPart = typed.slice(0, at);
  const domain = typed.slice(at + 1);
  if (
    !looksLikeEmail(typed) ||
    !LOCAL_PART.test(localPart) ||
    localPart.includes("..") ||
    !DOMAIN.test(domain)
  ) {
    return { ok: false, error: "That doesn’t look like an email address. Try one like hello@yourshop.com." };
  }
  if (ours.some((own) => domain === own || domain.endsWith(`.${own}`))) {
    return { ok: false, error: "That’s one of Postbox’s own addresses. Use one from your own website." };
  }
  if (PUBLIC_MAILBOXES.has(domain)) {
    return {
      ok: false,
      error: `An @${domain} address can’t be used here. Use one from your own website, like hello@yourshop.com.`,
    };
  }
  return { ok: true, value: { localPart, domain } };
}

/** The bare address in a From header, lower case. */
export function addressIn(from: string): string {
  const angled = /<([^<>]+)>\s*$/.exec(from);
  return (angled ? angled[1]! : from).trim().toLowerCase();
}

/**
 * What Resend calls a domain, as one of our three, or null to leave it as it
 * is.
 *
 * partially_verified can send: we only ever ask for sending, and it then means
 * the records for one of Resend's two sending servers have been found.
 *
 * Two do not say by themselves. temporary_failure is a domain that worked and
 * has lost a record, for the three days Resend goes on looking.
 * partially_failed is "verified, but one of the features is not". domainStatus
 * then goes by whether the signing key is there.
 */
export function statusFromProvider(status: string): SendingDomainStatus | null {
  switch (status) {
    case "verified":
    case "partially_verified":
      return "verified";
    case "not_started":
    case "pending":
      return "pending";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

/** The record that says a domain lets us sign for it. Every domain has one. */
export function signingKey(records: readonly DnsRecord[]): DnsRecord | undefined {
  return records.find((r) => r.name.includes("._domainkey"));
}

/**
 * The same, for a domain whose records we have as well. One is not working
 * until its signing key has been found, whatever Resend calls it. The key is
 * what shows the domain is theirs, and every other record is the same for all of
 * Resend's customers, so it may be there from some other service. And it stops
 * working when the key goes, as it does when a shop moves its DNS: without it
 * their emails are taken for somebody else's, and go to spam.
 */
export function domainStatus(domain: {
  status: string;
  records: readonly DnsRecord[];
}): SendingDomainStatus | null {
  const status = statusFromProvider(domain.status);
  return status === "failed" || signingKey(domain.records)?.found ? status : "pending";
}

/** How far Resend's clock may be behind ours. The two were a quarter of a second
 *  apart when this was tried (1 Jan 2027). */
const CLOCKS_APART_MS = 5_000;

/**
 * Whether one in our Resend account was added from here, as far as the note of
 * whose it is can tell: it has the id we last wrote down, or it was made since we
 * asked for it and never heard.
 *
 * ── ANYTHING ELSE IS NOT OURS TO REMOVE ──
 * The account holds Postbox's own domains too, any an operator added by hand, and
 * those of whatever else is using the same key. The name alone says nothing.
 */
export function addedFromHere(
  note: { domain: string; providerId: string | null; askedAt: Date | null },
  there: { id: string; name: string; createdAt: Date },
): boolean {
  if (there.id === note.providerId) return true;
  if (there.name !== note.domain || note.askedAt === null) return false;
  return there.createdAt.getTime() >= note.askedAt.getTime() - CLOCKS_APART_MS;
}

type ProviderRecord = {
  type: string;
  name: string;
  value: string;
  status: string;
  priority?: number;
};

/** The records to show, without any kind this screen cannot explain. */
export function recordsFromProvider(records: readonly ProviderRecord[]): DnsRecord[] {
  return records.flatMap((r) =>
    r.type === "MX" || r.type === "TXT" || r.type === "CNAME"
      ? [{ type: r.type, name: r.name, value: r.value, priority: r.priority ?? null, found: r.status === "verified" }]
      : [],
  );
}

/** "godaddy" as the company writes it. */
export function dnsProviderName(provider: string): string {
  const known: Record<string, string> = {
    cloudflare: "Cloudflare",
    godaddy: "GoDaddy",
    ionos: "IONOS",
    vercel: "Vercel",
  };
  return known[provider.toLowerCase()] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}
