"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useInboxLive } from "@/lib/use-inbox-live";
import {
  draftExcerpt,
  formatKeptTime,
  useLocalDraft,
  type DraftScope,
} from "@/lib/use-local-draft";
import { Button } from "@/components/Button";
import LiveRegion from "@/components/LiveRegion";
import DraftConflict from "@/components/DraftConflict";
import { useTipDismiss } from "@/lib/use-tip-dismiss";
import type { TicketDTO, MessageDTO } from "@/lib/serialize";
import { formatDateTime } from "@/lib/serialize";
import type { TicketStatus } from "@/db/schema";
import { Icon, OverflowIcon } from "./icons";
import ContactRail from "./ContactRail";
import type { ContactNoteDTO, NoteResult } from "./types";
import MessageFiles from "./MessageFiles";
import { AttachButton, ChosenFiles, fileKey } from "./ReplyFiles";
import { replyFilesProblem } from "@/lib/attachments";
import { isBigPhoto, shrinkPhoto } from "@/lib/shrink-photo";
import { describeDeliveryStatus } from "@/lib/delivery-events";
import type { ContactCard } from "./types";

/**
 * The conversation pane, plus the "About" panel it can open.
 *
 * ── ONE DECISION PER CONVERSATION ──
 * Jordan, 18 Nov 2026, from a mockup: the dashboard was "too complicated".
 * The header carried seven icon buttons (star, unread, Find in Gmail,
 * snooze, archive, trash, details) over a row of chips (message count, a
 * three-way status menu, the source, labels). It is now the one question a
 * conversation asks — is it done? — as "Mark as done" (or "Reopen"), and
 * "…" for the panel about the person. Done is status `closed`; reopening is
 * `open`. Their data and API routes are untouched; only the interface went.
 *
 * Everything that writes — replies and status changes — goes through the
 * existing authed API routes unchanged, so tenancy is still enforced
 * server-side.
 */
