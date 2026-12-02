"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import LiveRegion from "@/components/LiveRegion";
import type { OnboardingProgress } from "@/lib/onboarding";
import { StepAddress } from "./OnboardingChecklist";
import "./onboarding.css";

/**
 * The setup checklist on a phone: every step still to do, as cards that
 * swipe sideways, at the top of the list.
 *
 * ── WHY PHONES NEEDED THEIR OWN ──
 * On a desktop the checklist fills the empty conversation pane beside the
 * list. Below 768px that pane is not drawn at all (`data-hide-mobile`), so
 * until 28 Nov 2026 somebody who signed up on a phone never saw a single
 * setup step.
 *
 * The full list above the conversations would push them a screen down for
 * as long as setup is unfinished, which on a busy inbox is the wrong trade.
 * So a phone gets one card's height: how far along they are and the steps
 * left, one card each. It goes once the required steps are done, like the
 * desktop list, and "Don't show this again" (OnboardingDismiss) hides both.
 *
 * ── A CAROUSEL, NOT JUST THE NEXT STEP (2 Dec 2026) ──
 * It showed only `next` until then. Jordan: "you might do it in a different
 * order". Somebody who wants the auto-reply on before testing the address
 * had no way to reach it from here but "See every step". The first card is
 * still `next`, so nothing changes for somebody who goes in order.
 *
 * The strip is native horizontal scroll with snap points, so the swipe is
 * the browser's own (no gesture code, nothing that can fight the list's
 * vertical scroll). The next card peeks in at the right edge so it reads as
 * something to swipe. The arrows are the same move for anybody not swiping
 * (2.5.7), and Tab reaches every card's "Do it", which scrolls it into view.
 *
 * Hidden above 768px by onboarding.css, where the pane does this job.
 */
export default function OnboardingNext({
  progress,
}: {
  progress: OnboardingProgress;
}) {
  const { next, done, total, steps } = progress;
  const trackRef = useRef<HTMLOListElement>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);
  // What an arrow brought into view, for a screen reader: the card moves
  // but focus stays on the arrow, so without this the press says nothing.
  const [shown, setShown] = useState("");

  if (!next) return null;
  const left = steps.filter((s) => !s.done);
  const several = left.length > 1;

  function onScroll() {
    const el = trackRef.current;
    if (!el) return;
    // A pixel of slack: snapping can land a fraction short of either end.
    setAtStart(el.scrollLeft <= 1);
    setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 1);
  }

  function move(direction: 1 | -1) {
    const el = trackRef.current;
    const card = el?.firstElementChild as HTMLElement | null;
    if (!el || !card) return;
    const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
    const stride = card.offsetWidth + gap;
    const to = Math.min(
      left.length - 1,
      Math.max(0, Math.round(el.scrollLeft / stride) + direction),
    );
    // No `behavior`: the track's own scroll-behavior decides, so the blanket
    // reduced-motion rule in globals.css can make it instant.
    el.scrollBy({ left: direction * stride });
    setShown(`${left[to]!.title}, ${to + 1} of ${left.length}`);
  }

  return (
    <section className="pbo-next" aria-labelledby="pbo-next-title">
      <div className="pbo-next-head">
        <h2 className="pbo-next-title" id="pbo-next-title">
          Get set up
          <span className="pbo-next-count">
            {" "}
            · {done} of {total} done
          </span>
        </h2>
        {several && (
          <div className="pbo-next-arrows">
            {/* aria-disabled, not disabled: the button keeps the focus that
                pressed it when the strip reaches its end. */}
            <button
              type="button"
              className="pbo-arrow"
              aria-label="Show the previous step"
              aria-controls="pbo-next-steps"
              aria-disabled={atStart}
              onClick={() => !atStart && move(-1)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              className="pbo-arrow"
              aria-label="Show the next step"
              aria-controls="pbo-next-steps"
              aria-disabled={atEnd}
              onClick={() => !atEnd && move(1)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          </div>
        )}
      </div>

      {/* role="list": WebKit drops the list from the accessibility tree
          when list-style is none, and this is a phone-only component. */}
      <ol
        ref={trackRef}
        id="pbo-next-steps"
        className="pbo-slides"
        role="list"
        aria-label="Steps left to do"
        onScroll={several ? onScroll : undefined}
      >
        {left.map((step) => (
          <li className="pbo-slide" key={step.id}>
            <div className="pbo-slide-body">
              <p className="pbo-next-step">
                {step.title}
                {step.optional && (
                  <span className="pbo-optional"> · optional</span>
                )}
              </p>
              <p className="pbo-detail">{step.detail}</p>
              {step.address && <StepAddress value={step.address} />}
            </div>
            <Link
              prefetch={false}
              className="pbo-go"
              href={step.href}
              aria-label={`Do it: ${step.title}`}
              /* Tab to a card's button brings the whole card in, lined up
                 at the start. Left to snapping, a browser may settle on the
                 card before it, with this button half off the screen. */
              onFocus={(e) =>
                e.currentTarget
                  .closest("li")
                  ?.scrollIntoView({ block: "nearest", inline: "start" })
              }
            >
              Do it
            </Link>
          </li>
        ))}
      </ol>

      <LiveRegion className="stg-sr-only">{shown}</LiveRegion>

      <Link prefetch={false} className="pbo-all" href="/getting-started">
        See every step
      </Link>
    </section>
  );
}
