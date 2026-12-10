import "../../app/skeleton.css";

/**
 * The placeholder for a centred single-card page.
 *
 * Shared by the public subscribe and unsubscribe flows, which are the same
 * shape wearing different class prefixes: a card, a heading, a line or two of
 * explanation, and sometimes a control. Writing five near-identical files
 * would guarantee that the day one of them changed, four would not.
 *
 * ── WHY THESE PAGES HAVE A SKELETON AT ALL ──
 * Most of them render fast enough that the boundary never shows on a first
 * load. It is not the first load these are for: `loading.tsx` also drives the
 * Suspense boundary during CLIENT-SIDE navigation, while the RSC payload is in
 * flight — which happens on statically prerendered routes too, over whatever
 * connection the visitor actually has. A stranger on a train tapping through
 * the confirm flow is the case that matters, and it is invisible from a
 * developer's laptop.
 *
 * ── THE CLASS PREFIX IS A PROP ──
 * `.s-card` and `.u-card` are declared in their own stylesheets with their own
 * padding and radius. Passing the prefix means each placeholder inherits the
 * real card it stands in for, rather than this file re-declaring a box that
 * would drift from both.
 *
 * ── AND SO ARE THE WORDS (10 Dec 2026) ──
 * It drew a number of one-line bars, so a paragraph that takes three lines on
 * a phone was drawn as one and the card grew by as much as 146px when the
 * page arrived. These pages say the same thing to everybody, so the bars are
 * now their own sentences, painted over, and wrap where they do.
 */
export default function CardSkeleton({
  prefix,
  title,
  paragraphs,
  button,
  fine,
  label,
}: {
  /** "s" for the subscribe pages, "u" for unsubscribe. */
  prefix: "s" | "u";
  title: string;
  paragraphs: readonly string[];
  /** The button's words, when the page has one. */
  button?: string;
  /** The small print the card ends on. */
  fine: string;
  /** What a screen reader is told is loading. */
  label: string;
}) {
  return (
    <div className={`${prefix}-card pbk`} role="status" aria-busy="true" aria-label={label}>
      {/* The real h1 and p, which the card styles by tag. Hidden, so they are
          no heading to anybody. */}
      <div aria-hidden>
        <h1 className="pbk-text pbk-words">{title}</h1>
        {paragraphs.map((words) => (
          <p className="pbk-text pbk-words" key={words}>
            {words}
          </p>
        ))}
        {button && <div className={`stg-button ${prefix}-go pbk-fill`}>{button}</div>}
        <p
          className={`${prefix}-fine pbk-text pbk-words`}
          style={{ marginTop: button ? 18 : undefined, marginBottom: 0 }}
        >
          {fine}
        </p>
      </div>
    </div>
  );
}
