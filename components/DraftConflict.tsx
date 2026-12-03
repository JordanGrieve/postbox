import { useId } from "react";
import LiveRegion from "./LiveRegion";
import ConfirmButton from "./ConfirmButton";
import "./draft-conflict.css";

/**
 * The question an editor asks when this device kept unsaved work on a record
 * that has changed on the server since (lib/use-local-draft.ts). One look for
 * every editor that keeps a draft, the way ConfirmButton is one look for every
 * "are you sure".
 *
 * ── ALWAYS MOUNTED ──
 * The question is the text of a status region that is in the page before it
 * has anything to say (components/LiveRegion.tsx), so arriving on a
 * conversation with a conflict is heard as well as seen. With nothing to ask,
 * all that renders is that empty, visually hidden region.
 *
 * Nothing here decides anything: the editor words the question for its own
 * record, and is read-only until one of the buttons is pressed — which is
 * what makes "never overwritten silently" true in both directions.
 *
 * ── DISCARDING ASKS FIRST ──
 * The kept copy is the only copy, so throwing it away is an act that cannot
 * be undone, and goes through ConfirmButton like every other one
 * (STYLE-GUIDE.md, "Confirming what cannot be undone"; 2 Dec 2026 review).
 */
export default function DraftConflict({
  question,
  excerpt,
  copyText,
  copyLabel = "Your unsaved text, to copy",
  keepLocalLabel,
  keepServerLabel,
  discardTitle,
  onKeepLocal,
  onKeepServer,
}: {
  /** What to ask, or null when there is no kept draft in question. */
  question: string | null;
  /** What the kept copy holds, briefly, so the choice is not made blind. */
  excerpt?: string;
  /**
   * The kept text whole, in a read-only box it can be copied from. For when
   * it cannot be put back (a campaign sent since): without it, the only way
   * out of the question was to throw the work away.
   */
  copyText?: string;
  copyLabel?: string;
  keepLocalLabel: string;
  keepServerLabel: string;
  /** The confirmation's heading: "Discard your unsent reply?" */
  discardTitle: string;
  /**
   * Absent when the kept copy cannot be used (a campaign that has been sent
   * since): then the only choice offered is the one that can be carried out.
   */
  onKeepLocal?: () => void;
  onKeepServer: () => void;
}) {
  const id = useId();
  const copyId = useId();
  const open = question !== null;
  return (
    <div
      // The same element either way, so the region inside it is never
      // remounted: a region that mounts with its text is often not read.
      className={open ? "pb-draft-conflict" : "pb-draft-conflict-idle"}
      role={open ? "group" : undefined}
      aria-labelledby={open ? id : undefined}
    >
      <LiveRegion id={id} className="pb-draft-conflict-text">
        {question}
      </LiveRegion>
      {open && excerpt && <blockquote className="pb-draft-conflict-excerpt">{excerpt}</blockquote>}
      {open && copyText !== undefined && (
        <div className="pb-draft-conflict-copy">
          <label className="pb-draft-conflict-label" htmlFor={copyId}>
            {copyLabel}
          </label>
          <textarea
            id={copyId}
            className="pb-draft-conflict-copytext"
            readOnly
            rows={6}
            value={copyText}
          />
        </div>
      )}
      {open && (
        <div className="pb-draft-conflict-actions">
          {onKeepLocal && (
            <button type="button" className="stg-button" onClick={onKeepLocal}>
              {keepLocalLabel}
            </button>
          )}
          <ConfirmButton
            label={keepServerLabel}
            title={discardTitle}
            confirmText="Discard"
            onConfirm={onKeepServer}
          >
            It is deleted from this device, and can’t be brought back.
          </ConfirmButton>
        </div>
      )}
    </div>
  );
}
