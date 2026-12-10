"use client";

import { useRef, useState } from "react";
import type { ContactNoteDTO, NoteResult } from "./types";
import { MAX_NOTE_LENGTH } from "@/lib/contact-notes";
import { Button } from "@/components/Button";
import ConfirmButton from "@/components/ConfirmButton";
import LiveRegion from "@/components/LiveRegion";

const OFFLINE: NoteResult = {
  ok: false,
  error: "Couldn’t reach Postbox. Check your connection and try again.",
};

/**
 * Internal notes about a customer, in the contact rail.
 *
 * ── THIS IS ALSO WHERE "ADDITIONAL INFO" WENT ──
 * The design had a separate disclosure row for it. Folded in here on 23 August
 * 2026 rather than built, because the plausible reading — per-contact custom
 * fields, "Allergy", "Usual order" — is a large feature (field definitions per
 * workspace, types, validation, ordering, a settings screen) and a free-text
 * note already holds "gluten free, usually orders Thursday". If a client asks
 * for structure, that is the moment to build fields. The copy below carries
 * examples for that reason: it is the only place those facts can live now, and
 * a box labelled "add a note" does not say so.
 *
 * ── THESE ARE NEVER SHOWN TO THE CUSTOMER ──
 * Said on the screen, not just in a comment, because staff will write things
 * here they would not put in a reply. It is also not the whole truth and the
 * screen does not pretend otherwise: a note is staff writing about a named
 * person, which is personal data, and a subject access request reaches it.
 * "Internal" means the product does not show it to them; it does not mean
 * nobody ever will.
 *
 * ── A CLIENT COMPONENT FOR ONE REASON ──
 * The form needs to clear itself after a successful submit, which needs a ref.
 * Everything else is plain form posts to server actions — no fetch, no local
 * copy of the list, no optimistic state to get out of step with the database.
 * The actions revalidate and the server sends the new list.
 */
export default function ContactNotes({
  contactEmail,
  notes,
  onAdd,
  onDelete,
}: {
  contactEmail: string;
  notes: ContactNoteDTO[];
  /** Server action: addContactNoteAction */
  onAdd: (formData: FormData) => Promise<NoteResult>;
  /** Server action: deleteContactNoteAction */
  onDelete: (formData: FormData) => Promise<NoteResult>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /*
    The button appears once there is something to save.

    An always-present "Save note" beside an empty box is a control that does
    nothing, on a rail that is mostly quiet panels — it reads as an unfinished
    form rather than an invitation. Tracking the text also lets the button stay
    out of the way until the box has more than whitespace in it, so a stray
    space does not enable a submit that the action would reject anyway.
  */
  const [draft, setDraft] = useState("");
  const hasDraft = draft.trim().length > 0;

  return (
    <>
      <h3 className="pbm-rail-title pbm-rail-title--sub">Notes</h3>

      <form
        ref={formRef}
        className="pbn-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (saving) return;
          /*
            ── THE BOX CLEARS ONLY ONCE THE NOTE IS SAVED ──
            It cleared on submit until 28 Nov 2026, before the action had
            answered, so a refused note (too long, a session that had ended)
            was gone from the box and nothing said why. The list is still
            never optimistic — it is what the server sends back — but the
            words stay where they were typed until they are safe.
          */
          const formData = new FormData(e.currentTarget);
          setSaving(true);
          setError(null);
          const result = await onAdd(formData).catch(() => OFFLINE);
          setSaving(false);
          if (result.ok) {
            setDraft("");
            formRef.current?.reset();
          } else {
            setError(result.error);
            boxRef.current?.focus();
          }
        }}
      >
        <input type="hidden" name="contactEmail" value={contactEmail} />
        {/*
          The placeholder carries an example, not just an instruction.
          "Additional info" was folded into this box on 23 Aug 2026 rather than
          built as custom fields, so this is now the only place a per-customer
          fact like an allergy or a usual order can live — and an empty box
          labelled "add a note" does not suggest that. A concrete example is
          what tells somebody the box is for more than "rang her Tuesday".
        */}
        <textarea
          ref={boxRef}
          className="pbn-input"
          name="body"
          rows={2}
          maxLength={MAX_NOTE_LENGTH}
          placeholder="Allergies, usual order, what you agreed on the phone…"
          aria-label="Add a note about this customer"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "pbn-note-error" : undefined}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <LiveRegion kind="alert" id="pbn-note-error" className="pbm-rail-warn">
          {error}
        </LiveRegion>
        {hasDraft && (
          <Button className="pbn-save" type="submit" aria-disabled={saving || undefined}>
            {saving ? "Saving…" : "Save note"}
          </Button>
        )}
      </form>

      {notes.length === 0 ? (
        <p className="pbm-rail-void">
          Nothing noted about this customer yet. Anything you write here — a
          dietary requirement, what they usually order, what was agreed on a
          call — is for your team only. The customer never sees it.
        </p>
      ) : (
        <ul className="pbn-list">
          {notes.map((n) => (
            <li className="pbn-item" key={n.id}>
              {/*
                Rendered as text, never as HTML. Staff type into this box and
                whatever they type is shown back to other staff; treating it as
                markup would make the notes field a stored-XSS hole aimed at
                the people who can read every customer's messages.
              */}
              <p className="pbn-body">{n.body}</p>
              {/* A div: a <form> or a <dialog> inside a <p> is invalid
                  HTML, and the parser closes the <p> early. */}
              <div className="pbn-meta">
                <span>{n.authorLabel}</span>
                <span aria-hidden> · </span>
                <time dateTime={n.createdAtIso}>
                  {formatNoteDate(n.createdAtIso)}
                </time>
                {/* Asks first (3.3.6; 28 Nov 2026 review): a note is
                    somebody's handwriting and there is no undo. */}
                <span className="pbn-del-form">
                  <ConfirmButton
                    label="Delete"
                    ariaLabel="Delete this note"
                    variant="tertiary"
                    title="Delete this note?"
                    confirmText="Delete note"
                    closeLabel="Close delete this note"
                    fields={{ noteId: n.id }}
                    action={async (formData) => {
                      const result = await onDelete(formData).catch(() => OFFLINE);
                      if (result.ok) {
                        setError(null);
                        // The row this focus came from is going.
                        boxRef.current?.focus();
                      } else {
                        setError(result.error);
                      }
                    }}
                  >
                    <p>
                      It is removed for everyone on your team, and it can’t be
                      brought back.
                    </p>
                  </ConfirmButton>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * Date only, no clock.
 *
 * And the UTC day, pinned. Formatted in the runtime's own zone, the server
 * (UTC) and a browser elsewhere disagreed about the date of a note written
 * near midnight, and hydration failed on the mismatch (AUDIT-REPORT.md, fixed
 * 21 Nov 2026). Naming the zone makes both sides render the same text.
 */
function formatNoteDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
