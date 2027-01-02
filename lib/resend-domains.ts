import "server-only";
import { Resend } from "resend";
import type { DnsRecord } from "@/db/schema";
import { recordsFromProvider } from "./sending-domain";

/**
 * A workspace's own domain, at Resend. The rules are in lib/sending-domain.ts
 * and the database half, the only caller, is lib/sending-domain-store.ts.
 *
 * Needs an API key with full access. One that can only send is refused here.
 *
 * ── ONE ACCOUNT FOR EVERYBODY ──
 * A Resend account holds a domain once. One added while trying this out locally
 * with a key to the same account takes a real place and stops the live site
 * adding it, so remove it again afterwards.
 */

export type ProviderDomain = {
  id: string;
  name: string;
  /** Resend's own word. See statusFromProvider. */
  status: string;
  records: DnsRecord[];
};

/** One as the account's list has it, which is without its records. */
export type ListedDomain = Omit<ProviderDomain, "records"> & { createdAt: Date };

export type DomainProvider = {
  create(
    name: string,
  ): Promise<
    | { ok: true; domain: ProviderDomain }
    /** registered: this account or somebody else's has it. invalid: not a
     *  domain. full: our plan there has no room for another. */
    | { ok: false; reason: "registered" | "invalid" | "full" | "unavailable" }
  >;
  /** Null when Resend no longer has it. Throws when it does not answer. */
  get(id: string): Promise<ProviderDomain | null>;
  /** Ask Resend to look for the records now. It answers before it has looked. */
  verify(id: string): Promise<void>;
  /** Every domain in the account, ours included. Throws rather than give some. */
  list(): Promise<ListedDomain[]>;
  /** True when Resend does not have it any more. */
  remove(id: string): Promise<boolean>;
  /** A page at the domain's DNS provider that adds the records, if it has one. */
  connectLink(id: string): Promise<{ provider: string; url: string } | null>;
};

/** Ireland, where our own domains are. It cannot be changed afterwards. */
const REGION = "eu-west-1";

/** The most Resend gives in one go. */
const PAGE = 100;

/** The SDK waits for ever for an answer, and every caller is a person watching
 *  a button or a job with a minute to run. It gives an error when this is up. */
const ANSWER_MS = 10_000;
const soon = () => ({ signal: AbortSignal.timeout(ANSWER_MS) });

/** Resend's SDK does not have this one yet. */
type ConnectLink = {
  supported: boolean;
  dns_provider?: string;
  links?: { purpose: string; url: string }[];
};

export function resendDomains(apiKey = process.env.RESEND_API_KEY): DomainProvider {
  const resend = new Resend(apiKey);

  return {
    async create(name) {
      const { data, error } = await resend.domains.create(
        {
          name,
          region: REGION,
          // Sending only. Receiving would ask for an MX record on the domain
          // itself, and adding that would stop the shop's own email arriving.
          capabilities: { sending: "enabled", receiving: "disabled" },
          openTracking: false,
          clickTracking: false,
        },
        soon(),
      );
      if (!error) {
        return {
          ok: true,
          domain: { id: data.id, name, status: data.status, records: recordsFromProvider(data.records) },
        };
      }
      if (/registered already/i.test(error.message)) return { ok: false, reason: "registered" };
      if (error.statusCode === 422) return { ok: false, reason: "invalid" };
      // A 403 with no name of its own, so its words are all there is to go by.
      if (/domain limit/i.test(error.message)) {
        console.error("[sending-domain] a client was turned away: our Resend plan has no room for another domain");
        return { ok: false, reason: "full" };
      }
      console.error("[sending-domain] Resend would not take a new domain:", error);
      return { ok: false, reason: "unavailable" };
    },

    async get(id) {
      const { data, error } = await resend.domains.get(id, soon());
      if (!error) {
        return { id: data.id, name: data.name, status: data.status, records: recordsFromProvider(data.records) };
      }
      if (error.statusCode === 404) return null;
      throw new Error(`Resend did not give the domain: ${error.message}`);
    },

    async verify(id) {
      const { error } = await resend.domains.verify(id, soon());
      // One that has gone is for get to say, so "Check now" can show it.
      if (error && error.statusCode !== 404) throw new Error(`Resend did not check the domain: ${error.message}`);
    },

    async list() {
      const all: ListedDomain[] = [];
      for (let after: string | undefined; ; ) {
        const { data, error } = await resend.domains.list(
          { limit: PAGE, ...(after ? { after } : {}) },
          soon(),
        );
        if (error) throw new Error(`Resend did not list the domains: ${error.message}`);
        all.push(
          ...data.data.map(({ id, name, status, created_at }) => ({
            id,
            name,
            status,
            createdAt: new Date(created_at),
          })),
        );
        after = data.data.at(-1)?.id;
        if (!data.has_more || !after) return all;
      }
    },

    async remove(id) {
      const { error } = await resend.domains.remove(id, soon());
      return !error || error.statusCode === 404;
    },

    async connectLink(id) {
      const { data, error } = await resend.get<ConnectLink>(`/domains/${id}/connect-link`, soon());
      if (error) {
        console.warn("[sending-domain] no one-click link: %s", error.message);
        return null;
      }
      const url = data.links?.find((l) => l.purpose === "mail")?.url;
      // It is somewhere a person is about to be sent, so it has to be a page.
      if (!data.supported || !data.dns_provider || !url?.startsWith("https://")) return null;
      return { provider: data.dns_provider, url };
    },
  };
}
