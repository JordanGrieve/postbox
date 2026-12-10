"use client";

import { useRef, type ReactNode } from "react";
import { useClerk } from "@clerk/nextjs";
import { Button, type ButtonLook } from "@/components/Button";
import { clearLocalDrafts } from "@/lib/use-local-draft";

/**
 * The only way to sign out of Postbox.
 *
 * Clerk's own `<SignOutButton>` runs entirely in the browser: it drops Clerk's
 * cookie and navigates, and no server code of ours is involved. That is fine
 * for a plain tenant and wrong for an operator, who may be sitting inside a
 * client's workspace with an open row in impersonation_sessions and two admin
 * cookies in their browser. Signing out that way abandoned the row — see
 * app/api/impersonation/sign-out/route.ts for what that costs.
 *
 * So: our server first, Clerk second. The POST closes the session and clears
 * `pb_admin_ws` / `pb_admin_imp`; only then does Clerk's sign-out run.
 *
 * ORDER MATTERS AND CANNOT BE PARALLELISED. The endpoint identifies the
 * operator from Clerk's session, so it has to be reached while that session is
 * still valid. Firing both at once races Clerk's cookie clear and would
 * intermittently produce the exact bug this replaces.
 *
 * FAILURE IS NOT ALLOWED TO TRAP ANYONE. Offline, 500, DNS, blocked request —
 * the catch swallows all of it and sign-out proceeds. Being unable to sign out
 * because an audit write failed would be a far worse bug than a stale audit
 * row, especially on a shared machine.
 *
 * With a `variant` it is one of the product's buttons (the console's sidebar,
 * /no-access). Without one it is a bare <button> that takes the caller's
 * class, for the mail nav, where it is a row of a menu.
 */
export default function AuditedSignOutButton({
  variant,
  wide,
  className,
  role,
  children,
}: Pick<ButtonLook, "variant" | "wide" | "className"> & {
  /** e.g. "menuitem" when the button sits inside a role="menu" container. */
  role?: string;
  children: ReactNode;
}) {
  const { signOut } = useClerk();
  // A ref, not state: double-clicking must not fire two sign-outs, but a
  // re-render here would be pointless — the page is about to be replaced.
  const leaving = useRef(false);

  async function handleSignOut() {
    if (leaving.current) return;
    leaving.current = true;

    try {
      await fetch("/api/impersonation/sign-out", {
        method: "POST",
        // Same-origin so Clerk's session cookie is sent; the endpoint needs it
        // to know which operator is leaving.
        credentials: "same-origin",
      });
    } catch {
      // Deliberately empty. The endpoint logs its own failures server-side;
      // a client that cannot reach it must still get signed out.
    }

    // Unsent replies and newsletter text kept on this device
    // (lib/use-local-draft.ts) hold customer data, and the next person at a
    // shared computer is not entitled to them. Cleared before Clerk's
    // sign-out, which navigates away, and none kept while it runs: a reply
    // that finishes sending meanwhile must not write itself back. It
    // swallows every storage error itself, so it cannot trap anyone here.
    //
    // ClerkProvider sets no afterSignOutUrl, so "/" is stated here rather than
    // left to a default that a later provider change could quietly move.
    await clearLocalDrafts(() => signOut({ redirectUrl: "/" }));
  }

  if (variant) {
    return (
      <Button variant={variant} wide={wide} className={className} role={role} onClick={handleSignOut}>
        {children}
      </Button>
    );
  }
  return (
    <button type="button" className={className} role={role} onClick={handleSignOut}>
      {children}
    </button>
  );
}
