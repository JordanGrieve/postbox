type Env = Readonly<Record<string, string | undefined>>;

/**
 * The addresses a signed-in session may come from. Clerk refuses a session
 * made anywhere else, which protects against a cookie leaked to, or planted
 * by, another subdomain.
 *
 * ── STAGING NAMES ITSELF (2 Jan 2027) ──
 * Staging is a Vercel preview with an address of its own. It was never on this
 * list, so everybody who signed in there was taken for signed out. A preview
 * adds the two addresses Vercel gives it: the branch's, which stays the same,
 * and this one build's. Read from Vercel, not a *.vercel.app pattern, because
 * anybody can have one of those. Production adds nothing.
 */
export function authorizedParties(env: Env): string[] {
  const parties = ["https://postbox.help", "http://localhost:3000", "http://localhost:8080"];
  if (env.VERCEL_ENV === "preview") {
    for (const host of [env.VERCEL_BRANCH_URL, env.VERCEL_URL]) {
      if (host) parties.push(`https://${host}`);
    }
  }
  return parties;
}
