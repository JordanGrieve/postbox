import type { ReactNode } from "react";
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
 * WHEN IT IS USED
 *
 * Only when a real MessageList is mounted right now, or unmounted in the last
 * second (the fallback renders while the old page is still up; the commit
 * then unmounts it). Coming from Settings ten minutes later, the remembered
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
  intro?: ReactNode;
};

let held: HeldListProps | null = null;
let mounted = 0;
let unmountedAt = 0;

/** How long after the list unmounts it may still be held. */
const HOLD_AFTER_UNMOUNT_MS = 1000;

/** Called from MessageList's effect; the return value is its cleanup. */
export function holdList(props: HeldListProps): () => void {
  held = props;
  mounted += 1;
  return () => {
    mounted -= 1;
    unmountedAt = Date.now();
  };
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
  tabMove = null;
}
