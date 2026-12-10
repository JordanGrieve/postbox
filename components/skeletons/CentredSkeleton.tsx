import { PostboxLockup } from "@/components/Logo";
import "../../app/skeleton.css";

/**
 * The placeholder for /sign-in and /sign-up: the lockup above one block, in
 * the page's own .auth-page (app/auth.css, which the two loading.tsx files
 * import), so it is centred and padded by the same rules as the page and the
 * lockup does not move when that arrives.
 *
 * The block stands in for Clerk's form. These pages do not wait on anything
 * server-side, so the skeleton only shows during a client-side navigation to
 * them, while the route's payload is in flight; Clerk then mounts and draws
 * its own loading state inside the form. Drawing a fake form here would put
 * two different loading states in sequence. How tall the form is, only Clerk
 * knows; 380px is the sign-in card with Google and an email box.
 *
 * /no-access used to be a second shape of this. It wears its own page's
 * classes now (app/no-access/loading.tsx).
 */
export default function CentredSkeleton({ label }: { label: string }) {
  return (
    <div className="auth-page pbk" role="status" aria-busy="true" aria-label={label}>
      <div aria-hidden style={{ display: "contents" }}>
        <PostboxLockup color="var(--ink)" />
        <div className="pbk-fill" style={{ width: "min(400px, 100%)", height: 380, borderRadius: 16 }} />
      </div>
    </div>
  );
}
