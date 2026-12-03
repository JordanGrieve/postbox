"use client";

import {
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/**
 * Keep what somebody is typing on this device until the server has it.
 *
 * ── WHY ──
 * Jordan, 2 Dec 2026: "If their connection goes down or there's a server
 * error, or their Wi-Fi drops while they're editing something and they fail
 * to save — how do we keep their progress?" Before this, every editor in the
 * product held unsaved text in React state and nowhere else. A failed save
 * kept it on screen, but a reload, a closed tab, a crashed browser or a phone
 * that dropped the page from memory lost all of it — a long reply to a
 * customer, or a whole newsletter.
 *
 * ── WHAT IT DOES ──
 *  - While `unsaved` is true, every change is written to localStorage under
 *    workspace + user + entity, with the server version it was written
 *    against (`serverVersion`).
 *  - On the next mount it is offered back. When the server still holds the
 *    version the draft was written against, it is put straight back
 *    (`onRestore`) and the editor says so in its LiveRegion. When the server
 *    has moved on, it is NOT put back: `conflict` holds it until the person
 *    chooses (`keepLocal` or `keepServer`). Nothing is ever overwritten
 *    silently, in either direction.
 *  - It is removed when `unsaved` goes false — which the editors make happen
 *    only on a CONFIRMED save, or when the person empties the box themselves —
 *    if it is still the copy this editor wrote: another tab's newer one stays.
 *    And by `clear()` on a deliberate discard.
 *  - `online` follows the browser's online and offline events, and
 *    `onReconnect` runs when the connection comes back, so an editor that
 *    saves to the server can retry.
 *
 * ── PRIVACY ──
 * A draft is customer data (a reply quotes them; a campaign names products
 * and people), sitting in a browser that may be shared. So: it is keyed to
 * the signed-in user as well as the workspace, and a different user's drafts
 * are deleted the first time an editor mounts for somebody else; it expires
 * after LOCAL_DRAFT_TTL_DAYS; and `clearLocalDrafts()` empties the lot, and
 * stops the editors open at the time from writing again (see "Signing out").
 * components/AuditedSignOutButton.tsx, the only way to sign out, runs Clerk's
 * sign-out through it (3 Dec 2026; tests/sign-out-clears-drafts.test.tsx).
 * A session that ends WITHOUT that button (expiry, revocation, a closed
 * browser) still leaves them until they expire or somebody else opens an
 * editor on that browser.
 *
 * That prune assumes one signed-in user per browser. Clerk's multi-session
 * mode would have two users' tabs deleting each other's drafts; Postbox
 * does not use it (nothing calls setActive or shows a session switcher).
 *
 * ── DECIDED ONE RENDER AFTER MOUNT, ON PURPOSE ──
 * `useDeferredValue(…, null)` makes the first render see nothing, and
 * the stored draft arrive one render later. That is what lets "Restored your
 * reply" be HEARD: a LiveRegion announces text arriving in a region that was
 * already there, and one that mounts holding its text is often read by
 * nobody (components/LiveRegion.tsx). It also keeps the server render and
 * hydration identical, because the server never has a draft.
 *
 * ── TYPING BEFORE THE LOOKUP ──
 * That one render is a window in which the editor is on screen and the kept
 * draft has not been looked at. `checking` is true for it, when a draft is
 * kept for this record, and the editor takes no typing until it is false:
 * see where `checking` is computed below.
 *
 * ── useSyncExternalStore AND RENDER-TIME ADJUSTMENT, NOT EFFECTS ──
 * localStorage is an external store, read the way TrialBannerDismiss and
 * OnboardingDismiss read it. Putting a draft back is the adjust-during-render
 * pattern (Thread.tsx's serverStatus), not a setState in an effect: the
 * React Compiler lint refuses the second, and it would paint the empty box
 * for a frame first.
 */

export type DraftScope = {
  workspaceId: number;
  /** The Clerk user id. An operator inside a client's workspace is themself. */
  userId: string;
};

export const LOCAL_DRAFT_PREFIX = "pb:draft:";

/**
 * How long an untouched draft is kept. A week covers a weekend away and a
 * busy Monday; longer, and customer text sits on a shared machine for no
 * reason anyone would expect.
 */
export const LOCAL_DRAFT_TTL_DAYS = 7;
const TTL_MS = LOCAL_DRAFT_TTL_DAYS * 24 * 60 * 60 * 1000;

/**
 * What is written. `v` lets a later shape be told apart and dropped.
 * Exported so a test that puts a kept draft in storage writes this shape.
 */
export type Kept = {
  v: 1;
  user: string;
  base: string | null;
  savedAt: number;
  value: unknown;
};

export function localDraftKey(scope: DraftScope, entity: string): string {
  return `${LOCAL_DRAFT_PREFIX}${scope.workspaceId}:${scope.userId}:${entity}`;
}

// ── Storage, every touch of it in a try ─────────────────────────
// Private browsing, storage switched off, and a full quota all THROW, from
// getItem as well as setItem in some browsers. Keeping a draft is a safety
// net: when it cannot be kept, the editor works exactly as it did before.

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function removeKept(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing to do: storage that cannot be written to holds nothing of ours.
  }
}

