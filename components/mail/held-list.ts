import type { InboxView, MailRow } from "./types";

/**
 * The list that is on screen, kept so the NEXT page can keep showing it
 * while its own list loads (14 Dec 2026).
 *
 * WHY
 *
 * Links do not prefetch (24 Nov 2026, for server CPU), so a first click from
 * /inbox into a conversation waits on the server for a brand-new list pane in
 * a brand-new segment. A Suspense boundary that mounts during a navigation
 * shows its fallback, so whatever that fallback is, it REPLACES the list
 * somebody just clicked in. With no boundary inside the segment it was the
 * whole three-pane (dashboard)/loading.tsx — the "wrong skeleton" Jordan saw
 * on 14 Dec 2026.
 *
 * HeldMessageList is that fallback now (tickets/[id]/page.tsx). It redraws
 * the list from here: the same rows with the new selection, or skeleton
 * cards under the real tabs when the rows belong to another tab or page.
 * Tab switches on /inbox itself are useTabNav's job (lib/use-tab-nav.ts).
 *
 * A tab tapped beside an open conversation goes the other way, from
 * /tickets/[id] to /inbox, which is a new segment too. Its loading.tsx drew
 * the plain skeleton over the title, the tabs and the search until 2 Jan 2027
 * (Jordan: "there is a skeleton for stuff that is the same").
 *
 * WHEN IT IS USED
 *
 * Only when a real MessageList is mounted right now, or unmounted in the last
 * second (the fallback renders while the old page is still up; the commit
 * then unmounts it), or while the stand-in drawn from it is still up
 * (keepHeldList). Coming from Settings ten minutes later, the remembered
 * rows would be ten minutes stale, so that gets the plain skeleton.
 *
 * Client-only state. MessageList writes it in an effect, and effects never
 * run on the server, so a server render always sees nothing held.
 */
export type HeldListProps = {
  rows: MailRow[];
  view: InboxView;
  counts: { toReply: number; done: number };
  page: number;
  pageCount: number;
  total: number;
  /**
   * The setup strip above the cards on a phone. Null is "there isn't one";
   * undefined is "this list can't say", which is the one beside a
   * conversation.
   */
  intro?: React.ReactNode;
};

let held: HeldListProps | null = null;
let mounted = 0;
let unmountedAt = 0;

/** How long after the list unmounts it may still be held. */
const HOLD_AFTER_UNMOUNT_MS = 1000;

/** Called from MessageList's effect; the return value is its cleanup. */
export function holdList(props: HeldListProps): () => void {
  held = props.intro === undefined ? { ...props, intro: heldList()?.intro } : props;
  return keepHeldList();
}

/**
 * Keep what is held while the stand-in for it is on screen, without touching
 * the rows. On a slow server a second conversation can be clicked more than a
 * second after the first, while the stand-in is still all there is; the hold
 * had run out by then and the list became a skeleton (23 Dec 2026).
 */
export function keepHeldList(): () => void {
  mounted += 1;
  return () => {
    mounted -= 1;
    unmountedAt = Date.now();
  };
}

/**
 * What is typed in the search box, so the list that replaces this one keeps
 * the same cards on screen. Without it, opening one search result brought
 * every other conversation back (CodeRabbit, PR 91).
 */
let search = "";

export function noteSearch(value: string) {
  search = value;
}

/** The search to start with: "" unless a list is held. */
export function heldSearch(now = Date.now()): string {
  return heldList(now) ? search : "";
}

/**
 * Which control in the list had the focus as it was replaced, so its copy in
 * the next one gets it back. Without it, somebody typing in the search box, or
 * moving through the list with Tab, was dropped at the top of the page when
 * the loaded list arrived.
 */
let focused: string | null = null;

export function noteFocus(list: HTMLElement | null) {
  const at = document.activeElement;
  focused = at && list?.contains(at) ? at.getAttribute("data-held-focus") : null;
}

export function restoreFocus(list: HTMLElement | null) {
  const name = focused;
  focused = null;
  if (!name || !heldList()) return;
  list?.querySelector<HTMLElement>(`[data-held-focus="${name}"]`)?.focus({ preventScroll: true });
}

/** The list to hold, or null when nothing current is on screen. */
export function heldList(now = Date.now()): HeldListProps | null {
  if (!held) return null;
  if (mounted > 0 || now - unmountedAt < HOLD_AFTER_UNMOUNT_MS) return held;
  return null;
}

/**
 * The last tab press, so the list that mounts after it can finish the slide
 * the pressed one started. The old list is replaced part-way through its
 * 220ms; the new one plays the same animation with a negative delay equal to
 * the time already spent, so the thumb carries on from where it was.
 */
let tabMove: { from: InboxView; to: InboxView; at: number } | null = null;

export const TAB_SLIDE_MS = 220;

export function noteTabMove(from: InboxView, to: InboxView, now = Date.now()) {
  tabMove = from === to ? null : { from, to, at: now };
}

/** The slide still in flight towards `view`, or null. */
export function tabMoveInto(
  view: InboxView,
  now = Date.now(),
): { from: InboxView; elapsed: number } | null {
  if (!tabMove || tabMove.to !== view) return null;
  const elapsed = now - tabMove.at;
  return elapsed < TAB_SLIDE_MS ? { from: tabMove.from, elapsed } : null;
}

/** Tests only. */
export function resetHeldList() {
  held = null;
  mounted = 0;
  unmountedAt = 0;
  search = "";
  focused = null;
  tabMove = null;
}
