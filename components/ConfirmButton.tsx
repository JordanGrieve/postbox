"use client";

import { useEffect, useRef, useState } from "react";
import Modal from "@/components/Modal";

/**
 * A button whose action happens only after a second, explicit yes, asked in
 * the shared modal (components/Modal.tsx; a bottom sheet on a phone).
 *
 * ── WHY ──
 * WCAG 3.3.6 (AAA) asks that a submission which cannot be undone can be
 * checked and confirmed first. The 28 Nov 2026 review found four one-click
 * acts that cannot be taken back: "Send now" (the first batch leaves at
 * once), removing a teammate, revoking a form key (the client's live form
 * stops working that second) and deleting a note. Each now asks.
 *
 * Two ways to act on the yes, because the call sites are both kinds:
 *  - `action` + `fields`: a server action, posted as a real form from inside
 *    the modal with the fields as hidden inputs. The page can stay a Server
 *    Component; only this button hydrates.
 *  - `onConfirm`: a client callback.
 *
 * Focus starts on Cancel, the safe answer, so Enter on reflex does nothing
 * that cannot be undone. Closing hands focus back to the button that opened
 * it (the native dialog's own restore).
 */
export default function ConfirmButton({
  label,
  ariaLabel,
  buttonClassName = "stg-button stg-button--danger",
  disabled = false,
  title,
  children,
  confirmText,
  confirmClassName = "stg-button stg-button--danger",
  cancelText = "Cancel",
  closeLabel,
  action,
  fields,
  onConfirm,
}: {
  /** The trigger's visible text. */
  label: React.ReactNode;
  /** The trigger's accessible name, when the text alone is ambiguous in a
      list ("Remove" → "Remove sam@…"). Must start with the visible text. */
  ariaLabel?: string;
  buttonClassName?: string;
  disabled?: boolean;
  /** The modal's heading: the question. */
  title: string;
  /** What happens if they say yes. */
  children?: React.ReactNode;
  /** The yes button: the verb, never "OK". */
  confirmText: string;
  /** Destructive by default; a send that cannot be recalled but destroys
      nothing ("Send now") takes the primary .stg-button instead. */
  confirmClassName?: string;
  cancelText?: string;
  /** The cross's name. Defaults to "Close" + the title, lower-cased. */
  closeLabel?: string;
  action?: (formData: FormData) => void | Promise<void>;
  fields?: Record<string, string | number>;
  onConfirm?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // After Modal's own effect has called showModal() (a child's effects run
  // first), put focus on Cancel rather than the cross.
  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);

  const buttons = (
    <div className="pb-confirm-acts">
      <button
        ref={cancelRef}
        type="button"
        className="stg-button stg-button--secondary"
        onClick={() => setOpen(false)}
      >
        {cancelText}
      </button>
      <button
        type={action ? "submit" : "button"}
        className={confirmClassName}
        onClick={
          action
            ? undefined
            : () => {
                setOpen(false);
                onConfirm?.();
              }
        }
      >
        {confirmText}
      </button>
    </div>
  );

  return (
    <>
      <button
        type="button"
        className={buttonClassName}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={title}
        closeLabel={closeLabel ?? `Close ${title.charAt(0).toLowerCase()}${title.slice(1).replace(/\?$/, "")}`}
        size="sm"
      >
        {children && <div className="pb-confirm-body">{children}</div>}
        {action ? (
          <form
            action={async (formData) => {
              setOpen(false);
              await action(formData);
            }}
          >
            {Object.entries(fields ?? {}).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={String(value)} />
            ))}
            {buttons}
          </form>
        ) : (
          buttons
        )}
      </Modal>
    </>
  );
}