/**
 * Whether storage takes a write, so an editor does not promise a copy it
 * lacks. Probed once, on first read, rather than assumed: a browser that
 * refuses every write used to be promised a copy until the first keystroke
 * failed. After that, each real write keeps it current.
 */
let writable: boolean | null = null;
const writableListeners = new Set<() => void>();
const PROBE_KEY = `${LOCAL_DRAFT_PREFIX}probe`;

function probeWritable(): boolean {
  try {
    window.localStorage.setItem(PROBE_KEY, "1");
    window.localStorage.removeItem(PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

function setWritable(next: boolean): void {
  if (next === writable) return;
  writable = next;
  for (const l of writableListeners) l();
}

/** The text written, or null when storage refused it. */
function writeKept(key: string, kept: Kept): string | null {
  try {
    const raw = JSON.stringify(kept);
    window.localStorage.setItem(key, raw);
    setWritable(true);
    return raw;
  } catch {
    setWritable(false);
    return null;
  }
}

/**
 * The stored draft, if it is one of ours, this user's, and in date. Anything
 * else — another shape, another user, a hand edit, an expired one — is no
 * draft at all.
 */
function parseKept<T>(
  raw: string | null,
  parse: (value: unknown) => T | null,
  userId: string,
): { value: T; base: string | null; savedAt: number } | null {
  if (raw === null) return null;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isKept(kept) || kept.user !== userId || isExpired(kept.savedAt)) return null;
  const value = parse(kept.value);
  return value === null ? null : { value, base: kept.base, savedAt: kept.savedAt };
}

function isKept(x: unknown): x is Kept {
  if (typeof x !== "object" || x === null) return false;
  const k = x as Record<string, unknown>;
  return (
    k.v === 1 &&
    typeof k.user === "string" &&
    (typeof k.base === "string" || k.base === null) &&
    typeof k.savedAt === "number" &&
    Number.isFinite(k.savedAt) &&
    "value" in k
  );
}

function isExpired(savedAt: number): boolean {
  return Date.now() - savedAt > TTL_MS;
}

function draftKeys(): string[] {
  const keys: string[] = [];
  try {
    const store = window.localStorage;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(LOCAL_DRAFT_PREFIX)) keys.push(key);
    }
  } catch {
    // No storage, so nothing to list.
  }
  return keys;
}

/**
 * Delete every draft that is another user's or out of date. Runs when an
 * editor mounts, so a draft never outlives its TTL by more than the time to
 * the next visit, and somebody signing in after a colleague on the same
 * browser does not inherit the colleague's half-written replies.
 *
 * A record in a shape this code does not know is judged only on what it can
 * read — its user and its age — and otherwise left alone: during a deploy,
 * an old tab must not delete what the new code wrote.
 */
function pruneKept(userId: string): void {
  for (const key of draftKeys()) {
    if (key === PROBE_KEY) continue;
    const raw = readRaw(key);
    let kept: unknown = null;
    try {
      kept = raw === null ? null : JSON.parse(raw);
    } catch {
      kept = null;
    }
    if (typeof kept !== "object" || kept === null) {
      removeKept(key);
      continue;
    }
    const k = kept as Record<string, unknown>;
    const otherUser = typeof k.user === "string" && k.user !== userId;
    const expired = typeof k.savedAt === "number" && isExpired(k.savedAt);
    if (otherUser || expired) removeKept(key);
  }
}

/** Whether a stored draft still holds this value, compared as stored. */
function holds(key: string, value: unknown): boolean {
  const raw = readRaw(key);
  if (raw === null) return false;
  try {
    const kept: unknown = JSON.parse(raw);
    return isKept(kept) && JSON.stringify(kept.value) === JSON.stringify(value);
  } catch {
    return false;
  }
}

