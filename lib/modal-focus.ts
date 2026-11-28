/**
 * Focus and inertness for an overlay that is not a native <dialog>: the phone
 * nav drawer (components/mail/MailNavShell.tsx) and the contact sheet
 * (components/mail/ContactRail.tsx). A <dialog> opened with showModal() gets
 * all of this from the browser; components/Modal.tsx is that one. These two
 * cannot be dialogs because each is the SAME element as a column on a wider
 * screen, so they take the pieces by hand.
 *
 * The functions lived privately in MailNavShell until 28 Nov 2026, when the
 * contact sheet needed the same three things the drawer does: focus moved in,
 * the page behind made unreachable, and focus handed back on close.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The first control in `root` a keyboard can reach — skipping inert groups. */
export function firstFocusable(root: HTMLElement): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (!el.closest("[inert]")) return el;
  }
  return null;
}

/**
 * Make everything on the page except `keep` (and its ancestors) inert, the
 * way a modal does: at each level from `keep` up to <body>, every sibling.
 * Returns the undo. Only elements this call made inert are released, so an
 * element that was inert for its own reasons stays that way.
 *
 * `except` names siblings to leave alone: the overlay's scrim, which is the
 * way out and must stay clickable.
 */
export function inertOutside(keep: HTMLElement, except = ".pb-scrim"): () => void {
  const touched: Element[] = [];
  for (let el: HTMLElement = keep; el.parentElement && el !== document.body; el = el.parentElement) {
    for (const sib of el.parentElement.children) {
      if (sib === el || sib.hasAttribute("inert")) continue;
      if (sib.matches(except)) continue;
      sib.setAttribute("inert", "");
      touched.push(sib);
    }
  }
  return () => {
    for (const el of touched) el.removeAttribute("inert");
  };
}
