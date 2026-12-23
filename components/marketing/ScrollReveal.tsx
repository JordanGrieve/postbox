"use client";

import { useEffect } from "react";

/** Groups whose items arrive one after another, instead of as one block. */
const GROUPS = ":is(.home-show, .home-grid, .pbento, .prc-grid, .prc-faq, .gd-faq, .gd-more)";

/** Every block that arrives: a group's items, and whatever else a section holds. */
export const REVEAL = `${GROUPS} > *, .home-section > :not(${GROUPS})`;

/** Between one block and the next, when several arrive together. */
const STAGGER_MS = 70;
/** A tall screen can bring in a dozen at once; the last must not be left waiting. */
const MAX_STEPS = 5;

/**
 * Blocks on the public pages rise into place as they are scrolled to
 * (23 Dec 2026). Jordan: "add animation on the index page and other pages so
 * when scrolling it comes into it, and adds a bit of depth". The depth, the
 * product shots drifting against the page, is CSS alone (app/home.css, "scroll
 * motion", with the styles for this).
 *
 * ── NOTHING IS EVER HIDDEN BY THE HTML ──
 * The page is served complete, and only blocks still below the window when
 * this runs are set aside. So a crawler, a reader without JavaScript and the
 * first screen are untouched, and nothing on screen blinks out.
 *
 * ── A TRIGGER, NOT A SCROLL-LINKED FADE ──
 * Once a block starts to arrive it finishes on its own. Tied to the scroll
 * position, text would sit half faded, under 7:1, wherever somebody stopped.
 */
export default function ScrollReveal() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const settle = (el: HTMLElement) => {
      delete el.dataset.reveal;
      el.style.removeProperty("transition-delay");
    };
    const blocks = [...document.querySelectorAll<HTMLElement>(REVEAL)];
    const seen = new WeakSet<HTMLElement>();

    const observer = new IntersectionObserver(
      (entries) => {
        let step = 0;
        for (const { target, isIntersecting, boundingClientRect } of entries) {
          const el = target as HTMLElement;
          /*
            The first report says where a block starts, and only one below the
            window is set aside. Read here and not when the page mounts: Back
            puts the old scroll position back in between, and the blocks it
            returned to blinked out and faded in again.
          */
          if (!seen.has(el)) {
            seen.add(el);
            if (boundingClientRect.top >= window.innerHeight) el.dataset.reveal = "waiting";
            else observer.unobserve(el);
            continue;
          }
          if (!isIntersecting) continue;
          observer.unobserve(el);
          if (el.dataset.reveal !== "waiting") continue;
          // Jumped past: simply there, and it does not hold up the ones in view.
          if (boundingClientRect.bottom <= 0) {
            settle(el);
            continue;
          }
          el.style.transitionDelay = `${Math.min(step, MAX_STEPS) * STAGGER_MS}ms`;
          el.dataset.reveal = "in";
          step += 1;
        }
      },
      // A little inside the bottom edge, so the movement is seen. Everything
      // above the window counts too: a jump to the end of the page must not
      // leave the blocks it passed hidden.
      { rootMargin: "100000px 0px -8% 0px" },
    );

    // The attribute goes once a block has arrived, so its own hover
    // transitions work again.
    const onEnd = (e: TransitionEvent) => {
      const el = e.target;
      if (el instanceof HTMLElement && el.dataset.reveal === "in" && e.propertyName === "opacity") settle(el);
    };
    // Tabbed into before it was scrolled to: home.css already shows it, so
    // there is no transition left to end.
    const onFocus = (e: FocusEvent) => {
      const el = (e.target as Element).closest<HTMLElement>('[data-reveal="waiting"]');
      if (el) settle(el);
    };

    document.addEventListener("transitionend", onEnd);
    document.addEventListener("focusin", onFocus);
    for (const el of blocks) observer.observe(el);
    return () => {
      observer.disconnect();
      document.removeEventListener("transitionend", onEnd);
      document.removeEventListener("focusin", onFocus);
      blocks.forEach(settle);
    };
  }, []);

  return null;
}
