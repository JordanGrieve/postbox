import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { resolveViewer } from "@/lib/viewer";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { recordOperatorAction } from "@/lib/operator-actions";
import { getWorkspaceEntitlement } from "@/lib/billing-query";
import { PUBLIC_CONTACT_EMAIL } from "@/lib/config";
import { analyseImport, runImport } from "@/lib/subscriber-import-store";
import {
  checkInFailedMessage,
  IMPORT_MAX_FILE_BYTES,
  isImportSource,
  type ImportResult,
} from "@/lib/subscriber-import";

/**
 * POST /api/subscribers/import  (authed, multipart/form-data)
 *
 *   file        the CSV, or the ZIP a tool exported it in (lib/zip.ts)
 *   step        "preview" (default) or "confirm"
 *   mapping     optional JSON {field: columnIndex} — the client's corrections
 *   On confirm also:
 *   fileSha256  from the preview; the file must not have changed
 *   source      an ImportSourceId; "other" needs sourceDetail
 *   attest      "yes" — the client vouches that everyone opted in
 *
 * Stateless between the two steps: nothing is stored after a preview. The
 * browser keeps the File and sends it again, and the confirm re-reads,
 * re-classifies and re-judges every limit from those bytes, so the server
 * enforces everything and the browser decides nothing.
 *
 * A route handler rather than a Server Action because Server Actions cap the
 * body at 1 MB unless next.config raises it for every action in the app; this
 * is the one endpoint that needs a few megabytes. Vercel's own ceiling is
 * 4.5 MB per request body, which IMPORT_MAX_FILE_BYTES stays under.
 *
 * Errors are JSON `{ error, field? }`; `field` names the input the message
 * belongs to, so the page can attach it there.
 */

/** Multipart framing and the small fields, on top of the file itself. */
const ENVELOPE_BYTES = 256 * 1024;
const MAX_SOURCE_DETAIL = 80;

function fail(error: string, status: number, field?: string) {
  return json(field ? { error, field } : { error }, { status });
}

export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const viewer = await resolveViewer();
  const workspace = viewer.workspace;
  if (!workspace) return fail("Select a client workspace first.", 400);

  // Refused before the body is read when the size is declared and too big.
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > IMPORT_MAX_FILE_BYTES + ENVELOPE_BYTES) {
    return fail("That file is larger than 4 MB. Split it, or email us and we will import it with you.", 413, "file");
  }

  // Every request, preview or confirm, reads and classifies a whole file.
  const checks = await rateLimitDurable(`subscriber-import-check:${workspace.id}`, {
    max: 30,
    windowMs: 10 * 60_000,
  });
  if (!checks.ok) return fail("Too many uploads. Try again in a few minutes.", 429);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("We could not read that upload. Choose the file again.", 400, "file");
  }

  const file = form.get("file");
  if (!(file instanceof Blob) || file.size === 0) {
    return fail("Choose a CSV or ZIP file to import.", 400, "file");
  }
  // Undeclared or chunked bodies are measured here instead.
  if (file.size > IMPORT_MAX_FILE_BYTES) {
    return fail("That file is larger than 4 MB. Split it, or email us and we will import it with you.", 413, "file");
  }
  const fileName = (file instanceof File && file.name ? file.name : "subscribers.csv").slice(0, 200);

  let mapping: unknown = null;
  const rawMapping = form.get("mapping");
  if (typeof rawMapping === "string" && rawMapping !== "") {
    try {
      mapping = JSON.parse(rawMapping);
    } catch {
      return fail("Those column choices do not fit this file. Choose them again.", 400);
    }
  }

  const entitlement = await getWorkspaceEntitlement(workspace.id);
  const asOperator = viewer.isAdmin;
  const now = new Date();
  const analysis = await analyseImport(
    {
      workspace: { id: workspace.id, name: workspace.name, plan: workspace.plan },
      trialEnded: entitlement?.blockedReason === "trial_expired",
      asOperator,
      contactEmail: PUBLIC_CONTACT_EMAIL,
      now,
    },
    { bytes: new Uint8Array(await file.arrayBuffer()), name: fileName },
    mapping,
  );
  if ("error" in analysis) return fail(analysis.error, 400, "file");
  const { preview, rows } = analysis;

  if (form.get("step") !== "confirm") return json(preview);

  // ── Confirm ──
  if (form.get("fileSha256") !== preview.fileSha256) {
    return fail("The file has changed since you checked it. Check it again before importing.", 409, "file");
  }
  const source = String(form.get("source") ?? "");
  if (!isImportSource(source)) {
    return fail("Choose where this list comes from.", 400, "source");
  }
  const detail = String(form.get("sourceDetail") ?? "").trim().slice(0, MAX_SOURCE_DETAIL);
  if (source === "other" && !detail) {
    return fail("Say where this list comes from.", 400, "sourceDetail");
  }
  if (form.get("attest") !== "yes") {
    return fail("Confirm that everyone in this file agreed to hear from you.", 400, "attest");
  }
  if (preview.refusal) return fail(preview.refusal, 422);

  const imports = await rateLimitDurable(`subscriber-import:${workspace.id}`, {
    max: 5,
    windowMs: 24 * 60 * 60_000,
  });
  if (!imports.ok) {
    return fail("That is five imports today, which is the most we allow. Try again tomorrow, or email us.", 429);
  }

  // An operator importing as the client is recorded first, or refused.
  const unrecorded = await recordOperatorAction(
    "operator_subscribers_imported",
    `Subscribers imported from ${preview.fileName}: ${preview.counts.new} new`,
  );
  if (unrecorded) return fail(unrecorded, 503);

  const result = await runImport({
    workspaceId: workspace.id,
    actorEmail: viewer.email,
    byOperator: asOperator,
    // For a ZIP, "export.zip / subscribed.csv": the file actually vouched for.
    fileName: preview.fileName,
    fileSha256: preview.fileSha256,
    source,
    sourceDetail: source === "other" ? detail : null,
    attestation: preview.attestation,
    rowsInFile: preview.rowsInFile,
    counts: preview.counts,
    rows,
    attestedAt: now,
  });

  // A check-in did not match. runImport has already taken back out anything
  // it added, so the client is told nothing changed. The reason, with both
  // numbers, is on the batch for the console; it is not shown to the client.
  if (!result.ok) return fail(checkInFailedMessage(PUBLIC_CONTACT_EMAIL), 500);

  return json({ imported: result.imported, counts: preview.counts } satisfies ImportResult);
}
