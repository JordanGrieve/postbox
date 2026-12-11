"use client";

import { useEffect, useRef, useState } from "react";
import { Button, type ButtonLook } from "@/components/Button";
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
  variant = "secondary",
  wide,
  className,
  destructive = true,
  disabled = false,
  title,
  children,
  confirmText,
  cancelText = "Cancel",
  closeLabel,
  action,
  fields,
  onConfirm,
}: Omit<ButtonLook, "tone"> & {
  /** The trigger's visible text. */
  label: React.ReactNode;
  /** The trigger's accessible name, when the text alone is ambiguous in a
      list ("Remove" → "Remove sam@…"). Must start with the visible text. */
  ariaLabel?: string;
  /** The act destroys something, so the trigger and the yes are in the danger
      ink. False for one that cannot be recalled but destroys nothing ("Send
      now"): the yes is the plain primary. */
  destructive?: boolean;
  disabled?: boolean;
  /** The modal's heading: the question. */
  title: string;
  /** What happens if they say yes. */
  children?: React.ReactNode;
  /** The yes button: the verb, never "OK". */
  confirmText: string;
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
      <Button ref={cancelRef} variant="secondary" onClick={() => setOpen(false)}>
        {cancelText}
      </Button>
      <Button
        type={action ? "submit" : "button"}
        tone={destructive ? "danger" : undefined}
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
      </Button>
    </div>
  );

  return (
    <>
      <Button
        variant={variant}
        tone={destructive ? "danger" : undefined}
        wide={wide}
        className={className}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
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
