"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import LiveRegion from "@/components/LiveRegion";
import { listZip, type ZipEntry } from "@/lib/zip";
import { readZipEntryInBrowser } from "@/lib/zip-browser";
import {
  describeIssueImport,
  ISSUE_FILE_MAX,
  ISSUE_HTML_MAX,
  ISSUES_PER_BATCH,
  readHtmlIssue,
  readSubstackPosts,
  type IssueBatchResult,
  type IssueInput,
} from "@/lib/newsletter-import";

/**
 * Past newsletters, in the browser: open the export, send the issues a batch
 * at a time, add up what came back.
 *
 * The browser decides nothing about what is kept. It takes the issues out of
 * the file (a Substack ZIP is usually larger than one request may be) and
 * the server converts, validates and counts every batch
 * (app/api/campaigns/import). Mailchimp is read by the server from the key.
 *
 * Every issue sent is accounted for in the result: imported, already here,
 * no text, or unreadable. If a batch is refused, the run stops there and says
 * how far it got; batches already done stay done, and running it again adds
 * only what is missing.
 */

type Field = "substack" | "html" | "apiKey";
type MailchimpPageResult = IssueBatchResult & { total: number; nextOffset: number | null };
type Totals = IssueBatchResult & { sent: number };
type Run =
  | { kind: "idle" }
  | { kind: "working"; label: string; done: number; total: number | null }
  | { kind: "done"; label: string; totals: Totals }
  | { kind: "stopped"; label: string; totals: Totals; error: string; field: Field | null };

const ZERO: Totals = { sent: 0, imported: 0, alreadyHere: 0, empty: 0, invalid: 0 };
const add = (a: Totals, b: IssueBatchResult, sent: number): Totals => ({
  sent: a.sent + sent,
  imported: a.imported + b.imported,
  alreadyHere: a.alreadyHere + b.alreadyHere,
  empty: a.empty + b.empty,
  invalid: a.invalid + b.invalid,
});
const n = (x: number) => x.toLocaleString("en-GB");

type Reply<T> = { ok: true; data: T } | { ok: false; error: string; field: string | null };

async function postJson<T>(url: string, body: unknown): Promise<Reply<T>> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const err = (data ?? {}) as { error?: unknown; field?: unknown };
      return {
        ok: false,
        error: typeof err.error === "string" ? err.error : "Something went wrong. Try again.",
        field: typeof err.field === "string" ? err.field : null,
      };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, error: "We could not reach Postbox. Check your connection and try again.", field: null };
  }
}

/** Substack's export, opened here: every published post with its HTML. */
async function issuesFromSubstackZip(file: File): Promise<IssueInput[] | string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = listZip(bytes);
  if (!entries) return "We could not open that file. Choose the ZIP file Substack emailed you.";
  const byName = new Map<string, ZipEntry>(entries.map((e) => [e.name.replace(/^[^/]+\/(?=posts)/, ""), e]));
  const csvEntry = byName.get("posts.csv") ?? entries.find((e) => /(^|\/)posts\.csv$/.test(e.name));
  if (!csvEntry) return "That ZIP file has no posts.csv in it. Choose the export Substack emailed you.";
  const csv = await readZipEntryInBrowser(bytes, csvEntry, ISSUE_FILE_MAX);
  if ("error" in csv) {
    return csv.error === "unsupported"
      ? "This browser cannot open ZIP files. Try again in a current version of Chrome, Edge, Firefox or Safari."
      : "We could not read posts.csv in that ZIP file. Export again from Substack.";
  }
  const posts = readSubstackPosts(new TextDecoder().decode(csv));
  if (!posts) return "That posts.csv is not one we recognise. Choose the export Substack emailed you.";

  const issues: IssueInput[] = [];
  for (const p of posts) {
    const entry = byName.get(p.htmlPath) ?? entries.find((e) => e.name.endsWith(`/${p.htmlPath}`));
    let html = "";
    if (entry) {
      const raw = await readZipEntryInBrowser(bytes, entry, ISSUE_FILE_MAX);
      if (!("error" in raw)) html = new TextDecoder().decode(raw).slice(0, ISSUE_HTML_MAX);
    }
    // Sent even with no HTML: the server counts it as having no text, so the
    // client is told about it rather than it vanishing.
    issues.push({ sourceId: p.postId, title: p.title, subtitle: p.subtitle, sentAt: p.sentAt, html });
  }
  return issues;
}

