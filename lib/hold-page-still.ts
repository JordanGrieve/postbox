import { modalSwipeScrollsContent } from "./sheet-drag";

/**
 * Hold the page still behind an open overlay: the shared modal
 * (components/Modal.tsx) and the phone menu (components/mail/MailNavShell.tsx).
 *
 * overflow: hidden on <html> (globals.css) is not enough on a phone: a swipe
 * on the dimmed page, or past the end of the overlay's own scroll, is handed
 * on to the page underneath (Jordan, 22 Nov 2026 of the modal: "i can scroll
 * behind it"; 2 Jan 2027 of the menu, which had been left out). So a swipe is
 * let through only when it will scroll something inside the overlay, and
 * cancelled otherwise. lib/sheet-drag.ts holds the rule.
 *
 * Heard at the document, because the dimmed page is not part of the overlay,
 * and not passive, because a passive listener cannot cancel. Zooming is let
 * alone (1.4.4): two fingers, and one finger once the page is zoomed in, which
 * is how the part of the overlay off the screen is reached. Returns the undo.
 */
export function holdPageStill(overlay: HTMLElement): () => void {
  let startY = 0;
  const onStart = (e: TouchEvent) => {
    startY = e.touches[0]?.clientY ?? 0;
  };
  const onMove = (e: TouchEvent) => {
    if (!e.cancelable || e.touches.length !== 1) return;
    // A little over 1, because a zoom put back by hand seldom lands on it exactly.
    if ((window.visualViewport?.scale ?? 1) > 1.01) return;
    const scroller = scrollerFor(e.target, overlay);
    const lets = modalSwipeScrollsContent({
      inside: scroller !== null,
      scrollTop: scroller?.scrollTop ?? 0,
      scrollHeight: scroller?.scrollHeight ?? 0,
      clientHeight: scroller?.clientHeight ?? 0,
      dy: (e.touches[0]?.clientY ?? startY) - startY,
    });
    if (!lets) e.preventDefault();
  };
  document.addEventListener("touchstart", onStart, { passive: true });
  document.addEventListener("touchmove", onMove, { passive: false });
  return () => {
    document.removeEventListener("touchstart", onStart);
    document.removeEventListener("touchmove", onMove);
  };
}

/**
 * The element a swipe would scroll: the nearest one from the touch up to and
 * including the overlay that has content to scroll and is allowed to (overflow
 * auto/scroll, or a textarea). Null when there is none, e.g. a touch on the
 * dimmed page.
 */
function scrollerFor(target: EventTarget | null, overlay: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element) || !overlay.contains(target)) return null;
  for (let el: Element | null = target; el; el = el === overlay ? null : el.parentElement) {
    if (!(el instanceof HTMLElement) || el.scrollHeight <= el.clientHeight) continue;
    const overflowY = getComputedStyle(el).overflowY;
    if (el instanceof HTMLTextAreaElement || overflowY === "auto" || overflowY === "scroll") return el;
  }
  return null;
}
