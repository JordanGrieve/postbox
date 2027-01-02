"use client";

import { useRef } from "react";
import { Button } from "@/components/Button";
import { REPLY_ACCEPT, formatBytes } from "@/lib/attachments";
import { Icon } from "./icons";

/**
 * Choosing files for a reply: the button, and the list of what has been chosen.
 * Thread.tsx holds the files and says what happened to them.
 */

/** The same file chosen twice is one file. */
export const fileKey = (f: File): string => `${f.name}/${f.size}/${f.lastModified}`;

export const ATTACH_BUTTON_ID = "pbm-attach";

export function AttachButton({ busy, onChoose }: { busy: boolean; onChoose: (files: File[]) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        accept={REPLY_ACCEPT}
        aria-label="Files to attach"
        onChange={(e) => {
          const chosen = [...(e.target.files ?? [])];
          // Or choosing the same file again, after removing it, does nothing.
          e.target.value = "";
          if (chosen.length > 0) onChoose(chosen);
        }}
      />
      <Button
        id={ATTACH_BUTTON_ID}
        variant="tertiary"
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) picker.current?.click();
        }}
      >
        <Icon name="clip" size={16} />
        Attach files
      </Button>
    </>
  );
}

export function ChosenFiles({
  files,
  busy,
  onRemove,
}: {
  files: File[];
  busy: boolean;
  onRemove: (file: File) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  if (files.length === 0) return null;

  /** The button that was pressed goes with its file, so focus moves to the
   *  next one's, or back to Attach files (2.4.3). */
  function remove(file: File, at: number) {
    onRemove(file);
    requestAnimationFrame(() => {
      const left = [...(list.current?.querySelectorAll("button") ?? [])];
      (left[Math.min(at, left.length - 1)] ?? document.getElementById(ATTACH_BUTTON_ID))?.focus();
    });
  }

  return (
    <ul className="pbm-files pbm-files--chosen" role="list" aria-label="Files on this reply" ref={list}>
      {files.map((f, i) => (
        <li key={fileKey(f)} className="pbm-file">
          <Icon name="clip" size={16} />
          <span>
            <b>{f.name}</b> {formatBytes(f.size)}
          </span>
          <button
            type="button"
            className="pbm-file-remove"
            aria-label={`Remove ${f.name}`}
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) remove(f, i);
            }}
          >
            <Icon name="close" size={14} strokeWidth={2.2} />
          </button>
        </li>
      ))}
    </ul>
  );
}
