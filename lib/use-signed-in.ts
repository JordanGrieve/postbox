"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether this browser is signed in, for a public page to word its buttons by.
 *
 * ── A HINT, NEVER A CHECK ──
 * The public pages are prerendered and skip Clerk (proxy.ts, AuthProvider.tsx),
 * so the server cannot say. Clerk keeps the time of the last sign-in in a
 * cookie a page may read, __client_uat, with a suffix for some instances, and
 * sets it to 0 at sign-out. The cookie can outlive the session, and then
 * /inbox asks for a sign-in as it always would. Nothing may be shown or
 * allowed on the strength of this.
 */
export function signedInHint(cookies: string): boolean {
  return cookies.split(";").some((cookie) => {
    const [name = "", value = ""] = cookie.trim().split("=");
    return (name === "__client_uat" || name.startsWith("__client_uat_")) && Number(value) > 0;
  });
}

/** Signed in or out in another tab: read again when this one is looked at. */
function onReturn(changed: () => void) {
  window.addEventListener("focus", changed);
  // Back from the browser's own cache, where nothing else runs again.
  window.addEventListener("pageshow", changed);
  return () => {
    window.removeEventListener("focus", changed);
    window.removeEventListener("pageshow", changed);
  };
}

/** False on the server and while the page starts, then what the cookie says. */
export function useSignedIn(): boolean {
  return useSyncExternalStore(
    onReturn,
    () => signedInHint(document.cookie),
    () => false,
  );
}
