import type { DnsRecord } from "../db/schema";
import type { SendingDomainView } from "../lib/sending-domain";

/** What Resend asks for, in its order. The long one is as long as the real thing. */
export const DNS_RECORDS = [
  { type: "TXT", name: "resend._domainkey", value: `p=${"EXAMPLEKEY".repeat(21)}IDAQAB`, priority: null, found: false },
  { type: "MX", name: "send", value: "feedback-smtp.eu-west-1.example.com", priority: 10, found: false },
  { type: "TXT", name: "send", value: "v=spf1 include:mail.example.com ~all", priority: null, found: false },
  { type: "CNAME", name: "rsend", value: "send.mta.example.com", priority: null, found: false },
] satisfies DnsRecord[];

/** The first `n` of them found. */
export const foundFirst = (n: number): DnsRecord[] => DNS_RECORDS.map((r, i) => ({ ...r, found: i < n }));

/** A shop's own address, waiting for its records unless told otherwise. One that
 *  works has had them all found. */
export function sendingDomain(over: Partial<SendingDomainView> = {}): SendingDomainView {
  const works = over.status === "verified";
  return {
    address: "hello@shop.example.com",
    domain: "shop.example.com",
    status: "pending",
    records: foundFirst(works ? 4 : 0),
    dnsProvider: null,
    workedBefore: works,
    ...over,
  };
}
