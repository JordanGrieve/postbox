import "../../skeleton.css";

/**
 * The hosted signup form, while its workspace is being looked up.
 *
 * ── WHY THIS ONE MATTERS MORE THAN THE OTHERS ──
 * Every public page has a loading.tsx now (tests/skeletons.test.tsx requires
 * one), but most are prerendered (/pricing, /privacy, /terms, /s/done) or
 * dynamic only because they await searchParams, so theirs only show during a
 * client-side navigation — see components/skeletons/CardSkeleton.tsx.
 *
 * This one is different: it awaits getWorkspaceByApiKey, a real database round
 * trip over neon-http, before it can render anything at all. And it is the
 * page a STRANGER lands on from a client's website having clicked "subscribe",
 * with no session and no reason to wait — the audience least willing to look
 * at a blank screen and most likely to read one as broken.
 *
 * ── THE NAME IS THE ONE THING THAT CANNOT BE DRAWN ──
 * The heading is "Subscribe to {workspace name}", and the workspace name IS
 * what the query is fetching. So the placeholder shows a bar where the title
 * goes rather than inventing a title — guessing "Subscribe to…" and then
 * replacing it would be a visible change of words, which reads worse than a
 * bar becoming text. The bar is as long as a usual one: two lines on a phone.
 *
 * Every element wears the REAL .s-* class from app/s/subscribe.css, so the
 * card padding, field spacing, input height and button size are declared once
 * and this cannot drift from the form it stands in for. The words under the
 * title are the page's own, painted over, so they wrap where it does. The
 * paragraph is single opt-in's, which is most workspaces'.
 */
export default function SubscribeLoading() {
  return (
    <div className="s-card pbk" role="status" aria-busy="true" aria-label="Loading the signup form">
      <div aria-hidden>
        {/* The real h1 and p, which the card styles by tag. Hidden, so it is
            no heading to anybody. */}
        <h1 className="pbk-text pbk-words">Subscribe to Your local bakery</h1>
        <p className="pbk-text pbk-words">
          Enter your email to join the list. We’ll send you a welcome message, and every email has a one-press
          unsubscribe link.
        </p>

        {["Your name (optional)", "Email address"].map((words) => (
          <div className="s-field" key={words}>
            <span className="s-label pbk-text pbk-words">{words}</span>
            {/* &nbsp; so the box gets the same line box the real input gets
                from its 15px type; an empty div collapses to its padding. */}
            <div className="s-input pbk-fill">&nbsp;</div>
          </div>
        ))}

        <div className="stg-button s-go pbk-fill">Subscribe</div>

        <p className="s-fine pbk-text pbk-words" style={{ marginTop: 18, marginBottom: 0 }}>
          You can unsubscribe at any time using the link in any email we send.
        </p>
      </div>
    </div>
  );
}
