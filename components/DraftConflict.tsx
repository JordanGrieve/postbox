import { useId } from "react";
import LiveRegion from "./LiveRegion";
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
 */
export default function DraftConflict({
  question,
  excerpt,
  keepLocalLabel,
  keepServerLabel,
  onKeepLocal,
  onKeepServer,
}: {
  /** What to ask, or null when there is no kept draft in question. */
  question: string | null;
  /** The start of the kept text, so the choice is not made blind. */
  excerpt?: string;
  keepLocalLabel: string;
  keepServerLabel: string;
  /**
   * Absent when the kept copy cannot be used (a campaign that has been sent
   * since): then the only choice offered is the one that can be carried out.
   */
  onKeepLocal?: () => void;
  onKeepServer: () => void;
}) {
  const id = useId();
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
      {open && (
        <div className="pb-draft-conflict-actions">
          {onKeepLocal && (
            <button type="button" className="stg-button" onClick={onKeepLocal}>
              {keepLocalLabel}
            </button>
          )}
          {/* Danger: the kept copy is deleted, and nothing can bring it back. */}
          <button type="button" className="stg-button stg-button--danger" onClick={onKeepServer}>
            {keepServerLabel}
          </button>
        </div>
      )}
    </div>
  );
}
