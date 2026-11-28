/**
 * How long an invite can be claimed for.
 *
 * Pure: no database, so lib/team.ts and the console can use it without
 * pulling db/index.ts in (see the note at the top of lib/team.ts).
 *
 * ── WHY INVITES EXPIRE ──
 * An invite is an `agents` row with an INVITE_ placeholder id, claimed by the
 * first sign-in with a VERIFIED address that matches it and, since 28 Nov
 * 2026, the secret from its email's link (lib/invite-link.ts). Until then
 * the row was claimable forever, so an invite to a mistyped address, or to a
 * work address that later passed to somebody else, was a standing grant to a
 * client's customer mail.
 *
 * Jordan asked for "24 hours, maybe 48". 48, so an invite sent on a Friday
 * afternoon still works on Sunday evening. Resending (the operator's "Resend
 * invite", or an owner inviting the same address again from Settings → Team)
 * gives a fresh window.
 *
 * After it passes, signing in with that address claims nothing: the person
 * lands on /no-access like anybody else, and the expired row stops counting
 * as "this address is taken" everywhere an address is checked
 * (getAgentByEmail in lib/data.ts).
 */

/** Placeholder clerk id prefix for an invite nobody has claimed yet. */
export const INVITE_PREFIX = "INVITE_";

/**
 * Nobody has signed in to this agent row yet: an INVITE_ invite, or a SEED_
 * demo row. Here rather than in lib/workspace.ts (which re-exports it) so
 * that pure code and lib/data.ts can ask without importing Clerk.
 */
export function isPlaceholderClerkId(clerkUserId: string): boolean {
  return clerkUserId.startsWith("SEED_") || clerkUserId.startsWith(INVITE_PREFIX);
}

/** How long an invite stays claimable, from when it was sent or last resent. */
export const INVITE_TTL_HOURS = 48;

const INVITE_TTL_MS = INVITE_TTL_HOURS * 60 * 60 * 1000;

/** When an invite sent at `now` stops being claimable. */
export function inviteExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + INVITE_TTL_MS);
}

/**
 * Has this agent row's invite run out?
 *
 * Only an INVITE_ row can expire: a signed-in member is not an invite, and a
 * SEED_ demo row is claimable by design. An INVITE_ row with no expiry is
 * expired, matching the claim in lib/workspace.ts, where NULL never compares
 * greater than now().
 */
export function isInviteExpired(
  row: { clerkUserId: string; inviteExpiresAt: Date | null },
  now: Date = new Date(),
): boolean {
  if (!row.clerkUserId.startsWith(INVITE_PREFIX)) return false;
  if (!row.inviteExpiresAt) return true;
  return row.inviteExpiresAt.getTime() <= now.getTime();
}

/**
 * May an operator withdraw this row to give its address a workspace of its
 * own? Only an unclaimed TEAMMATE invite (28 Nov 2026).
 *
 * Any tenant can invite any address, and an invite holds its address for 48
 * hours (getAgentByEmail), so without this a tenant could stop the operator
 * creating a workspace for somebody, or approving their request, by inviting
 * them first. A teammate invite is a tenant's to send and the operator's to
 * overrule.
 *
 * Not a signed-in member or a demo seed: those are somebody's real access.
 * Not an owner's invite either: that is the workspace an operator created
 * for this address and nobody has claimed yet, and withdrawing it would leave
 * that workspace with nobody to own it. The operator deletes that workspace
 * instead, if it is the wrong one.
 */
export function isWithdrawableInvite(row: { clerkUserId: string; role: string }): boolean {
  return row.clerkUserId.startsWith(INVITE_PREFIX) && row.role === "member";
}
