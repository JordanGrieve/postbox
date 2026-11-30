"use client";

import Link from "next/link";
import { useId, useRef, useState, type FormEvent } from "react";
import {
  IMPORT_FIELDS,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_SOURCES,
  ROW_CLASSES,
  ROW_CLASS_LABEL,
  isImportSource,
  type ColumnMapping,
  type ImportField,
  type ImportPreview,
  type ImportResult,
  type ImportSourceId,
  type RowClass,
} from "@/lib/subscriber-import";

/**
 * The import, in the browser: choose a file, check it, correct the columns,
 * say where it came from, vouch for it, import.
 *
 * It decides nothing. Every count, every limit and the refusal sentence come
 * from the server, which re-reads the same file again on Import and checks
 * that it is the same file (fileSha256). This component only holds the File
 * between the two requests, because nothing is stored on our side after a
 * check.
 *
 * Accessibility: one live region, always in the DOM, says what each request
 * did; field errors are attached with aria-describedby and aria-invalid; the
 * Import button names how many people it will add; focus moves to the
 * result of each step.
 */

type FieldName = "file" | "source" | "sourceDetail" | "attest";
type Errors = Partial<Record<FieldName | "form", string>>;

const n = (x: number) => x.toLocaleString("en-GB");
const people = (x: number) => `${n(x)} ${x === 1 ? "person" : "people"}`;

/** A row's class in a few words, for the examples list. */
const SHORT: Record<RowClass, string> = {
  new: "New",
  existing: "Already on your list",
  suppressed: "Blocked in Postbox",
  source_opted_out: "Not opted in at the source",
  invalid: "Not an email address",
  duplicate: "Listed twice",
};

type Reply<T> = { ok: true; data: T } | { ok: false; error: string; field: FieldName | "form" };

async function post<T>(body: FormData): Promise<Reply<T>> {
  try {
    const res = await fetch("/api/subscribers/import", { method: "POST", body });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const err = (data ?? {}) as { error?: unknown; field?: unknown };
      const field = err.field;
      return {
        ok: false,
        error: typeof err.error === "string" ? err.error : "Something went wrong. Try again.",
        field: field === "file" || field === "source" || field === "sourceDetail" || field === "attest" ? field : "form",
      };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, error: "We could not reach Postbox. Check your connection and try again.", field: "form" };
  }
}

