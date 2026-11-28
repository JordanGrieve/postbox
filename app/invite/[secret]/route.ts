import { NextResponse } from "next/server";
import { INVITE_COOKIE, looksLikeInviteSecret } from "@/lib/invite-link";
import { INVITE_TTL_HOURS } from "@/lib/invite-expiry";

/**
 * /invite/<secret> — the button in a client's or teammate's invite email
 * (28 Nov 2026). See lib/invite-link.ts for the whole design.
 *
 * It does one thing: puts the secret in an httpOnly cookie on this device and
 * sends the browser on to /sign-up, with nothing in the URL. The claim happens
 * after sign-up (or sign-in), in resolveWorkspace, which reads the cookie. An
 * already signed-in visitor is sent on by Clerk's sign-up page to the app,
 * where the same claim runs.
 *
 * ── THE ONLY URL THAT CARRIES THE SECRET ──
 * This request's own. proxy.ts does not run on it (its matcher skips
 * /invite/…), so Clerk never sees it and cannot copy it into a handshake or a
 * sign-in redirect_url. Nothing here logs. The redirect is relative, carries
 * no-referrer, and is never cached.
 *
 * ── NOT A CLAIM, AND NO DATABASE ──
 * GET changes nothing on the server. Mail scanners and link previewers fetch
 * every URL in a message; if this claimed or spent the invite they would burn
 * it before the person clicked. The cookie they get dies with their sandbox.
 * And because nothing is looked up, every request — a live secret, a dead
 * one, junk — gets the same answer, so this cannot be used to test guesses.
 * Junk is simply not stored.
 */

type Ctx = { params: Promise<{ secret: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { secret } = await ctx.params;
  const res = new NextResponse(null, {
    status: 303,
    headers: {
      Location: "/sign-up",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
  if (looksLikeInviteSecret(secret)) {
    res.cookies.set(INVITE_COOKIE, secret, {
      httpOnly: true,
      // Lax, not strict: the click arrives from a mail client or webmail, a
      // cross-site navigation, and so do the returns from a Google or Apple
      // sign-up. Lax cookies are sent on those top-level GETs.
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      // As long as an invite can live. A claimed or renewed invite's hash is
      // gone, so a cookie that outlives it opens nothing.
      maxAge: INVITE_TTL_HOURS * 60 * 60,
    });
  }
  return res;
}
