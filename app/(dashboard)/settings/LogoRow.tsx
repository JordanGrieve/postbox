"use client";

import Image from "next/image";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/Button";
import type { LogoGround } from "@/db/schema";
import { LOGO_BOX, LOGO_PAPER, fitWithin, type EmailLogo, type EmailLogos } from "@/lib/brand-logo";
import { LOGO_ACCEPT, readLogoFile } from "@/lib/logo-file";
import {
  EditorActions,
  SettingRow,
  escapeCloses,
  useFieldError,
  useSave,
  type Done,
} from "./SettingRow";

/**
 * The line in Your business for one of the two logos a newsletter can start
 * with: one for light backgrounds, one for dark. With only one of them, every
 * newsletter uses it (logoRow in lib/newsletter.ts), and the other line says so.
 */
export default function LogoRow({
  ground,
  name,
  logos,
}: {
  ground: LogoGround;
  name: string;
  logos: EmailLogos | null;
}) {
  const logo = logos?.[ground] ?? null;
  return (
    <SettingRow
      label={`Logo on ${ground} backgrounds`}
      empty={!logo}
      read={
        logo ? (
          <LogoSample ground={ground} logo={logo} name={name} />
        ) : (
          <span className="stg-biz-value stg-biz-value--empty">
            {logos
              ? "None, so newsletters use your other logo"
              : "None, so newsletters show your business name"}
          </span>
        )
      }
      editor={(done, labelId) => (
        <LogoEditor ground={ground} labelId={labelId} name={name} stored={logo} done={done} />
      )}
    />
  );
}

/** The logo at the size an email shows it, on the background it goes on there. */
function LogoSample({ ground, logo, name }: { ground: LogoGround; logo: EmailLogo; name: string }) {
  return (
    <span className="stg-logo" style={{ background: LOGO_PAPER[ground] }}>
      {/* unoptimized: it is already a small PNG, and a freshly chosen one is
          in this page's memory, where the optimiser cannot fetch it. */}
      <Image
        src={logo.url}
        alt={`${name} logo`}
        width={logo.width}
        height={logo.height}
        unoptimized
      />
    </span>
  );
}

/**
 * Choose a logo from a file. The file is turned into an email-sized PNG here
 * (lib/logo-file.ts), so what is previewed is exactly what is uploaded.
 */
function LogoEditor({
  ground,
  labelId,
  name,
  stored,
  done,
}: {
  ground: LogoGround;
  labelId: string;
  name: string;
  stored: EmailLogo | null;
  done: Done;
}) {
  const [picked, setPicked] = useState<{ png: Blob; logo: EmailLogo } | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const address = `/api/workspace/logo?ground=${ground}`;
  const upload = useSave(address, { method: "PUT" });
  const removal = useSave(address, { method: "DELETE" });
  // The newest file chosen. A big one can still be reading when a second,
  // smaller one is chosen, and must not then replace it.
  const latest = useRef<File | null>(null);
  const hintId = useId();

  const saving = upload.saving || removal.saving;
  const error = unreadable ?? upload.error ?? removal.error;
  const { errorId, fieldProps } = useFieldError(error, hintId);
  const shown = picked?.logo ?? stored;

  async function choose(file: File | null) {
    latest.current = file;
    setPicked(null);
    setUnreadable(null);
    upload.clearError();
    removal.clearError();
    if (!file) return;
    const read = await readLogoFile(file, ground);
    if (latest.current !== file) return;
    if (!read.ok) return setUnreadable(read.error);
    setPicked({ png: read.png, logo: { url: read.preview, ...fitWithin(read, LOGO_BOX) } });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (picked && (await upload.save(picked.png))) done(true);
  }

  return (
    <form className="stg-biz-editor" onSubmit={submit}>
      <input
        className="stg-input"
        type="file"
        accept={LOGO_ACCEPT}
        disabled={saving}
        autoFocus
        aria-labelledby={labelId}
        {...fieldProps}
        onChange={(e) => void choose(e.target.files?.[0] ?? null)}
        onKeyDown={escapeCloses(done)}
      />
      <span className="stg-field-hint" id={hintId}>
        {ground === "light"
          ? "A dark logo. PNG, JPG, WebP or SVG."
          : "A light logo, for the Feature look. PNG, JPG, WebP or SVG."}
      </span>
      {shown && (
        <span className="stg-brand-row">
          <LogoSample ground={ground} logo={shown} name={name} />
          {stored && !picked && (
            <Button
              variant="secondary"
              tone="danger"
              aria-disabled={saving}
              onClick={async () => {
                if (!saving && (await removal.save(null))) done(true);
              }}
            >
              Remove logo
            </Button>
          )}
        </span>
      )}
      <EditorActions
        saving={saving}
        canSave={picked !== null}
        onCancel={() => done(false)}
        error={error}
        errorId={errorId}
      />
    </form>
  );
}