async function issuesFromHtmlFiles(files: File[]): Promise<IssueInput[]> {
  const issues: IssueInput[] = [];
  for (const f of files) {
    const html = (await f.text()).slice(0, ISSUE_HTML_MAX);
    const { title, sentAt } = readHtmlIssue(f.name, html);
    // The file name identifies it, so uploading the same file again adds
    // nothing new.
    issues.push({ sourceId: f.name.slice(0, 200), title, sentAt, html });
  }
  return issues;
}

export default function IssuesImportFlow({ initial }: { initial?: Run } = {}) {
  const id = useId();
  const ids = {
    substack: `${id}-substack`,
    html: `${id}-html`,
    apiKey: `${id}-key`,
    error: `${id}-error`,
    result: `${id}-result`,
  };
  const resultRef = useRef<HTMLElement>(null);
  const [run, setRun] = useState<Run>(initial ?? { kind: "idle" });
  const [zip, setZip] = useState<File | null>(null);
  const [htmlFiles, setHtmlFiles] = useState<File[]>([]);
  const [apiKey, setApiKey] = useState("");
  const busy = run.kind === "working";
  const errorField = run.kind === "stopped" ? run.field : null;

  const finish = (next: Run) => {
    setRun(next);
    requestAnimationFrame(() => resultRef.current?.focus());
  };

  async function sendBatches(label: string, source: "substack" | "html", issues: IssueInput[]) {
    let totals = ZERO;
    setRun({ kind: "working", label, done: 0, total: issues.length });
    for (let i = 0; i < issues.length; i += ISSUES_PER_BATCH) {
      const batch = issues.slice(i, i + ISSUES_PER_BATCH);
      const reply = await postJson<IssueBatchResult>("/api/campaigns/import", { source, issues: batch });
      if (!reply.ok) {
        return finish({ kind: "stopped", label, totals, error: reply.error, field: null });
      }
      totals = add(totals, reply.data, batch.length);
      setRun({ kind: "working", label, done: totals.sent, total: issues.length });
    }
    finish({ kind: "done", label, totals });
  }

  async function importSubstack() {
    if (!zip) {
      return finish({ kind: "stopped", label: "Substack", totals: ZERO, error: "Choose the ZIP file Substack emailed you.", field: "substack" });
    }
    setRun({ kind: "working", label: "Substack", done: 0, total: null });
    const issues = await issuesFromSubstackZip(zip);
    if (typeof issues === "string") {
      return finish({ kind: "stopped", label: "Substack", totals: ZERO, error: issues, field: "substack" });
    }
    if (issues.length === 0) {
      return finish({ kind: "stopped", label: "Substack", totals: ZERO, error: "That export has no published posts in it.", field: "substack" });
    }
    await sendBatches("Substack", "substack", issues);
  }

  async function importHtml() {
    if (htmlFiles.length === 0) {
      return finish({ kind: "stopped", label: "HTML files", totals: ZERO, error: "Choose one or more HTML files.", field: "html" });
    }
    setRun({ kind: "working", label: "HTML files", done: 0, total: htmlFiles.length });
    await sendBatches("HTML files", "html", await issuesFromHtmlFiles(htmlFiles));
  }

  async function importMailchimp() {
    if (!apiKey.trim()) {
      return finish({ kind: "stopped", label: "Mailchimp", totals: ZERO, error: "Paste your Mailchimp API key.", field: "apiKey" });
    }
    let totals = ZERO;
    let offset: number | null = 0;
    let total: number | null = null;
    setRun({ kind: "working", label: "Mailchimp", done: 0, total: null });
    while (offset !== null) {
      const reply: Reply<MailchimpPageResult> = await postJson<MailchimpPageResult>("/api/campaigns/import/mailchimp", {
        apiKey: apiKey.trim(),
        offset,
      });
      if (!reply.ok) {
        return finish({
          kind: "stopped",
          label: "Mailchimp",
          totals,
          error: reply.error,
          field: reply.field === "apiKey" ? "apiKey" : null,
        });
      }
      const { total: t, nextOffset, ...counts }: MailchimpPageResult = reply.data;
      const sent = counts.imported + counts.alreadyHere + counts.empty + counts.invalid;
      totals = add(totals, counts, sent);
      total = t;
      offset = nextOffset;
      setRun({ kind: "working", label: "Mailchimp", done: totals.sent, total });
    }
    // The key is not kept in the page either once the run is over.
    setApiKey("");
    finish({ kind: "done", label: "Mailchimp", totals });
  }

  const status =
    run.kind === "working"
      ? run.total === null
        ? `Reading your ${run.label} newsletters…`
        : `${run.label}: ${n(run.done)} of ${n(run.total)} newsletters done…`
      : "";

  return (
    <div className="psb-imp">
      <LiveRegion as="p" className="psb-imp-meta">
        {status}
      </LiveRegion>

      {(run.kind === "done" || run.kind === "stopped") && (
        <section className="psb-imp-step" aria-labelledby={ids.result}>
          <h2 className="psb-imp-h" id={ids.result} ref={resultRef as React.Ref<HTMLHeadingElement>} tabIndex={-1}>
            {run.kind === "done" ? `${run.label}: finished` : `${run.label}: stopped`}
          </h2>
          {run.totals.sent > 0 && <p className="psb-imp-meta">{describeIssueImport(run.totals)}</p>}
          {run.kind === "done" && run.totals.imported > 0 && (
            <div className="psb-imp-actions">
              <Link prefetch={false} href="/newsletters" className="stg-button">
                See your newsletters
              </Link>
            </div>
          )}
        </section>
      )}

      <LiveRegion kind="alert" as="p" className="stg-error psb-imp-step" id={ids.error}>
        {run.kind === "stopped" ? run.error : null}
      </LiveRegion>

      <section className="psb-imp-step" aria-labelledby={`${ids.substack}-h`}>
        <h2 className="psb-imp-h" id={`${ids.substack}-h`}>
          From Substack
        </h2>
        <p className="psb-imp-meta">
          In Substack, go to Settings, then Exports, and create an export. Upload the ZIP file it emails you as it is.
        </p>
        <div className="stg-field">
          <label htmlFor={ids.substack} className="stg-field-label">
            Substack export (ZIP file)
          </label>
          <input
            id={ids.substack}
            type="file"
            accept=".zip,application/zip"
            className="stg-input psb-imp-file"
            disabled={busy}
            aria-invalid={errorField === "substack" ? true : undefined}
            aria-describedby={errorField === "substack" ? ids.error : undefined}
            onChange={(e) => setZip(e.target.files?.[0] ?? null)}
          />
        </div>
        <button type="button" className="stg-button" aria-disabled={busy} onClick={() => !busy && void importSubstack()}>
          Import from Substack
        </button>
      </section>

      <section className="psb-imp-step" aria-labelledby={`${ids.apiKey}-h`}>
        <h2 className="psb-imp-h" id={`${ids.apiKey}-h`}>
          From Mailchimp
        </h2>
        <p className="psb-imp-meta">
          In Mailchimp, open your profile, then Extras, then API keys, and create a key. We use it once to read your
          sent campaigns and do not keep it.
        </p>
        <div className="stg-field">
          <label htmlFor={ids.apiKey} className="stg-field-label">
            Mailchimp API key
          </label>
          <input
            id={ids.apiKey}
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="stg-input"
            value={apiKey}
            disabled={busy}
            aria-invalid={errorField === "apiKey" ? true : undefined}
            aria-describedby={errorField === "apiKey" ? ids.error : undefined}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </div>
        <button type="button" className="stg-button" aria-disabled={busy} onClick={() => !busy && void importMailchimp()}>
          Import from Mailchimp
        </button>
      </section>

      <section className="psb-imp-step" aria-labelledby={`${ids.html}-h`}>
        <h2 className="psb-imp-h" id={`${ids.html}-h`}>
          From Beehiiv, or HTML files
        </h2>
        <p className="psb-imp-meta">
          Beehiiv does not export the text of your posts. Open each post&apos;s analytics page, choose Download HTML,
          and upload the files here. Any newsletter saved as an HTML file works the same way.
        </p>
        <div className="stg-field">
          <label htmlFor={ids.html} className="stg-field-label">
            HTML files
          </label>
          <input
            id={ids.html}
            type="file"
            multiple
            accept=".html,.htm,text/html"
            className="stg-input psb-imp-file"
            disabled={busy}
            aria-invalid={errorField === "html" ? true : undefined}
            aria-describedby={errorField === "html" ? ids.error : undefined}
            onChange={(e) => setHtmlFiles(Array.from(e.target.files ?? []))}
          />
        </div>
        <button type="button" className="stg-button" aria-disabled={busy} onClick={() => !busy && void importHtml()}>
          {htmlFiles.length > 0 ? `Import ${n(htmlFiles.length)} ${htmlFiles.length === 1 ? "file" : "files"}` : "Import HTML files"}
        </button>
      </section>
    </div>
  );
}
