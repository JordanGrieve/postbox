import type { Metadata } from "next";
import { SignUp } from "@clerk/nextjs";
import AuthProvider from "@/components/AuthProvider";
import { clerkAppearance } from "@/lib/clerk-appearance";
import { PostboxLockup } from "@/components/Logo";
import "../../auth.css";

// Same reasoning as the sign-in page: no search value, and declaring no
// metadata meant inheriting the homepage's canonical.
export const metadata: Metadata = {
  title: "Sign up",
  robots: { index: false, follow: false },
};

export default function SignUpPage() {
  return (
    <AuthProvider>
      {/* <main>: the page had no landmark (28 Nov 2026 review), and the
          skip link in the root layout targets #main. */}
      <main id="main" className="auth-page">
        <PostboxLockup color="var(--ink)" />
        <SignUp appearance={clerkAppearance} />
      </main>
    </AuthProvider>
  );
}
