import type { Metadata } from "next";
import { SignIn } from "@clerk/nextjs";
import AuthProvider from "@/components/AuthProvider";
import { clerkAppearance } from "@/lib/clerk-appearance";
import { PostboxLockup } from "@/components/Logo";
import "../../auth.css";

/**
 * Not indexed, and that is two fixes rather than one.
 *
 * A sign-in form has no search value — nobody looking for a shared support
 * inbox is served by landing on a Google button. And because it declared no
 * metadata of its own it inherited the root layout's canonical, so it was
 * telling search engines it was a duplicate of the marketing homepage. An
 * inherited canonical is not a harmless default; see app/pricing/page.tsx.
 *
 * noindex settles both: nothing to index, so nothing to canonicalise.
 */
export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
};

export default function SignInPage() {
  return (
    <AuthProvider>
      {/* <main>: the page had no landmark (28 Nov 2026 review), and the
          skip link in the root layout targets #main. */}
      <main id="main" className="auth-page">
        <PostboxLockup color="var(--ink)" />
        <SignIn appearance={clerkAppearance} />
      </main>
    </AuthProvider>
  );
}
