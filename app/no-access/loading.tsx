import { PostboxLockup } from "@/components/Logo";
import "../skeleton.css";
import "./no-access.css";

/**
 * Shown while working out whether this account has a workspace.
 *
 * Genuinely waits: the page awaits resolveViewer(), which is a Clerk lookup
 * and a database query, and it may then redirect. Somebody who has just
 * signed in and is about to be told they have no access should not watch a
 * blank screen while that is decided.
 *
 * The page's own classes and words (no-access.css): the lockup, a heading, a
 * paragraph, the request-for-access form and Sign out. Most people who land
 * here have not asked yet, so the form is the shape they see.
 */
export default function Loading() {
  return (
    <div className="pbx-page pbk" role="status" aria-busy="true" aria-label="Loading">
      <div className="pbx-card" aria-hidden>
        <div className="pbx-lockup">
          <PostboxLockup />
        </div>
        <div className="pbx-title pbk-text pbk-words" style={{ marginInline: "auto" }}>
          One more step
        </div>
        <div className="pbx-text pbk-text">
          You’re signed in as hello@your-business.co.uk. We set up each business by hand, so tell us yours and
          we’ll email you when your inbox is ready, usually within a day. If you were invited instead, sign in
          with the email the invitation went to.
        </div>
        <div className="pbx-form">
          <div className="pbx-field">
            <span className="pbx-label pbk-text pbk-words">Business name</span>
            <span className="pbx-input pbk-fill" />
          </div>
          <div className="pbx-field">
            <span className="pbx-label pbk-text pbk-words">Anything we should know? (optional)</span>
            {/* A textarea of three rows, in the field's own line height. */}
            <span className="pbx-input pbx-textarea pbk-fill" style={{ height: "calc(3 * 1.5em + 22px)" }} />
          </div>
          <span className="stg-button stg-button--wide pbk-fill">Send request</span>
        </div>
        <div className="pbx-signout">
          <span className="stg-button stg-button--secondary pbk-fill">Sign out</span>
        </div>
      </div>
    </div>
  );
}
