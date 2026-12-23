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

    const waiting = [...document.querySelectorAll<HTMLElement>(REVEAL)].filter(
      (el) => el.getBoundingClientRect().top >= window.innerHeight,
    );

    const settle = (el: HTMLElement) => {
      delete el.dataset.reveal;
      el.style.removeProperty("transition-delay");
    };
    // The attribute goes once a block has arrived, so its own hover
    // transitions work again.
    const onEnd = (e: TransitionEvent) => {
      const el = e.target;
      if (el instanceof HTMLElement && el.dataset.reveal === "in" && e.propertyName === "opacity") settle(el);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        entries
          .filter((entry) => entry.isIntersecting)
          .forEach((entry, i) => {
            const el = entry.target as HTMLElement;
            el.style.transitionDelay = `${Math.min(i, MAX_STEPS) * STAGGER_MS}ms`;
            el.dataset.reveal = "in";
            observer.unobserve(el);
          });
      },
      // A little inside the bottom edge, so the movement is seen. Everything
      // above the window counts too: a jump to the end of the page must not
      // leave the blocks it passed hidden.
      { rootMargin: "100000px 0px -8% 0px" },
    );

    document.addEventListener("transitionend", onEnd);
    for (const el of waiting) {
      el.dataset.reveal = "waiting";
      observer.observe(el);
    }
    return () => {
      observer.disconnect();
      document.removeEventListener("transitionend", onEnd);
      waiting.forEach(settle);
    };
  }, []);

  return null;
}