export default function ImportFlow({
  initial,
}: {
  /** Render-harness only: start on a later step. The page passes nothing. */
  initial?: { preview?: ImportPreview; result?: ImportResult; source?: ImportSourceId };
} = {}) {
  const id = useId();
  const ids = {
    file: `${id}-file`,
    fileError: `${id}-file-error`,
    found: `${id}-found`,
    source: `${id}-source`,
    sourceError: `${id}-source-error`,
    detail: `${id}-detail`,
    detailError: `${id}-detail-error`,
    attest: `${id}-attest`,
    attestError: `${id}-attest-error`,
    refusal: `${id}-refusal`,
    done: `${id}-done`,
  };

  const fileInput = useRef<HTMLInputElement>(null);
  const foundHeading = useRef<HTMLHeadingElement>(null);
  const doneHeading = useRef<HTMLHeadingElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(initial?.preview ?? null);
  const [result, setResult] = useState<ImportResult | null>(initial?.result ?? null);
  const [busy, setBusy] = useState<"check" | "import" | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [source, setSource] = useState<ImportSourceId | "">(initial?.source ?? "");
  const [detail, setDetail] = useState("");
  const [attest, setAttest] = useState(false);
  const [status, setStatus] = useState("");

  const focusSoon = (el: { current: HTMLElement | null }) =>
    requestAnimationFrame(() => el.current?.focus());

  // Only the newest check may write the preview. The column selects stay
  // usable while one runs (see the fieldset below), so two can be in flight.
  const checkSeq = useRef(0);

  async function check(mapping?: ColumnMapping) {
    if (!file) {
      setErrors({ file: "Choose a CSV or ZIP file to import." });
      setStatus("Choose a CSV or ZIP file to import.");
      fileInput.current?.focus();
      return;
    }
    if (file.size > IMPORT_MAX_FILE_BYTES) {
      const msg = "That file is larger than 4 MB. Split it, or email us and we will import it with you.";
      setErrors({ file: msg });
      setStatus(msg);
      return;
    }
    const seq = ++checkSeq.current;
    setBusy("check");
    setStatus("Checking the file…");
    const body = new FormData();
    body.set("file", file);
    body.set("step", "preview");
    if (mapping) body.set("mapping", JSON.stringify(mapping));
    const reply = await post<ImportPreview>(body);
    if (seq !== checkSeq.current) return;
    setBusy(null);
    if (!reply.ok) {
      setErrors({ [reply.field]: reply.error });
      setStatus(reply.error);
      return;
    }
    const p = reply.data;
    setPreview(p);
    setErrors({});
    // A re-check after changing a column keeps what they already chose.
    if (!mapping) setSource(p.detectedSource ?? "");
    setStatus(
      `${people(p.counts.new)} to import, from ${n(p.rowsInFile)} ${p.rowsInFile === 1 ? "row" : "rows"}.${
        p.refusal ? ` ${p.refusal}` : ""
      }`,
    );
    if (!mapping) focusSoon(foundHeading);
  }

  function changeColumn(field: ImportField, value: string) {
    if (!preview) return;
    const next: ColumnMapping = { ...preview.mapping };
    if (value === "") delete next[field];
    else next[field] = Number(value);
    void check(next);
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (!preview || !file) return;
    const found: Errors = {};
    if (!source) found.source = "Choose where this list comes from.";
    else if (source === "other" && !detail.trim()) found.sourceDetail = "Say where this list comes from.";
    if (!attest) found.attest = "Confirm that everyone in this file agreed to hear from you.";
    if (Object.keys(found).length > 0) {
      setErrors(found);
      setStatus(Object.values(found).join(" "));
      const first = found.source ? ids.source : found.sourceDetail ? ids.detail : ids.attest;
      document.getElementById(first)?.focus();
      return;
    }

    setBusy("import");
    setStatus(`Importing ${people(preview.counts.new)}…`);
    const body = new FormData();
    body.set("file", file);
    body.set("step", "confirm");
    body.set("mapping", JSON.stringify(preview.mapping));
    body.set("fileSha256", preview.fileSha256);
    body.set("source", source);
    body.set("sourceDetail", detail.trim());
    body.set("attest", "yes");
    const reply = await post<ImportResult>(body);
    setBusy(null);
    if (!reply.ok) {
      setErrors({ [reply.field]: reply.error });
      setStatus(reply.error);
      return;
    }
    setResult(reply.data);
    setStatus(`Imported ${people(reply.data.imported)}.`);
    focusSoon(doneHeading);
  }

  function reset() {
    if (fileInput.current) fileInput.current.value = "";
    setFile(null);
    setPreview(null);
    setResult(null);
    setErrors({});
    setSource("");
    setDetail("");
    setAttest(false);
    setStatus("");
    focusSoon(fileInput);
  }

  const describe = (...parts: (string | false | null | undefined)[]) =>
    parts.filter(Boolean).join(" ") || undefined;

  if (result) {
    const skipped = ROW_CLASSES.filter((c) => c !== "new").reduce((sum, c) => sum + result.counts[c], 0);
    const raced = result.counts.new - result.imported;
    return (
      <div className="psb-imp">
        <p className="pbm-sr" role="status" aria-live="polite">
          {status}
        </p>
        <section className="psb-imp-step" aria-labelledby={ids.done}>
          <h2 className="psb-imp-h" id={ids.done} ref={doneHeading} tabIndex={-1}>
            {result.imported === 0 ? "Nobody was imported" : `Imported ${people(result.imported)}`}
          </h2>
          {skipped > 0 && (
            <p className="psb-imp-meta">
              {n(skipped)} {skipped === 1 ? "row was" : "rows were"} skipped: already on your list, blocked, not
              opted in, not an address, or listed twice.
            </p>
          )}
          {raced > 0 && (
            <p className="psb-imp-meta">
              {people(raced)} signed up or were blocked while the import ran, and were left as they are.
            </p>
          )}
          <div className="psb-imp-actions">
            <Link prefetch={false} href="/newsletters?tab=people" className="stg-button">
              See your people
            </Link>
            <button type="button" className="stg-button stg-button--secondary" onClick={reset}>
              Import another file
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="psb-imp">
      <p className="pbm-sr" role="status" aria-live="polite">
        {status}
      </p>

      <form
        className="psb-imp-step"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <h2 className="psb-imp-h">Your file</h2>
        <div className="stg-field">
          <label htmlFor={ids.file} className="stg-field-label">
            CSV or ZIP file
          </label>
          <input
            ref={fileInput}
            id={ids.file}
            type="file"
            accept=".csv,.tsv,.txt,.zip,text/csv,text/plain,text/tab-separated-values,application/zip"
            className="stg-input psb-imp-file"
            aria-invalid={errors.file ? true : undefined}
            aria-describedby={describe(errors.file && ids.fileError)}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setPreview(null);
              setErrors({});
              // The statement vouches for ONE file. Left ticked, choosing a
              // second file would carry the first one's consent over to it
              // (review, 28 Nov 2026).
              setAttest(false);
              setSource("");
            }}
          />
          {errors.file && (
            <p id={ids.fileError} className="stg-error psb-imp-error">
              {errors.file}
            </p>
          )}
        </div>
        <button type="submit" className="stg-button" disabled={busy !== null}>
          {busy === "check" ? "Checking…" : preview ? "Check again" : "Check the file"}
        </button>
      </form>

      {errors.form && <p className="stg-identity-warn psb-imp-step">{errors.form}</p>}

      {preview && (
        <section className="psb-imp-step" aria-labelledby={ids.found}>
          <h2 className="psb-imp-h" id={ids.found} ref={foundHeading} tabIndex={-1}>
            What we found
          </h2>
          <p className="psb-imp-meta">
            {n(preview.rowsInFile)} {preview.rowsInFile === 1 ? "row" : "rows"} in {preview.fileName}
          </p>
          <ul className="psb-imp-counts">
            {ROW_CLASSES.map((c) => (
              <li key={c} data-class={c}>
                <span className="psb-imp-count">{n(preview.counts[c])}</span>
                <span>{ROW_CLASS_LABEL[c]}</span>
              </li>
            ))}
          </ul>
          {preview.mapping.optInDate !== undefined && preview.counts.new > 0 && (
            <p className="psb-imp-meta">
              Sign-up dates read for {n(preview.newWithOptInDate)} of {people(preview.counts.new)}.
            </p>
          )}
          {preview.unterminatedQuote && (
            <p className="stg-identity-warn">
              The file ends partway through a quoted value. Check its last rows before importing.
            </p>
          )}

          {preview.samples.length > 0 && (
            <>
              <h3 className="psb-imp-h3">Examples</h3>
              <ul className="psb-imp-samples">
                {preview.samples.map((s) => (
                  <li key={`${s.class}-${s.row}`}>
                    <span className="psb-imp-sample-row">Row {n(s.row)}</span>
                    <span className="psb-imp-sample-email">{s.email || "No address"}</span>
                    {s.name && <span className="psb-imp-sample-name">{s.name}</span>}
                    <span className="psb-imp-sample-class">
                      {SHORT[s.class]}
                      {s.reason ? `: ${s.reason}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {/* Not disabled while a check runs: each change starts one, and on
              Windows an arrow key on a closed select fires change at once, so
              disabling would drop a keyboard user's focus on their first
              press. aria-busy says a new count is coming; checkSeq keeps a
              late reply from overwriting a newer one. */}
          <fieldset className="psb-imp-columns" disabled={busy === "import"} aria-busy={busy === "check"}>
            <legend className="psb-imp-h3">Columns</legend>
            {IMPORT_FIELDS.map((f) => {
              const selectId = `${id}-col-${f.id}`;
              const value = preview.mapping[f.id];
              return (
                <div className="stg-field" key={f.id}>
                  <label htmlFor={selectId} className="stg-field-label">
                    {f.label}
                  </label>
                  <select
                    id={selectId}
                    className="stg-input psb-imp-select"
                    value={value === undefined ? "" : String(value)}
                    onChange={(e) => changeColumn(f.id, e.target.value)}
                  >
                    {f.id === "email" ? (
                      value === undefined && (
                        <option value="" disabled>
                          Choose a column
                        </option>
                      )
                    ) : (
                      <option value="">Not in this file</option>
                    )}
                    {preview.headers.map((h, i) => (
                      <option key={i} value={String(i)}>
                        {preview.example[i] ? `${h} (${preview.example[i]})` : h}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </fieldset>

          <form className="psb-imp-confirm" noValidate onSubmit={confirm}>
            <h3 className="psb-imp-h3">Import</h3>
            <div className="stg-field">
              <label htmlFor={ids.source} className="stg-field-label">
                Where is this list from?
              </label>
              <select
                id={ids.source}
                className="stg-input psb-imp-select"
                value={source}
                aria-invalid={errors.source ? true : undefined}
                aria-describedby={describe(errors.source && ids.sourceError)}
                onChange={(e) => setSource(isImportSource(e.target.value) ? e.target.value : "")}
              >
                <option value="" disabled>
                  Choose one
                </option>
                {IMPORT_SOURCES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
              {errors.source && (
                <p id={ids.sourceError} className="stg-error psb-imp-error">
                  {errors.source}
                </p>
              )}
            </div>

            {source === "other" && (
              <div className="stg-field">
                <label htmlFor={ids.detail} className="stg-field-label">
                  Which tool or place?
                </label>
                <input
                  id={ids.detail}
                  type="text"
                  maxLength={80}
                  className="stg-input"
                  value={detail}
                  aria-invalid={errors.sourceDetail ? true : undefined}
                  aria-describedby={describe(errors.sourceDetail && ids.detailError)}
                  onChange={(e) => setDetail(e.target.value)}
                />
                {errors.sourceDetail && (
                  <p id={ids.detailError} className="stg-error psb-imp-error">
                    {errors.sourceDetail}
                  </p>
                )}
              </div>
            )}

            <div className="psb-imp-attest-field">
              <label className="psb-imp-attest" htmlFor={ids.attest}>
                <input
                  id={ids.attest}
                  type="checkbox"
                  checked={attest}
                  aria-invalid={errors.attest ? true : undefined}
                  aria-describedby={describe(errors.attest && ids.attestError)}
                  onChange={(e) => setAttest(e.target.checked)}
                />
                <span>{preview.attestation}</span>
              </label>
              {errors.attest && (
                <p id={ids.attestError} className="stg-error psb-imp-error">
                  {errors.attest}
                </p>
              )}
            </div>

            {preview.refusal && (
              <p id={ids.refusal} className="stg-identity-warn">
                {preview.refusal}
              </p>
            )}

            <div className="psb-imp-actions">
              <button
                type="submit"
                className="stg-button"
                disabled={busy !== null || preview.refusal !== null}
                aria-describedby={describe(preview.refusal && ids.refusal)}
              >
                {busy === "import" ? "Importing…" : `Import ${people(preview.counts.new)}`}
              </button>
              <button type="button" className="stg-button stg-button--secondary" onClick={reset}>
                Choose a different file
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
