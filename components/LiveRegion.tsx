import { Children } from "react";

/**
 * A live region that is in the document BEFORE it has anything to say.
 *
 * ── WHY ──
 * Screen readers announce a CHANGE inside a live region they already know
 * about. A `<p role="status">` that mounts at the same moment as its text is
 * a new region, not a change, and NVDA, JAWS and VoiceOver all frequently
 * stay silent about it. The 28 Nov 2026 review found that shape on the
 * Composer's "Saved", the test-send and send results, the close request and
 * the sent bug report: success that a sighted person sees and nobody else
 * hears. SettingRow's "Saved." was the one that did it right, with a span
 * that is always there and only its text changes.
 *
 * This is that, once. The element is always rendered; with nothing to say it
 * is visually hidden (still in the accessibility tree, so it is a region the
 * screen reader is watching), and when text arrives it takes `className` and
 * shows.
 *
 * `kind="alert"` for errors (assertive), `"status"` for results (polite).
 * Pass the message as children, or nothing / null / "" / false for silence.
 */
export default function LiveRegion({
  kind = "status",
  as: Tag = "p",
  className,
  id,
  ref,
  focusable = false,
  children,
}: {
  kind?: "status" | "alert";
  /** "span" inside inline or flex rows; "div" around block content. */
  as?: "p" | "span" | "div";
  /** Applied only while there is something to say. */
  className?: string;
  id?: string;
  /** For a caller that moves focus to the message (an error with no field). */
  ref?: React.Ref<HTMLElement>;
  /** tabIndex -1, so `ref.current.focus()` works on a non-control. */
  focusable?: boolean;
  children?: React.ReactNode;
}) {
  // toArray drops null, undefined and booleans, so `{a && "…"}{b && "…"}`
  // with neither true is silence, not an empty styled box.
  const speaking = Children.toArray(children).some((c) => c !== "");
  return (
    <Tag
      // The union of three element refs is not assignable to any one of them
      // in React's types; every one of them is an HTMLElement.
      ref={ref as React.Ref<HTMLParagraphElement & HTMLSpanElement & HTMLDivElement>}
      role={kind}
      id={id}
      tabIndex={focusable ? -1 : undefined}
      className={speaking ? className : "stg-sr-only"}
    >
      {speaking ? children : null}
    </Tag>
  );
}
