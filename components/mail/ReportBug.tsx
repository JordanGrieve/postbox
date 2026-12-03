"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Modal from "@/components/Modal";
import LiveRegion from "@/components/LiveRegion";

/**
 * "Report a bug", above Sign out in the account menu (Jordan, 22 Nov 2026).
 *
 * Two parts, because the account menu unmounts when it closes: the menu row
 * (ReportBugItem) lives inside it, and the modal (ReportBugModal) lives beside
 * the menu in MailNavShell, so opening the modal can close the menu without
 * taking the modal with it.
 *
 * The page the person was on is sent with the report — the path only; the
 * server drops any query string again (lib/bug-reports.ts reportedPage). The
 * report lands in the operator console's Bug reports pane.
 */

/** What pressing Send with nothing written says. */
const EMPTY_REFUSAL = "Write what went wrong first.";

export function ReportBugItem({ onSelect }: { onSelect: () => void }) {
  // A plain button since 28 Nov 2026: the account menu is a disclosure, not
  // an ARIA menu (see MailNavShell), so its rows carry no menuitem role.
  return (
    <button
      type="button"
      className="pbm-menu-item"
      aria-haspopup="dialog"
      onClick={onSelect}
    >
      Report a bug
    </button>
  );
}

export default function ReportBugModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const doneRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  /*
    ── THE SENT STATE ──
    Sending swaps the form for "Done", and the focused Send button goes with
    it. Until 28 Nov 2026 the thank-you also mounted in that same render
    with role="status" on it, so a screen reader heard neither: focus fell to
    the dialog and the region was new rather than changed. The region below
    is always in the dialog now, and focus is put on Done.
  */
  useEffect(() => {
    if (sent) doneRef.current?.focus();
  }, [sent]);

  function close() {
    onClose();
    // A sent report is finished: reopening starts a fresh one. An unsent one
    // keeps its words, so closing by accident loses nothing.
    if (sent) {
      setSent(false);
      setMessage("");
    }
    setError(null);
  }

  /*
    ── SEND IS NEVER disabled (2 Dec 2026) ──
    It was `disabled` while empty and while sending. As it sent, focus fell
    out of the button to the dialog and NVDA walked back through the form;
    and while the box was empty, Tab from it skipped Send and left the
    dialog for the browser toolbar, so nobody using a screen reader was
    told a Send button existed until they had typed. It is aria-disabled
    now (ENGINEERING §6): it still reads as unavailable, but it keeps its
    focus and its place in the tab order, and this handler is the guard. A press while sending does
    nothing; a press with nothing written is refused out loud, through the
    alert region, with focus on the field it is about, as the settings
    editors do (SettingRow.tsx).
  */
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sending) return;
    if (!message.trim()) {
      setError(EMPTY_REFUSAL);
      fieldRef.current?.focus();
      return;
    }
    setSending(true);
    setError(null);
    let failure: string | null = null;
    try {
      const res = await fetch("/api/bug-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, page: pathname }),
      });
      const data: { ok?: boolean; error?: string } = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        failure = data.error ?? "That didn’t send. Please try again.";
      } else {
        setSent(true);
      }
    } catch {
      failure = "That didn’t send. Check your connection and try again.";
    } finally {
      setSending(false);
    }
    if (failure) {
      setError(failure);
      // Back to the field the error is about (it is described by it).
      fieldRef.current?.focus();
    }
  }

  return (
    <Modal open={open} onClose={close} title="Report a bug" closeLabel="Close report a bug" size="sm">
      <LiveRegion className="pbm-bug-done">
        {sent ? "Thanks, that’s been sent. We’ll look into it." : null}
      </LiveRegion>
      {sent ? (
        <div className="pbm-bug">
          <button ref={doneRef} type="button" className="stg-button stg-button--wide" onClick={close}>
            Done
          </button>
        </div>
      ) : (
        <form className="pbm-bug" onSubmit={submit} noValidate>
          <label className="pbm-bug-label" htmlFor="pbm-bug-message">
            What went wrong?
          </label>
          <textarea
            id="pbm-bug-message"
            ref={fieldRef}
            name="message"
            className="pbn-input pbm-bug-input"
            rows={5}
            maxLength={2000}
            required
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "pbm-bug-error" : undefined}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              // "Write what went wrong first" is answered by writing; a
              // failed send's message stays until the next press.
              if (error === EMPTY_REFUSAL) setError(null);
            }}
          />
          <LiveRegion kind="alert" id="pbm-bug-error" className="pbm-bug-error">
            {error}
          </LiveRegion>
          <button
            type="submit"
            className="stg-button stg-button--wide"
            aria-disabled={sending || !message.trim() || undefined}
          >
            {sending ? "Sending…" : "Send report"}
          </button>
        </form>
      )}
    </Modal>
  );
}
