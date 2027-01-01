"use client";

import { useState } from "react";
import { Button, type ButtonLook } from "@/components/Button";
import LiveRegion from "@/components/LiveRegion";

/**
 * Copy-to-clipboard, beside every value a client has to paste elsewhere. A
 * secondary button (components/Button.tsx), or the tertiary one in a settings
 * row; `data-copied` is what turns it green for a moment (app/globals.css).
 */
export default function CopyButton({
  value,
  label = "Copy",
  ariaLabel,
  variant = "secondary",
  className,
}: Pick<ButtonLook, "variant" | "className"> & {
  value: string;
  label?: string;
  /**
   * A longer accessible name, for a page carrying more than one of these.
   *
   * The install page has two code blocks, so it had two buttons both named
   * "Copy snippet" — indistinguishable to anyone listing the controls instead
   * of looking at them, and ambiguous to voice control.
   *
   * MUST contain `label` word for word (WCAG 2.5.3, Label in Name): the words
   * printed on the button have to keep working as the thing you say.
   */
  ariaLabel?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Fallback for older browsers.
      const ta = document.createElement("textarea");
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <>
      <Button
        variant={variant}
        className={className}
        onClick={copy}
        aria-label={ariaLabel}
        data-copied={copied || undefined}
      >
        {copied ? "Copied ✓" : label}
      </Button>
      {/* The button's own words change, but an ariaLabel hides that. */}
      <LiveRegion as="span" className="stg-sr-only">
        {copied && "Copied"}
      </LiveRegion>
    </>
  );
}
