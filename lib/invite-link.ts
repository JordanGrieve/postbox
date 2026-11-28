import { createHash } from "node:crypto";
import { APP_URL } from "./config";
import { generateInviteSecret, tokensEqual } from "./tokens";

/**
 * The secret in an invite email's link (28 Nov 2026).
 *
 * ── WHY ──
 * An invite is an `agents` row with an INVITE_ placeholder id, and until this
 * it was claimed by whoever first signed in with a verified address matching
 * it. The address proved who signed up; nothing proved they had read the
 * invite. A typo, or a work address that had passed to somebody else, was
 * enough. Now the claim also needs this secret, which only the invite email
 * carries.
 *
 * ── HOW IT TRAVELS ──
 *   1. The email's button is /invite/<secret> (inviteLinkUrl).
 *   2. app/invite/[secret]/route.ts puts the secret in an httpOnly cookie
 *      (INVITE_COOKIE) and redirects to /sign-up with nothing in the URL. That
 *      first request is the only one whose URL carries it; proxy.ts does not
 *      run on it, so Clerk never copies it into a redirect.
 *   3. Sign-up or sign-in happens as usual, and the first page after it runs
 *      resolveWorkspace (lib/workspace.ts), which reads the cookie and hands
 *      it to claimInviteForEmail with the verified address.
 *
 * ── WHAT IS STORED ──
 * Only hashInviteSecret(secret), in agents.invite_token_hash. A new one is
 * written whenever the invite is sent or renewed, which kills the old link,
 * and the claim clears it, so a link works once. It dies with the invite's
 * expiry because the claim checks both. The comparison is constant-time.
 *
 * Pure apart from the random source: no database, no Clerk.
 */

/** The httpOnly cookie that carries the secret from the link to the claim. */
export const INVITE_COOKIE = "pb_invite";

/** A secret and the hash to store for it. The secret goes in the email only. */
export function newInviteSecret(): { secret: string; hash: string } {
  const secret = generateInviteSecret();
  return { secret, hash: hashInviteSecret(secret) };
}

/** What agents.invite_token_hash holds for a secret: SHA-256, hex. */
export function hashInviteSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/**
 * Shape check before a value from a URL or a cookie is used: exactly what
 * generateInviteSecret makes, 64 lowercase hex characters.
 */
export function looksLikeInviteSecret(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

/**
 * Does the secret this browser presented belong to the invite whose hash is
 * stored? False when either is missing, so an invite with no hash (sent before
 * links carried one) can never be claimed. Compared in constant time.
 */
export function inviteSecretMatches(
  presented: string | null | undefined,
  storedHash: string | null | undefined,
): boolean {
  if (!presented || !storedHash || !looksLikeInviteSecret(presented)) return false;
  return tokensEqual(hashInviteSecret(presented), storedHash);
}

/** The link an invite email's button points at. */
export function inviteLinkUrl(secret: string): string {
  return `${APP_URL}/invite/${secret}`;
}