// ── Signing out ──────────────────────────────────────────────────
// Clearing was not enough on its own (3 Dec 2026 review). An editor still on
// screen writes again on its next change, and one did: a reply that finished
// sending after the clear left what was typed while it went (Thread.tsx keeps
// that) back in storage, for the next person at the machine. So a clear also
// SEALS: no editor that was open when it ran writes again, and none opened
// while the sign-out is under way writes at all. Other tabs hear of it
// through a storage event and seal theirs.
//
// Clerk signs out without reloading the page, so this module outlives the
// session. Hence editors, not users: one opened AFTER the sign-out is over
// belongs to a new sign-in, the same person's or anybody's, and keeps drafts
// as usual. A sealed editor says so (`keeping` is false), so it promises no
// copy it will not make, and the composer leaves its words on screen.

/** Bumped by every clear. An editor born under an older one is sealed. */
let clearEpoch = 0;
/** True while a sign-out started by clearLocalDrafts is under way. */
let signingOut = false;
/** Born during a sign-out: sealed whatever the epoch. */
const SEALED = -1;
/** Not under LOCAL_DRAFT_PREFIX: it is a signal, never a draft. */
const CLEARED_SIGNAL = "pb:drafts-cleared";
const sealListeners = new Set<() => void>();

function sealChanged(): void {
  for (const l of sealListeners) l();
}

function sealOpenEditors(): void {
  clearEpoch++;
  sealChanged();
}

function setSigningOut(next: boolean): void {
  signingOut = next;
  sealChanged();
}

function subscribeSeal(onChange: () => void): () => void {
  sealListeners.add(onChange);
  return () => sealListeners.delete(onChange);
}

const readClearEpoch = () => clearEpoch;
const readSigningOut = () => signingOut;

/**
 * Forget every draft on this device, and keep none from the editors open
 * now. For sign-out: given the sign-out itself, no editor that opens while
 * it runs keeps anything either. Every storage error is swallowed, so it
 * cannot stop anyone signing out.
 */
export async function clearLocalDrafts(whileSigningOut?: () => Promise<unknown>): Promise<void> {
  sealOpenEditors();
  for (const key of draftKeys()) removeKept(key);
  try {
    window.localStorage.setItem(CLEARED_SIGNAL, String(Date.now()));
    window.localStorage.removeItem(CLEARED_SIGNAL);
  } catch {
    // Other tabs go unsealed; this one is not.
  }
  if (!whileSigningOut) return;
  setSigningOut(true);
  try {
    await whileSigningOut();
  } finally {
    setSigningOut(false);
  }
}

/**
 * "10:42", or "Tuesday at 10:42" for an older one: when the kept copy was
 * last written, in the words an editor puts in front of the person.
 */
export function formatKeptTime(savedAt: number, now: number = Date.now()): string {
  const when = new Date(savedAt);
  const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (new Date(now).toDateString() === when.toDateString()) return time;
  const day = when.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  return `${day} at ${time}`;
}

/** The start of a kept text, for the conflict question: enough to recognise. */
export function draftExcerpt(text: string, max = 160): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

// ── The stores React reads ───────────────────────────────────────

type Snapshot = { key: string; raw: string | null };

/**
 * One cached object per key, replaced only when the stored text changes, so
 * useSyncExternalStore sees the same snapshot until something real happens.
 * It carries its key because the deferred value can lag a render behind a
 * key change (the composer opening another campaign), and a stale "nothing
 * stored" read against the NEW key would let the writer delete its draft.
 */
const snapshots = new Map<string, Snapshot>();

function snapshotFor(key: string): Snapshot {
  const raw = readRaw(key);
  const prev = snapshots.get(key);
  if (prev && prev.raw === raw) return prev;
  const next = { key, raw };
  snapshots.set(key, next);
  return next;
}

