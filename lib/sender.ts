import type { Workspace } from "@/db/schema";
import { campaignFromHeader } from "./newsletter";
import { addressIn } from "./sending-domain";

/**
 * Who a workspace's email is from. Pure; every send on a workspace's behalf
 * asks here.
 *
 * ── THE SHOP'S ADDRESS, AND OURS BEHIND IT (1 Jan 2027) ──
 * A workspace with a verified domain sends from its own address. A domain can
 * stop working at any moment, because its records are on somebody else's DNS,
 * and Resend then refuses every email from it. So each send carries both, and
 * sendFrom tries ours when theirs is refused. A customer's answer never waits
 * on a shop's DNS, and one shop's broken domain is never taken for the mail
 * provider being down, which would stop everybody's newsletters.
 */
export type Sender = {
  /** The From header. */
  from: string;
  /** The same name on Postbox's address. Null when `from` is already that. */
  backupFrom: string | null;
};

/** `shared` is Postbox's address for this kind of email. */
export function senderFor(
  workspace: Pick<Workspace, "name" | "senderEmail">,
  shared: string,
): Sender {
  const ours = campaignFromHeader(workspace.name, shared);
  return workspace.senderEmail
    ? { from: campaignFromHeader(workspace.name, workspace.senderEmail), backupFrom: ours }
    : { from: ours, backupFrom: null };
}

export const SENT_FROM_HEADER = "X-Postbox-From";

/**
 * On every email sent for a workspace, naming the address it was sent from. One
 * from a shop's own address can come back here, through the forwarding the shop
 * has set up on it, and this is how app/api/inbound/route.ts tells it from
 * something the shop wrote. The From alone is not enough, because some mailing
 * lists put the shop's address on everybody's.
 */
export const sentFrom = (from: string) => ({ [SENT_FROM_HEADER]: addressIn(from) });

/**
 * Send, and send again from Postbox's address if Resend will not have the
 * workspace's own.
 *
 * ── ANY 403, WHATEVER IT SAYS ──
 * Resend has no name for an address it will not send from. On 1 Jan 2027 a
 * domain it could not verify was a 403 "validation_error", and the next reason
 * may be worded some other way. A 403 is about the sender and never about the
 * person written to, and ours going through is what says which sender. Then
 * `onRefused` is told, so nothing else is sent from theirs. If ours does not go
 * through, nobody can say whose fault it was, and the next email will tell.
 *
 * The second try can carry the same idempotency key. Resend does not use one up
 * on an email it refused (tried against the real thing, 1 Jan 2027), and the
 * first was refused, so nobody can get two.
 */
export async function sendFrom<R extends { error: { statusCode?: number | null } | null }>(
  sender: Sender,
  send: (from: string) => Promise<R>,
  onRefused: (from: string) => Promise<void>,
): Promise<R> {
  const first = await send(sender.from);
  if (sender.backupFrom === null || first.error?.statusCode !== 403) return first;
  const second = await send(sender.backupFrom);
  if (!second.error) await onRefused(sender.from);
  return second;
}
