import { looksLikeEmail } from "./email-address";
import { isRoleOrNoReplyAddress } from "./auto-reply";

/**
 * Who a new conversation is with, for an email that arrives at a workspace's
 * Postbox address.
 *
 * Pure: the caller parses the payload and passes in its own "is this one of
 * ours" test (isSelfAddress in lib/auto-reply-guards.ts needs config, which
 * must not be imported here).
 *
 * ── THE RULE ──
 * The customer is the From address, except when the From is a website
 * builder's notification sender AND the email names exactly one Reply-To
 * that is a real person's mailbox. Then the Reply-To is the customer.
 *
 * ── WHY ──
 * A Wix, Squarespace, Shopify, WordPress or Webflow form cannot be pointed at
 * Postbox directly, so the route for those sites (lib/form-platforms.ts) is
 * to send the builder's notification email here. Every one of those comes
 * From the builder — no-reply@crm.wix.com, form-submission@squarespace.info,
 * mailer@shopify.com, wordpress@ the site — and names the visitor only in
 * Reply-To. Reading From alone filed every enquiry under the builder, so the
 * owner's reply went to a no-reply address and the visitor heard nothing.
 *
 * ── WHY SO NARROW ──
 * Reply-To is the sender's to write, exactly as From is, so trusting it
 * opens no door that a forged From does not already open. But a real person
 * with a Reply-To pointing at a second address of theirs should keep being
 * filed under the address they wrote from, and a newsletter from no-reply@
 * with a Reply-To of support@ is not made more of a customer by this. So:
 *  - the From must look like a machine (isFormNotificationSender);
 *  - exactly one Reply-To, after de-duplication: two or more means the
 *    builder put something other than the visitor there;
 *  - the Reply-To must look like an email address, must differ from the
 *    From, must not be one of Postbox's own addresses, and must not itself
 *    be a machine — a no-reply Reply-To changes nothing.
 * Anything else falls back to From, which is what happened before.
 *
 * It changes WHO the new conversation is with, and nothing else: the
 * inbound route still rate-limits on the From it received, de-duplicates on
 * Message-ID, refuses our own mail by From, and threads replies by their
 * per-ticket address, exactly as before.
 */

export type InboundParty = { name: string; email: string };

/**
 * Local parts website builders and form plugins send their notifications
 * from, beyond the no-reply and role addresses isRoleOrNoReplyAddress
 * already knows. Lower case.
 */
const NOTIFIER_LOCAL_PARTS = new Set([
  "mailer", // Shopify: mailer@shopify.com
  "wordpress", // WordPress and Contact Form 7's default From
  "form", "forms",
  "form-submission", "form-submissions", // Squarespace
  "formsubmission", "formsubmissions",
  "submissions",
  "notify",
]);

/**
 * Domains that send form notifications on a business's behalf. Any address
 * at one of these (or a subdomain) is the builder, not a customer.
 */
const NOTIFIER_DOMAINS = [
  "wix.com", // no-reply@crm.wix.com
  "wixforms.com",
  "wixsiteautomations.com",
  "squarespace.info", // form-submission@squarespace.info
  "shopify.com", // mailer@shopify.com
  "webflow.com", // no-reply-forms@webflow.com
];

/** Is this the address a website builder sends its form notifications from? */
export function isFormNotificationSender(email: string): boolean {
  const addr = email.trim().toLowerCase();
  const at = addr.lastIndexOf("@");
  if (at <= 0) return false;
  const local = addr.slice(0, at).split("+")[0]!;
  const domain = addr.slice(at + 1);
  if (isRoleOrNoReplyAddress(addr)) return true;
  if (NOTIFIER_LOCAL_PARTS.has(local)) return true;
  return NOTIFIER_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/**
 * Split an address list ("Ann <a@x.com>, \"Smith, Jo\" <j@y.com>") into
 * addresses, respecting quotes and angle brackets. Accepts what providers
 * hand over: a header string, an array of strings, or objects carrying
 * `email`/`address` and `name`.
 */
export function parseAddressList(v: unknown): InboundParty[] {
  const out: InboundParty[] = [];
  const pushOne = (raw: unknown) => {
    if (raw && typeof raw === "object") {
      const o = raw as Record<string, unknown>;
      const email = String(o.email ?? o.address ?? "").trim().toLowerCase();
      const name = typeof o.name === "string" ? o.name.trim() : "";
      if (email) out.push({ name, email });
      return;
    }
    if (typeof raw !== "string") return;
    for (const part of splitOutsideQuotes(raw)) {
      const angled = part.match(/^\s*"?([^"<]*?)"?\s*<([^<>]+)>\s*$/);
      if (angled) {
        out.push({ name: angled[1]!.trim(), email: angled[2]!.trim().toLowerCase() });
      } else if (part.trim()) {
        out.push({ name: "", email: part.trim().toLowerCase() });
      }
    }
  };
  if (Array.isArray(v)) v.forEach(pushOne);
  else pushOne(v);
  return out;
}

/** Commas separate addresses, except inside "quotes" or <angle brackets>. */
function splitOutsideQuotes(s: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  let angled = false;
  for (const ch of s) {
    if (ch === '"' && !angled) quoted = !quoted;
    else if (ch === "<" && !quoted) angled = true;
    else if (ch === ">" && !quoted) angled = false;
    if (ch === "," && !quoted && !angled) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts;
}

/**
 * The customer on a new conversation: `from`, or the single Reply-To when
 * `from` is a builder's notification sender. See the header for the rule.
 */
export function customerForNewConversation(input: {
  from: InboundParty;
  replyTo: InboundParty[];
  /** True for any address that is Postbox's own or this workspace's. */
  isOurs: (email: string) => boolean;
}): InboundParty & { viaReplyTo: boolean } {
  const fallback = { ...input.from, viaReplyTo: false };
  if (!isFormNotificationSender(input.from.email)) return fallback;

  const distinct = new Map<string, InboundParty>();
  for (const p of input.replyTo) {
    if (!distinct.has(p.email)) distinct.set(p.email, p);
  }
  if (distinct.size !== 1) return fallback;

  const [candidate] = [...distinct.values()];
  const email = candidate!.email;
  if (
    email.length > 254 ||
    !looksLikeEmail(email) ||
    email === input.from.email ||
    input.isOurs(email) ||
    isFormNotificationSender(email)
  ) {
    return fallback;
  }
  return { name: candidate!.name.slice(0, 120), email, viaReplyTo: true };
}