export default function Thread({
  ticket,
  messages,
  hasOlderMessages = false,
  fromAddress,
  contact,
  notes,
  addNote,
  deleteNote,
  backHref,
  canAttach,
  draftScope = null,
}: {
  ticket: TicketDTO;
  messages: MessageDTO[];
  hasOlderMessages?: boolean;
  fromAddress: string;
  contact: ContactCard;
  /** Internal notes about this contact, newest first. */
  notes: ContactNoteDTO[];
  /**
   * The note server actions, passed down rather than imported. This is a
   * client file: importing a "use server" module here would bundle a reference
   * to every export in it, and the rule in this codebase is that those modules
   * are reached from Server Components only.
   */
  addNote: (formData: FormData) => Promise<NoteResult>;
  deleteNote: (formData: FormData) => Promise<NoteResult>;
  backHref: string;
  /** False when there is nowhere to keep files (lib/file-store.ts). */
  canAttach: boolean;
  /**
   * Who to keep an unsent reply on this device for (lib/use-local-draft.ts).
   * Optional so a test or a harness can leave it out and keep nothing; the
   * page always passes it, and tests/local-draft-callers.test.ts fails if a
   * page renders this without it.
   */
  draftScope?: DraftScope | null;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<TicketStatus>(ticket.status);
  /*
    Adopt the server's status when a refresh brings a new one: a colleague
    closing or reopening this conversation, or the 30s refresh after our own
    reply. Without this the button kept offering "Mark as done" on a
    conversation already done, and the first click sent `closed` again.
    (CodeRabbit, PR 29.) The adjust-during-render pattern, not an effect.
  */
  const [serverStatus, setServerStatus] = useState<TicketStatus>(ticket.status);
  if (serverStatus !== ticket.status) {
    setServerStatus(ticket.status);
    setStatus(ticket.status);
  }
  /**
   * Three states, not two. The panel should start open as a column on a wide
   * screen and closed as an overlay on a narrow one — a single boolean cannot
   * express that without measuring the viewport, which the server cannot do and
   * which would cost a layout shift after hydration. "auto" lets a media query
   * in mail.css make that first decision; a click resolves it either way.
   */
  const [rail, setRail] = useState<"auto" | "open" | "closed">("auto");
  const [wide, setWide] = useState(false);
  const railOpen = rail === "auto" ? wide : rail === "open";
  const [replyText, setReplyText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  /** How many were on a reply put back from this device, which keeps only the
   *  words. Until others are attached, so it is said again on the next return. */
  const [filesGone, setFilesGone] = useState(0);
  /** Photos are being made smaller (lib/shrink-photo.ts). */
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What the polite region says: "Reply sent.", or who just wrote in. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The last send failed because the browser was offline. */
  const [failedOffline, setFailedOffline] = useState(false);
  /**
   * "We couldn't tell whether your reply was sent": a send with no answer
   * may still have reached the customer. Its own state, said in the error
   * region beside any other error, so nothing but a send that goes clears it
   * (a reconnect, a notice, a failed Mark as done and a send the route
   * refused all did; CodeRabbit and the branch's review on #56). Another
   * send with no answer says it again.
   */
  const [unsure, setUnsure] = useState<string | null>(null);
  /**
   * What the error region says: a failure, then that warning. When either
   * says to keep the page open, that is said once, at the end. A part with
   * another sentence after it ends as one: the route's "Unauthorized" has no
   * full stop.
   */
  const keepOpen = error?.endsWith(KEEP_OPEN) || unsure?.endsWith(KEEP_OPEN) ? KEEP_OPEN : "";
  const alertParts = [error, unsure]
    .filter((part) => part !== null)
    .map((part) => (part.endsWith(KEEP_OPEN) ? part.slice(0, -KEEP_OPEN.length) : part))
    .map((part, i, parts) =>
      (i < parts.length - 1 || keepOpen !== "") && !/[.!?]$/.test(part) ? `${part}.` : part,
    );
  const alertText = alertParts.length > 0 ? `${alertParts.join(" ")}${keepOpen}` : null;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLElement>(null);
  /** Whether the reader was at the newest message before the last change. */
  const atEndRef = useRef(true);
  /** Set by our own send, so the refresh that brings the reply back scrolls. */
  const justSentRef = useRef(false);
  const seenCountRef = useRef(messages.length);

  /*
    ── AN UNSENT REPLY SURVIVES A RELOAD (2 Dec 2026) ──
    The reply is kept on this device while it is being written, against the
    newest message the writer could see. Coming back to it puts it back in
    the box and says so. If the conversation has moved on since — the
    customer wrote again, or a colleague answered — it is not put back
    unasked: DraftConflict asks, and the box is read-only until it is
    answered, so nothing typed in the meantime is replaced either.

    Nothing is ever sent on its own when the connection returns. A reply is
    an email to a customer, not a save; the person sends it.
  */
  const newest = messages.length > 0 ? messages[messages.length - 1] : null;
  const filesOn = files.length || filesGone;
  const toKeep = useMemo<KeptReply>(
    () => (filesOn > 0 ? { text: replyText, files: filesOn } : replyText),
    [replyText, filesOn],
  );
  const local = useLocalDraft({
    scope: draftScope,
    entity: `reply:${ticket.id}`,
    serverVersion: newest ? String(newest.id) : null,
    value: toKeep,
    unsaved: replyText.trim().length > 0,
    parse: parseReplyDraft,
    onRestore: (kept, savedAt) => {
      const gone = typeof kept === "string" ? 0 : kept.files;
      setReplyText(keptText(kept));
      setFilesGone(gone);
      setNotice(
        `Your unsent reply from ${formatKeptTime(savedAt)} is back in the box.${
          gone > 0 ? ` ${countFiles(gone)} on it ${gone === 1 ? "wasn’t" : "weren’t"} kept, so attach ${gone === 1 ? "it" : "them"} again.` : ""
        }`,
      );
    },
    onReconnect: () => {
      // A send that failed offline may still have gone. Being back online
      // does not settle that, so it is still said (`unsure`), in its online
      // words, until the person sends again (CodeRabbit on #56: it was a
      // notice, and the next reconnect said "ready to send"). Any other
      // refusal (a paused workspace) still applies, and stays too.
      if (failedOffline) {
        setFailedOffline(false);
        setUnsure(
          `You’re back online. We couldn’t tell whether your reply was sent. Check the conversation for it before sending again.${
            keepingRef.current ? "" : KEEP_OPEN
          }`,
        );
        return;
      }
      setNotice(
        replyText.trim() ? "You’re back online. Your reply is ready to send." : "You’re back online.",
      );
    },
  });
  const deciding = local.conflict !== null;
  /** The box as of the last commit, for sendReply's answer (see there). */
  const replyRef = useRef(replyText);
  /**
   * Whether it is kept as of the last commit, for the same answer: another
   * tab signing out while a reply goes clears the copy and stops this box
   * keeping one, and the answer must not promise it (CodeRabbit on #56).
   * Files never are, so a reply with any is not.
   */
  const keeping = local.keeping && files.length === 0;
  const keepingRef = useRef(keeping);
  useEffect(() => {
    replyRef.current = replyText;
    keepingRef.current = keeping;
  });
  /**
   * The reply as it went, while its send waits for an answer, and whether
   * every edit since only added to its end. Only then is the part that went
   * taken out of the box once it is sent: "Yes" sent, then "Yesterday works"
   * pasted over it, left "terday works" (CodeRabbit on #56).
   */
  const inFlightRef = useRef<{ sent: string; appendOnly: boolean } | null>(null);
  /** Where the next edit starts, as the browser said before making it. */
  const editStartRef = useRef<number | null>(null);
  useEffect(() => {
    const box = inputRef.current;
    if (!box) return;
    // Before every edit (typing, paste, cut, drop, a phone keyboard's own
    // input), with the selection it will replace still in place.
    const note = () => {
      editStartRef.current = box.selectionStart;
    };
    box.addEventListener("beforeinput", note);
    return () => box.removeEventListener("beforeinput", note);
  }, []);
  /** The choice's buttons remove themselves; focus goes to the box (2.4.3). */
  function focusBox() {
    requestAnimationFrame(() => inputRef.current?.focus());
  }
  /** Said while the browser is offline, in the region results are said in. */
  const offlineNote = local.online
    ? null
    : keeping
      ? "You’re offline. What you write here is kept on this device until it’s sent."
      : `You’re offline. Replies can be sent once you’re back online.${files.length > 0 ? KEEP_OPEN : ""}`;

  // Mirrors the mail.css breakpoint. Only used to keep aria-expanded truthful
  // while the panel is still in its "auto" state — layout is CSS's job.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1181px)");
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  /*
    Escape and the panel: ContactRail handles it, and only while the panel
    is an overlay (1180px and below). This component also closed it on
    Escape at EVERY width until 28 Nov 2026, so on a desktop, where the
    panel is a column covering nothing, Escape pressed for anything else
    took the column away.
  */

  // Escape hides the header's tooltips (WCAG 1.4.13).
  useTipDismiss();

  // Customer replies should appear without a manual reload.
  useInboxLive();

  /*
    ── LAND ON THE NEWEST MESSAGE, BUT NEVER MOVE A READER ──
    On opening, the transcript starts at its end like every messaging
    client. After that, a live refresh (lib/use-inbox-live.ts) can bring a
    new message at any moment, and until 28 Nov 2026 every one scrolled the
    pane to the end — taking the page out from under somebody reading
    further up, or a screen reader part way through an older message
    (2.2.4, interruptions). Now it follows only when the reader was already
    at the end, or has just sent: the reply they wrote is what they expect
    to see. Arrivals from the customer are announced politely either way.

    The room it has changes too: choosing files grows the reply box, and the
    trial banner can arrive after the first scroll. Both hid the newest
    message under the fold, so a reader at the end is kept there
    (2 Jan 2027).
  */
  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    let room = el.clientHeight;
    const look = () => {
      atEndRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    const onScroll = () => {
      // The room changed before this was heard, so the distance to the end is
      // not the reader's doing. The observer below puts it right.
      if (el.clientHeight === room) look();
    };
    const resized = new ResizeObserver(() => {
      room = el.clientHeight;
      if (atEndRef.current) el.scrollTop = el.scrollHeight;
      else look();
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      resized.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, []);

  useEffect(() => {
    const before = seenCountRef.current;
    seenCountRef.current = messages.length;
    if (messages.length <= before) return;
    const follow = justSentRef.current || atEndRef.current;
    justSentRef.current = false;
    if (follow) endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  // The announcement, adjusted during render (the pattern serverStatus uses
  // above) rather than set from the effect.
  const [shownCount, setShownCount] = useState(messages.length);
  if (shownCount !== messages.length) {
    setShownCount(messages.length);
    const arrived = messages.slice(shownCount).filter((m) => m.direction === "inbound").length;
    if (messages.length > shownCount && arrived > 0) {
      const who = firstName(ticket.customerName);
      setNotice(arrived === 1 ? `New message from ${who}.` : `${arrived} new messages from ${who}.`);
    }
  }

  const done = status === "closed";
  /*
    Sending and marking done never overlap (CodeRabbit, PR 30). A reply
    sets the status to closed; a status request that failed meanwhile would
    then roll back to the status it captured BEFORE the reply, and the
    header would offer "Mark as done" on a closed conversation. Each waits
    for the other.
  */
  const canSend = replyText.trim().length > 0 && !sending && !busy && !deciding && !adding;

  /** One at a time, so what fits goes on and only what does not is refused. */
  async function addFiles(chosen: File[]) {
    setError(null);
    // Said, because Send waits for it, and because the photo is being changed.
    setNotice(chosen.some(isBigPhoto) ? "Making photos smaller to send…" : null);
    setAdding(true);
    const next = [...files];
    const problems: string[] = [];
    for (const file of chosen) {
      const ready = await shrinkPhoto(file);
      if (next.some((f) => fileKey(f) === fileKey(ready))) continue;
      const problem = replyFilesProblem([...next, ready]);
      if (problem) problems.push(problem);
      else next.push(ready);
    }
    setAdding(false);
    setFiles(next);
    if (next.length > 0) setFilesGone(0);
    if (problems.length > 0) {
      const others = problems.length > 1 ? ` ${countFiles(problems.length)} weren’t attached.` : "";
      const went = next.length > files.length ? ` ${countFiles(next.length)} attached.` : "";
      setNotice(null);
      setError(`${problems[0]}${others}${went}`);
    } else {
      const first = replyRef.current.trim() ? "" : " Write a message before sending.";
      setNotice(`${countFiles(next.length)} attached.${first}`);
    }
  }

  function removeFile(file: File) {
    const next = files.filter((f) => f !== file);
    setFiles(next);
    setError(null);
    setNotice(`${file.name} removed.${next.length > 0 ? ` ${countFiles(next.length)} attached.` : ""}`);
  }

  /** Mark as done (closed), or reopen (open). */
  async function toggleDone() {
    if (busy || sending) return;
    const next: TicketStatus = done ? "open" : "closed";
    const prev = status;
    setBusy(true);
    setStatus(next);
    /*
      A dropped connection REJECTS rather than returning a response. Before
      the try, that threw past setBusy(false): the button stayed disabled for
      good, the optimistic label stayed up and nothing was said. (CodeRabbit,
      PR 29.) A rejection and an HTTP error now end the same way.
    */
    let ok = false;
    try {
      const res = await fetch(`/api/tickets/${ticket.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      ok = res.ok;
    } catch {
      ok = false;
    } finally {
      setBusy(false);
    }
    if (!ok) {
      setStatus(prev);
      setError(done ? "Couldn't reopen this." : "Couldn't mark this as done.");
      return;
    }
    // The list's tabs and counts move with it.
    router.refresh();
  }

  async function sendReply() {
    /** The box as sent, to tell afterwards what was typed while it went. */
    const typed = replyText;
    const message = replyText.trim();
    // Also covers Ctrl/⌘+Enter, which does not go through the button.
    if (!message || sending || busy || deciding || adding) return;
    setSending(true);
    setError(null);
    setNotice(null);
    setFailedOffline(false);
    const flight = { sent: typed, appendOnly: true };
    inFlightRef.current = flight;
    /*
      A dropped connection REJECTS. Until 28 Nov 2026 there was no try here,
      so it threw past setSending(false) and the button said "Sending…" for
      good, with the reply still in the box and nothing said. The same fix
      toggleDone had (CodeRabbit, PR 29). The text is kept on any failure.
    */
    let data: { emailSent?: boolean } | null = null;
    let refusal: string | null = null;
    try {
      const res = await fetch(`/api/tickets/${ticket.id}/reply`, {
        method: "POST",
        ...(files.length > 0
          ? { body: replyForm(message, files) }
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) }),
      });
      if (res.ok) {
        data = (await res.json().catch(() => ({}))) as { emailSent?: boolean };
      } else {
        // The route's own words when it has some: a paused workspace or a
        // trial's spent day (lib/outbound-gate.ts) says why and what to do,
        // and "try again" would be wrong for both. A server error WITHOUT
        // them is no answer (below): the route sends the email before it
        // saves the message, so a crash or a gateway timeout can follow a
        // reply that went (release review, 3 Dec 2026).
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        refusal =
          body?.error ??
          (res.status >= 500
            ? null
            : res.status === 413 && files.length > 0
              ? "Those files are too big to send together. Remove one and try again."
              : "Couldn't send your reply. Please try again.");
      }
    } catch {
      data = null;
    } finally {
      setSending(false);
      inFlightRef.current = null;
    }
    if (!data) {
      /*
        No answer is not "not sent". The request may have reached the server
        and the email gone out, with only the answer lost on the way back,
        and the reply route has no duplicate guard: "it hasn't been sent"
        would invite a second email to the customer (release review,
        3 Dec 2026). So with no answer it says it cannot tell, and to look
        first. A refusal is the server's own answer, and is never replaced.
      */
      // Read at the moment it failed, not from the render that started it.
      // With nothing kept on the device a reload loses the reply, whatever
      // the failure, so every one says to keep the page open. Above all the
      // 401 that signing out in another tab answers the send with: that
      // sign-out is the likeliest way to have nothing kept (3 Dec 2026).
      const keeping = keepingRef.current;
      if (refusal === null && !navigator.onLine) {
        setFailedOffline(true);
        setUnsure(
          keeping
            ? "You’re offline, so we couldn’t tell whether your reply was sent. It’s kept on this device. When you’re back online, check the conversation for it before sending again."
            : `You’re offline, so we couldn’t tell whether your reply was sent. ${files.length > 0 ? "Your files aren’t" : "It isn’t"} kept on this device. When you’re back online, check the conversation for it before sending again.${KEEP_OPEN}`,
        );
        return;
      }
      if (refusal !== null) {
        // Ended as a sentence so another can follow it: the route's own
        // "Unauthorized" has no full stop.
        setError(keeping ? refusal : `${/[.!?]$/.test(refusal) ? refusal : `${refusal}.`}${KEEP_OPEN}`);
      } else {
        setUnsure(
          `We couldn’t tell whether your reply was sent. Check the conversation for it before sending again.${
            keeping ? "" : KEEP_OPEN
          }`,
        );
      }
      return;
    }
    // A reply went, so the person has settled what the last one did.
    setUnsure(null);
    setFiles([]);
    setFilesGone(0);
    // Sent. The box empties, and that is what removes the kept copy — except
    // for anything typed while it went, which was emptied too until the
    // 2 Dec review. A PS added after the sent text stays, without the part
    // that went. After any other edit the box stays whole, and is said to
    // be able to hold words that went: a matching start is not enough, since
    // "Yesterday works" pasted over "Yes" starts with it (CodeRabbit on #56).
    const now = replyRef.current;
    const added = now.slice(typed.length);
    // Typed on with no break is a change to the last word or its sentence:
    // "Yes", then "terday works"; "I can", then "’t make it." (CodeRabbit on
    // #56); "Yes,", then "and Saturday"; "to-", then "morrow"; a phone's
    // suggestion finishing the word. Only an addition after a space, a new
    // line or a sentence's end ("Yes.", then "Saturdays too.") stands alone.
    const runsOn = /\S$/u.test(typed) && !/[.!?。！？…]$/u.test(typed) && /^\S/u.test(added);
    const appended = flight.appendOnly && now.startsWith(typed) && !runsOn;
    const rest = now === typed ? "" : appended ? added.trimStart() : now;
    setReplyText(rest);
    if (rest === "" && inputRef.current) inputRef.current.style.height = "auto";
    const unsentNote =
      rest === ""
        ? ""
        : appended
          ? " What’s in the box now was typed while it sent, and hasn’t been sent."
          : " What’s in the box now was changed while it sent, and may include words that were already sent.";
    // The refresh brings the reply into the transcript; follow it there.
    justSentRef.current = true;
    if (data.emailSent === false) {
      // Not sent, so not done: the route leaves it in To reply.
      if (status !== "closed") setStatus("in_progress");
      setError(`Saved to the thread, but email delivery isn't configured yet.${unsentNote}`);
    } else {
      // Sent: the route moved it to Done. Said aloud as well as shown: the
      // box clearing is the only other sign, and a screen reader hears none.
      setStatus("closed");
      setNotice(`Reply sent. This conversation is now in Done.${unsentNote}`);
    }
    router.refresh();
  }

  return (
    <>
      <section className="pbm-thread" aria-label="Conversation">
        <header className="pbm-thread-head">
          <Link prefetch={false} href={backHref} className="pbm-icon-btn pbm-back" aria-label="Back to the list">
            <Icon name="back" size={17} strokeWidth={2.2} />
          </Link>
          <div className="pbm-thread-who">
            {/* The page's h1. The list beside it drops to h2 while a
                conversation is open (MessageList hideOnMobile), because on a
                phone the list is hidden and its "Inbox" h1 went with it —
                the conversation had no h1 at all (journey test, 22 Nov 2026). */}
            <h1 className="pbm-thread-name">{ticket.customerName}</h1>
            <p className="pbm-thread-email">{ticket.customerEmail}</p>
          </div>
          <div className="pbm-thread-actions">
            {/* aria-disabled, not disabled: a disabled button drops the
                keyboard focus that just pressed it to <body>. toggleDone
                already ignores a press while either request is out. */}
            {/*
              ── A CHANGING NAME, SO NO aria-pressed (2 Dec 2026) ──
              It had both, and NVDA read a done conversation as "Reopen,
              toggle button, pressed": pressed what? The APG button pattern
              says a toggle's name must NOT change with its state, and a
              button whose name does change is not a toggle. This one names
              the action it will take ("Mark as done", then "Reopen"), with
              the icon changing alongside, so it is a plain button and the
              name alone says which state the conversation is in.
            */}
            <Button
              variant="secondary"
              onClick={() => void toggleDone()}
              aria-disabled={busy || sending || undefined}
            >
              <Icon name={done ? "mail" : "check"} size={15} strokeWidth={2.2} />
              {done ? "Reopen" : "Mark as done"}
            </Button>
            <button
              type="button"
              className="pbm-icon-btn"
              onClick={() => setRail(railOpen ? "closed" : "open")}
              aria-expanded={railOpen}
              aria-label={railOpen ? "Hide details" : "Show details"}
              data-tip="Details"
              data-tip-align="end"
            >
              <OverflowIcon size={17} />
            </button>
          </div>
        </header>

        {/* No subject row (19 Nov 2026, Jordan's mockup): it was almost
            always "Website contact form", and the header already says who
            this is. The subject still travels on every reply email. */}
        {/*
          ── A TRANSCRIPT A SCREEN READER CAN WALK (2 Dec 2026) ──
          An NVDA 2026.3 run found two things. Chrome makes a scrolling box
          a Tab stop, and this one had no role and no name, so tabbing to it
          read every message as one utterance. And each message was plain
          divs, so H found nothing after the h1 and there was no way to go
          message by message.

          Now the scroller is a named region (a Tab lands on "Messages with
          Lesley, region"), the messages are an ordered list (entering it
          says how many), and each message's who-and-when line is its h2, so
          H and Shift+H step between messages and say who sent each and when.
          Headings sit under the customer's h1; the page keeps one h1.
        */}
        <section
          className="pbm-transcript pb-scroll"
          ref={transcriptRef}
          aria-label={`Messages with ${firstName(ticket.customerName)}`}
        >
          {hasOlderMessages && (
            <p className="pbm-transcript-note">
              Showing the latest {messages.length} messages — older history is
              retained but not displayed.
            </p>
          )}
          {ticket.source === "order" && ticket.orderId && (
            <p className="pbm-transcript-note">
              Linked order <b>{ticket.orderId}</b>
            </p>
          )}
          {messages.length === 0 && (
            <p className="pbm-transcript-note">
              This conversation has no messages yet.
            </p>
          )}
          {messages.length > 0 && (
            // role="list": WebKit drops a list with list-style none from the
            // accessibility tree (ENGINEERING §5).
            <ol className="pbm-transcript-list" role="list">
              {messages.map((m) => {
                const out = m.direction === "outbound";
                return (
                  <li key={m.id} className="pbm-bubble-row" data-out={out || undefined}>
                    <div className="pbm-bubble-wrap">
                      {/*
                        Who and when, ABOVE the message (19 Nov 2026, Jordan's
                        mockup: "Lesley · Today, 9:12 am"). Ours carry the
                        delivery state too: the Resend webhook advances it, and
                        it falls back to "Sent" rather than assuming the better
                        outcome when nothing has come back yet. The heading
                        that starts each message (see above); the reset gives
                        an h2 no size or weight of its own, so it looks as the
                        paragraph did.
                      */}
                      <h2
                        className="pbm-bubble-meta"
                        data-delivery={out ? (m.deliveryStatus ?? undefined) : undefined}
                        suppressHydrationWarning
                      >
                        <b>{out ? "You" : firstName(ticket.customerName)}</b>
                        {" · "}
                        {formatDateTime(m.sentAtIso)}
                        {out && ` · ${describeDeliveryStatus(m.deliveryStatus) ?? "Sent"}`}
                      </h2>
                      <div className="pbm-bubble">{m.body}</div>
                      <MessageFiles files={m.files} />
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          <div ref={endRef} />
        </section>

        {/*
          ── THE REPLY CARD (19 Nov 2026, Jordan's mockup) ──
          A labelled box rather than a one-line pill: "Reply to Lesley", room
          to write, then what sending does and the Send button along its foot.
          Sending moves the conversation to Done when the email leaves (the
          reply route), and a customer reply brings it back to To reply (the
          inbound route); the note says both, because neither is visible
          otherwise.
        */}
        <div className="pbm-composer-wrap">
          <div className="pbm-composer pbm-reply-card">
            <DraftConflict
              question={
                local.conflict
                  ? `Your unsent reply from ${formatKeptTime(local.conflict.savedAt)} was written before the newest message here.`
                  : null
              }
              excerpt={local.conflict ? draftExcerpt(keptText(local.conflict.value)) : undefined}
              keepLocalLabel="Put my reply back"
              keepServerLabel="Discard my unsent reply"
              discardTitle="Discard your unsent reply?"
              onKeepLocal={() => {
                local.keepLocal();
                focusBox();
              }}
              onKeepServer={() => {
                local.keepServer();
                focusBox();
              }}
            />
            <label className="pbm-reply-label" htmlFor={`pbm-reply-${ticket.id}`}>
              Reply to {firstName(ticket.customerName)}
            </label>
            <textarea
              id={`pbm-reply-${ticket.id}`}
              ref={inputRef}
              className="pbm-composer-input"
              rows={3}
              name="message"
              value={replyText}
              placeholder="Write your reply…"
              // Until the kept reply is put back or thrown away: typing first
              // would be the text "Put my reply back" then replaced. And
              // until it has been looked for, when one is kept: typing first
              // would be the text it is put back over (lib/use-local-draft.ts).
              readOnly={deciding || local.checking}
              aria-describedby={alertText ? `pbm-reply-error-${ticket.id}` : undefined}
              onChange={(e) => {
                const next = e.target.value;
                const flight = inFlightRef.current;
                if (flight?.appendOnly) {
                  // Where this edit began: where the browser said it would,
                  // or the first character it changed, whichever is earlier.
                  // Anywhere before the end of what went is not an addition.
                  let same = 0;
                  while (same < replyText.length && same < next.length && replyText[same] === next[same]) same += 1;
                  if (Math.min(same, editStartRef.current ?? same) < flight.sent.length) flight.appendOnly = false;
                }
                editStartRef.current = null;
                setReplyText(next);
                // An emptied box is a new reply, with no files to miss.
                if (next.trim() === "") setFilesGone(0);
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(Math.max(e.target.scrollHeight, 72), 200)}px`;
              }}
              onKeyDown={(e) => {
                /*
                  ENTER WRITES A NEWLINE. This is an EMAIL composer, not a chat
                  box: what leaves here is a real email to a customer, and
                  people press Enter in emails (a greeting line, a paragraph
                  break, a sign-off). Ctrl/Cmd+Enter sends, the convention
                  every mail client uses.
                */
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void sendReply();
                }
              }}
            />
            <ChosenFiles files={files} busy={sending || adding} onRemove={removeFile} />
            <div className="pbm-reply-foot">
              {/* Both regions are always mounted (components/LiveRegion.tsx),
                  so what they say is a change a screen reader announces. */}
              <LiveRegion kind="alert" id={`pbm-reply-error-${ticket.id}`} className="pbm-composer-foot pbm-error">
                {alertText}
              </LiveRegion>
              <LiveRegion className="pbm-composer-foot">{alertText ? null : (offlineNote ?? notice)}</LiveRegion>
              {!alertText && !notice && !offlineNote && (
                <p className="pbm-composer-foot">
                  Sends as <b>{businessName(fromAddress)}</b> and moves this to
                  Done. If they write back, it comes back to To reply.
                </p>
              )}
              {canAttach && (
                <AttachButton busy={sending || adding || deciding} onChoose={(chosen) => void addFiles(chosen)} />
              )}
              {/* aria-disabled for the reason the Done button gives. */}
              <Button
                onClick={() => void sendReply()}
                aria-disabled={!canSend || undefined}
                // Ctrl/⌘+Enter, said where the person looks for "how do I
                // send", not in a sentence nobody reads.
                title="Send (Ctrl+Enter)"
              >
                <span>{sending ? "Sending…" : "Send"}</span>
                <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden focusable="false">
                  <path d="M3.5 11.8L20 4.5l-7.3 16.5-2.2-6.6-7-2.6z" fill="currentColor" />
                </svg>
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* Always rendered; mail.css decides whether "auto" means shown. */}
      <ContactRail
        contact={contact}
        state={rail}
        onClose={() => setRail("closed")}
        notes={notes}
        addNote={addNote}
        deleteNote={deleteNote}
      />
    </>
  );
}

/**
 * Ends every failed send when the reply is not kept on this device, where a
 * reload would lose it (CodeRabbit on #56).
 */
const KEEP_OPEN = " Keep this page open.";

const countFiles = (n: number): string => (n === 1 ? "1 file" : `${n} files`);

/** A reply with files, as the route reads it. The browser sets the headers. */
function replyForm(message: string, files: File[]): FormData {
  const form = new FormData();
  form.set("message", message);
  for (const file of files) form.append("files", file);
  return form;
}

/** A reply as this device keeps it: its words, and how many files were on it
 *  when there were any. */
type KeptReply = string | { text: string; files: number };

const keptText = (kept: KeptReply): string => (typeof kept === "string" ? kept : kept.text);

/** Anything else in storage is not one of ours. */
function parseReplyDraft(stored: unknown): KeptReply | null {
  if (typeof stored === "string") return stored.trim() !== "" ? stored : null;
  if (typeof stored !== "object" || stored === null) return null;
  const { text, files } = stored as Record<string, unknown>;
  return typeof text === "string" && text.trim() !== "" && typeof files === "number" ? { text, files } : null;
}

/** "Lesley" from "Lesley Calder"; the whole thing when it is one word. */
function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** "Open Door Bakery" from "Open Door Bakery <replies@postbox.help>". */
function businessName(fromAddress: string): string {
  const lt = fromAddress.indexOf("<");
  return (lt > 0 ? fromAddress.slice(0, lt) : fromAddress).trim();
}
