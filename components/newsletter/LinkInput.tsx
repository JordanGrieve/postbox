import LiveRegion from "@/components/LiveRegion";
import { unusableLink } from "@/lib/unusable-link";

/**
 * A box for a link to a picture or a shop page, and what it says when the
 * link cannot be used.
 *
 * The same field was written out four times, in the welcome form (its
 * picture) and in ProductsHeroEditor (the composer's picture, and each
 * product's photo and buy link), each with its own copy of the warning and
 * of the aria-invalid / aria-describedby wiring (review of #77, 5 Dec 2026).
 * This is that field once. The rule is unusableLink in lib/.
 *
 * The caller passes the input's id; the warnings' ids are derived from it
 * here, so no caller can point a field at a message that is not there.
 *
 * ── POLITE WHILE TYPING, AN ALERT ON A REFUSED SAVE (5 Dec 2026) ──
 * STYLE-GUIDE "Results and errors": errors are alerts, tied to their field.
 * The warning under the box arrives on the first letter of "http://", while
 * the link is still being typed, and an assertive voice there would talk
 * over every keystroke that follows. It is not a refusal yet, only a
 * warning, so it is polite. A save stopped over this field IS a refusal:
 * `refused` moves the same words into an alert, still tied to the field,
 * and the caller moves focus here. Two regions rather than one that
 * changes its role, because a region that changes role with the same text
 * in it is not announced; only one holds the words at a time, so only one
 * is drawn.
 */
export default function LinkInput({
  id,
  className,
  value,
  placeholder,
  disabled,
  describedBy,
  what = "link",
  refused = false,
  onChange,
}: {
  id: string;
  className: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  /** Help text that describes the field whatever it holds. */
  describedBy?: string;
  /** What the warning calls it: "That photo link can't be used." */
  what?: "link" | "photo link";
  /** A save was stopped over the fields, this one among them if it is unusable. */
  refused?: boolean;
  onChange: (value: string) => void;
}) {
  const invalid = unusableLink(value);
  const warning = `${id}-error`;
  const refusal = `${id}-refused`;
  const message = (
    <>
      That {what} can&rsquo;t be used. It needs to start with <b>https://</b>
    </>
  );
  const reason = invalid ? (refused ? refusal : warning) : null;
  return (
    <>
      <input
        id={id}
        className={className}
        type="url"
        inputMode="url"
        placeholder={placeholder}
        value={value}
        maxLength={2000}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={[describedBy, reason].filter(Boolean).join(" ") || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {/* Both always in the page (components/LiveRegion.tsx), so the words
          arriving in either is a change a screen reader hears. */}
      <LiveRegion id={warning} className="nl-warn">
        {invalid && !refused && message}
      </LiveRegion>
      <LiveRegion kind="alert" id={refusal} className="nl-warn">
        {invalid && refused && message}
      </LiveRegion>
    </>
  );
}