function subscribeStorage(onChange: () => void): () => void {
  // Another tab writing or clearing a draft. Our own writes do not fire this
  // here, and do not need to: once a key is settled, the store is not read.
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function subscribeWritable(onChange: () => void): () => void {
  writableListeners.add(onChange);
  return () => writableListeners.delete(onChange);
}

const readOnline = () => navigator.onLine;
// Nothing is sealed on the server, nor while hydrating the first page.
const noClearYet = () => 0;
const notSigningOut = () => false;
const readWritable = () => {
  if (writable === null) writable = probeWritable();
  return writable;
};
// The server cannot know; assuming online keeps the first paint quiet.
const assumeTrue = () => true;
const unknownYet = () => undefined;

// ── The hook ─────────────────────────────────────────────────────

export type LocalDraftOptions<T> = {
  /** Null keeps nothing: no signed-in user, or a render with no one to key to. */
  scope: DraftScope | null;
  /**
   * What is being edited, unique within the workspace: "reply:42",
   * "campaign:7", "campaign:new". Null while it is not known yet (a
   * campaign still loading), so nothing is read or written for a guess.
   */
  entity: string | null;
  /**
   * The version the server holds NOW (the newest message's id, a campaign's
   * status and updated_at), or null when there is no server copy. A draft
   * written against a different one is a conflict.
   */
  serverVersion: string | null;
  /** What the editor holds. Keep its identity stable between edits. */
  value: T;
  /** True while `value` holds work the server has not confirmed. */
  unsaved: boolean;
  /**
   * Reads a stored value back, or null when it is not a T: storage outlives
   * deploys, so an older shape must be refused, never trusted. Module-level,
   * so its identity does not change.
   */
  parse: (stored: unknown) => T | null;
  /**
   * Puts a kept value back into the editor, and is where the editor says so.
   * Called DURING RENDER for an automatic restore (the adjust-during-render
   * pattern), so it may only set this component's own state.
   */
  onRestore: (value: T, savedAt: number) => void;
  /** The browser has come back online. */
  onReconnect?: () => void;
  /**
   * Re-stamp the kept copy when `serverVersion` changes with no edit. Only
   * for an editor whose version can move on without new words in it (the
   * composer: a schedule change). Never for one where a new version IS new
   * words (a reply: the customer wrote again).
   */
  rebaseOnNewVersion?: boolean;
};

export type LocalDraft<T> = {
  /** navigator.onLine, kept current by the online and offline events. */
  online: boolean;
  /** Whether unsaved work is being kept on this device right now. */
  keeping: boolean;
  /**
   * True while a draft kept for this record is still to be looked at (see
   * "TYPING BEFORE THE LOOKUP"). The editor takes no typing meanwhile.
   */
  checking: boolean;
  /** A kept draft written against a version the server no longer holds. */
  conflict: { value: T; savedAt: number } | null;
  /** Put the conflicting draft into the editor. */
  keepLocal: () => void;
  /** Throw the conflicting draft away and keep what the server has. */
  keepServer: () => void;
  /**
   * Forget the kept draft: a deliberate discard, or a confirmed save. Given
   * `expected`, only if the stored copy is still that value — after a save,
   * another tab on the same record (or the same new campaign) may have
   * written something newer, and it is not this tab's to delete. Given
   * `entity`, that record's copy instead of the one being edited: a save
   * confirmed after the editor had moved on to another record.
   */
  clear: (expected?: T, entity?: string) => void;
  /**
   * Look at the kept copy again, as on arrival: for a record that has been
   * locked under the editor (a campaign sent while it was being changed).
   * The editor shows the server's copy; the kept one, still written against
   * the version it was made to, comes back as `conflict`, and is neither
   * rewritten nor removed until that is answered.
   */
  askAgain: () => void;
};

export function useLocalDraft<T>(o: LocalDraftOptions<T>): LocalDraft<T> {
  const userId = o.scope?.userId ?? null;
  const storageKey =
    o.scope !== null && o.entity !== null ? localDraftKey(o.scope, o.entity) : null;

  /** The key whose stored draft has been dealt with: none, restored, or chosen. */
  const [settled, setSettled] = useState<string | null>(null);
  const watching = storageKey !== null && settled !== storageKey;

  const live = useSyncExternalStore<Snapshot | null | undefined>(
    subscribeStorage,
    () => (watching ? snapshotFor(storageKey) : null),
    unknownYet,
  );
  // See "DECIDED ONE RENDER AFTER MOUNT" above. Null, not undefined: React
  // reads an undefined initial value as no initial value at all, and then
  // the first render decides — the restore mounts with the region.
  const stored = useDeferredValue(live, null);

  const online = useSyncExternalStore(subscribeOnline, readOnline, assumeTrue);
  const canWrite = useSyncExternalStore(subscribeWritable, readWritable, assumeTrue);
  /** The clear this editor opened under; see "Signing out". */
  const [born] = useState(() => (signingOut ? SEALED : clearEpoch));
  const epoch = useSyncExternalStore(subscribeSeal, readClearEpoch, noClearYet);
  const leaving = useSyncExternalStore(subscribeSeal, readSigningOut, notSigningOut);
  const sealed = leaving || born !== epoch;

  let conflict: LocalDraft<T>["conflict"] = null;
  if (watching && userId !== null && stored && stored.key === storageKey) {
    const found = parseKept(stored.raw, o.parse, userId);
    if (found === null) {
      setSettled(storageKey);
    } else if (found.base === o.serverVersion) {
      setSettled(storageKey);
      o.onRestore(found.value, found.savedAt);
    } else {
      conflict = { value: found.value, savedAt: found.savedAt };
    }
  }
  // Typing before that decision was lost to it: a restore one render later
  // put the kept draft over whatever had been typed, without asking
  // (CodeRabbit on #56, 3 Dec 2026). So the editor takes no typing until it
  // is made, but only while there IS something to decide, read from the live
  // store, which is current now: a record with nothing kept is editable at
  // once, and so is the new key a first save moves an editor to while
  // somebody is still typing. Not on the server or while hydrating, where the
  // store cannot be read: counting that as something kept made every reply
  // box read-only until hydration (the branch's review). A conflict asks
  // instead, and the editor is read-only for that.
  const checking = watching && conflict === null && live != null && live.raw !== null;

  // Mirror the editor into storage — only once this key is settled, so a
  // draft waiting to be restored or chosen is never overwritten by the empty
  // box it is about to go into, nor deleted by it.
  //
  // The base is the server's version AT THE LAST EDIT, read through an effect
  // event so that a new version arriving on its own does not re-stamp it. It
  // did until the 2 Dec review: a live refresh bringing the customer's "please
  // cancel my order" moved the base of an untouched reply forward, and the
  // next visit put the old reply back without asking.
  //
  // Removal takes only the copy THIS editor wrote (3 Dec 2026 review). Another
  // tab on the same record may have written newer words since; `clear(expected)`
  // already left them, and then `unsaved` going false deleted them anyway. A
  // failed write leaves `wrote` where it was: the copy in storage is still the
  // last one this editor managed to write, and still its to remove.
  const isSettled = storageKey !== null && settled === storageKey;
  const wrote = useRef<{ key: string; raw: string } | null>(null);
  // Another tab cleared for a sign-out. A copy this editor wrote after that
  // tab's clear and before this signal arrived would outlive it, so it goes.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== CLEARED_SIGNAL || e.newValue === null) return;
      sealOpenEditors();
      if (wrote.current) removeKept(wrote.current.key);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const mirror = useEffectEvent((key: string, user: string) => {
    if (o.unsaved) {
      if (signingOut || born !== clearEpoch) return;
      const raw = writeKept(key, {
        v: 1,
        user,
        base: o.serverVersion,
        savedAt: Date.now(),
        value: o.value,
      });
      if (raw !== null) wrote.current = { key, raw };
    } else if (wrote.current?.key === key) {
      if (readRaw(key) === wrote.current.raw) removeKept(key);
      wrote.current = null;
    }
  });
  // …unless the editor says a new version can only carry words it already
  // holds (the composer adopts one only then; see ServerCopy).
  const rebaseOn = o.rebaseOnNewVersion ? o.serverVersion : null;
  useEffect(() => {
    if (!isSettled || storageKey === null || userId === null) return;
    mirror(storageKey, userId);
  }, [isSettled, storageKey, userId, o.unsaved, o.value, rebaseOn]);

  useEffect(() => {
    if (userId !== null) pruneKept(userId);
  }, [userId]);

  const reconnect = useEffectEvent(() => o.onReconnect?.());
  useEffect(() => {
    const onOnline = () => reconnect();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  return {
    online,
    keeping: storageKey !== null && canWrite && !sealed,
    checking,
    conflict,
    keepLocal: () => {
      if (conflict === null || storageKey === null) return;
      setSettled(storageKey);
      o.onRestore(conflict.value, conflict.savedAt);
    },
    keepServer: () => {
      if (storageKey === null) return;
      removeKept(storageKey);
      setSettled(storageKey);
    },
    clear: (expected, entity) => {
      const key =
        entity === undefined ? storageKey : o.scope === null ? null : localDraftKey(o.scope, entity);
      if (key === null) return;
      if (expected === undefined || holds(key, expected)) removeKept(key);
    },
    askAgain: () => setSettled(null),
  };
}
