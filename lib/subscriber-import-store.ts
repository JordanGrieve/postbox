import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  subscriberImportRows,
  subscriberImports,
  subscribers,
  suppressions,
  workspaces,
  type PlanState,
} from "@/db/schema";
import { normaliseEmail } from "./newsletter";
import { looksLikeZip } from "./csv";
import { listZip } from "./zip";
import { readZipEntry } from "./zip-inflate";
import {
  attestationText,
  chooseZipEntry,
  classifyRows,
  IMPORT_MAX_UNZIPPED_BYTES,
  guessSource,
  importConsentEvidence,
  importRefusal,
  importSourceLabel,
  importSourceTag,
  mappingFor,
  parseMapping,
  readImportTable,
  promotionCheckIn,
  sampleRows,
  stagingCheckIn,
  TABLE_ERROR_MESSAGE,
  type ClassifiedRow,
  type ImportCounts,
  type ImportPreview,
  type ImportSourceId,
  zipErrorMessage,
} from "./subscriber-import";

/**
 * Subscriber import — the IO half. lib/subscriber-import.ts decides; this
 * reads what it needs to decide and then writes.
 *
 * ── NO WELCOME EMAIL, NO MAIL OF ANY KIND ──
 * This module imports nothing that sends. The welcome email is for somebody
 * who just signed up and is waiting for it; an imported subscriber signed up
 * somewhere else, possibly years ago, and a surprise "welcome" from a name
 * they do not recognise is how a migrated list earns its first complaints.
 * tests/subscriber-import-store.test.ts pins the absence.
 *
 * ── TENANCY ──
 * The workspace id comes from the route's activeWorkspace(), never from the
 * request, and is inside every statement here.
 */

/** Confirmed subscribers held now — the number the plan limits count. */
export async function subscribedCount(workspaceId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(subscribers)
    .where(and(eq(subscribers.workspaceId, workspaceId), eq(subscribers.status, "subscribed")));
  return row?.n ?? 0;
}

/**
 * People the client imported themselves in the last 24 hours — what the beta
 * cap (SELF_SERVE_IMPORT_MAX) counts alongside the file in hand. Operators'
 * imports are left out: they are not held to the cap.
 */
export async function selfServeImportedToday(workspaceId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`coalesce(sum(${subscriberImports.importedCount}), 0)::int` })
    .from(subscriberImports)
    .where(
      and(
        eq(subscriberImports.workspaceId, workspaceId),
        eq(subscriberImports.byOperator, false),
        sql`${subscriberImports.createdAt} > now() - interval '24 hours'`,
      ),
    );
  return row?.n ?? 0;
}

/**
 * Every address this workspace already holds, and every one it has blocked,
 * normalised the way the file's addresses are.
 *
 * Whole-workspace reads rather than an IN list of the file's addresses: the
 * plan caps a workspace at 10,000 subscribers, so this is two bounded reads
 * instead of ten chunked ones, and it is the same shape campaign-send's
 * audience read already has. lower(btrim()) on both, as every suppression
 * match does: one that misses on capitalisation is a send to somebody who
 * asked us not to.
 */
async function knownAddresses(
  workspaceId: number,
): Promise<{ existing: Set<string>; suppressed: Set<string> }> {
  const [held, blocked] = await Promise.all([
    db
      .select({ email: subscribers.email })
      .from(subscribers)
      .where(eq(subscribers.workspaceId, workspaceId)),
    db
      .select({ email: suppressions.email })
      .from(suppressions)
      .where(eq(suppressions.workspaceId, workspaceId)),
  ]);
  return {
    existing: new Set(held.map((r) => normaliseEmail(r.email))),
    suppressed: new Set(blocked.map((r) => normaliseEmail(r.email))),
  };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // A fresh ArrayBuffer: digest() will not take a view onto a shared buffer.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The table to read from an upload: the upload itself, or, when it is a ZIP
 * export, the one file in it that holds the subscribed people
 * (chooseZipEntry). The name then names both, "export.zip / subscribed.csv",
 * so the batch record says which file in the archive was vouched for.
 *
 * The hash stays the hash of the UPLOAD: the bytes the client chose, which
 * the browser sends again on confirm.
 */
function unpackUpload(file: {
  bytes: Uint8Array;
  name: string;
}): { bytes: Uint8Array; name: string } | { error: string } {
  if (!looksLikeZip(file.bytes)) return file;
  const entries = listZip(file.bytes);
  if (!entries) return { error: zipErrorMessage("zip_unreadable") };
  const pick = chooseZipEntry(entries.map((e) => e.name));
  if ("error" in pick) return { error: zipErrorMessage(pick.error, pick.files) };
  const entry = entries.find((e) => e.name === pick.name)!;
  const bytes = readZipEntry(file.bytes, entry, IMPORT_MAX_UNZIPPED_BYTES);
  if ("error" in bytes) {
    return { error: zipErrorMessage(bytes.error === "too_large" ? "zip_too_large" : "zip_unreadable") };
  }
  const inner = pick.name.slice(pick.name.lastIndexOf("/") + 1);
  return { bytes, name: `${file.name} / ${inner}`.slice(0, 200) };
}

export type ImportContext = {
  workspace: { id: number; name: string; plan: PlanState };
  /** From the workspace's entitlement: a trial whose time has run out. */
  trialEnded: boolean;
  asOperator: boolean;
  contactEmail: string;
  now: Date;
};

export type Analysis =
  | { error: string }
  | { preview: ImportPreview; rows: ClassifiedRow[] };

/** The two reads an analysis needs. Injected so a test can stand them in. */
export type AnalyseDeps = {
  knownAddresses: typeof knownAddresses;
  subscribedCount: typeof subscribedCount;
  selfServeImportedToday: typeof selfServeImportedToday;
};

/**
 * Read, classify and judge one uploaded file. Writes nothing.
 *
 * The preview and the confirm both come through here, so the counts the
 * client approved and the rows that are written are produced by one piece of
 * code from the same bytes — and the limits are judged against counts read
 * at that moment, not against anything the browser says.
 */
export async function analyseImport(
  ctx: ImportContext,
  file: { bytes: Uint8Array; name: string },
  /** The browser's column choice, unparsed. Null to use the detected one. */
  mappingInput: unknown,
  deps: AnalyseDeps = { knownAddresses, subscribedCount, selfServeImportedToday },
): Promise<Analysis> {
  const unpacked = unpackUpload(file);
  if ("error" in unpacked) return unpacked;
  const table = readImportTable(unpacked.bytes);
  if ("error" in table) return { error: TABLE_ERROR_MESSAGE[table.error] };

  let mapping = mappingFor(table);
  if (mappingInput !== null) {
    const chosen = parseMapping(mappingInput, table.headers.length);
    if (!chosen) return { error: "Those column choices do not fit this file. Choose them again." };
    mapping = chosen;
  }

  const [known, subscribedNow, importedToday, fileSha256] = await Promise.all([
    deps.knownAddresses(ctx.workspace.id),
    deps.subscribedCount(ctx.workspace.id),
    // An operator is not held to the beta cap, so their count is not read.
    ctx.asOperator ? 0 : deps.selfServeImportedToday(ctx.workspace.id),
    sha256Hex(file.bytes),
  ]);
  const { rows, counts } = classifyRows(table, mapping, { ...known, now: ctx.now });

  const refusal =
    mapping.email === undefined
      ? TABLE_ERROR_MESSAGE.no_email_column
      : importRefusal({
          plan: ctx.workspace.plan,
          trialEnded: ctx.trialEnded,
          subscribedNow,
          newCount: counts.new,
          selfServeImportedToday: importedToday,
          asOperator: ctx.asOperator,
          contactEmail: ctx.contactEmail,
        });

  const preview: ImportPreview = {
    fileName: unpacked.name,
    fileSha256,
    encoding: table.encoding,
    delimiter: table.delimiter,
    hasHeader: table.hasHeader,
    headers: table.headers,
    example: table.headers.map((_, i) => (table.rows[0]?.[i] ?? "").trim().slice(0, 60)),
    mapping,
    detectedSource: table.hasHeader ? guessSource(table.headers) : null,
    rowsInFile: table.rows.length,
    counts,
    samples: sampleRows(rows).map((r) => ({
      class: r.class,
      row: r.row,
      email: r.email,
      name: r.name,
      reason: r.reason,
    })),
    newWithOptInDate: rows.filter((r) => r.class === "new" && r.optInAt !== null).length,
    unterminatedQuote: table.unterminatedQuote,
    refusal,
    attestation: attestationText(ctx.workspace.name),
  };
  return { preview, rows };
}

/** Rows per staging INSERT. Four parameters each; far from Postgres' limit. */
const CHUNK = 500;

export type ImportChunkRow = {
  email: string;
  name: string | null;
  /** ISO timestamp: the file's opt-in date, or the attestation. */
  consentAt: string;
  evidence: string;
};

/**
 * One chunk into the HOLDING table, subscriber_import_rows. Nothing here
 * touches subscribers. ON CONFLICT on (batch, email) so a chunk sent twice
 * cannot make the count come out high and pass a check it should fail. The
 * batch and workspace come from the batch row, so rows cannot be held
 * against another workspace's batch.
 */
export function stageChunkStatement(input: {
  workspaceId: number;
  batchId: number;
  rows: readonly ImportChunkRow[];
}) {
  const values = input.rows.map(
    (r) => sql`(${r.email}::text, ${r.name}::text, ${r.consentAt}::timestamptz, ${r.evidence}::text)`,
  );
  return sql`
    INSERT INTO subscriber_import_rows (batch_id, workspace_id, email, name, consent_at, consent_source)
    SELECT b.id, b.workspace_id, v.email, v.name, v.consent_at, v.consent_source
    FROM (VALUES ${sql.join(values, sql`, `)}) AS v(email, name, consent_at, consent_source)
    JOIN subscriber_imports b
      ON b.id = ${input.batchId} AND b.workspace_id = ${input.workspaceId}
    ON CONFLICT (batch_id, email) DO NOTHING
  `;
}

/** Check-in 1's count: what the holding table holds for this batch. */
export function stagedCountStatement(input: { workspaceId: number; batchId: number }) {
  return sql`
    SELECT count(*)::int AS staged
    FROM subscriber_import_rows
    WHERE batch_id = ${input.batchId} AND workspace_id = ${input.workspaceId}
  `;
}

/**
 * The move: every held person into subscribers, in ONE statement, so it is
 * all of them or none of them. Exported so tests can render it and read what
 * it promises.
 *
 * The anti-joins are the import's guarantees, enforced against the tables at
 * the moment of the write rather than against the analysis a few seconds
 * earlier: nobody suppressed, nobody already a subscriber in any
 * capitalisation, and ON CONFLICT DO NOTHING for the exact-match race. There
 * is no UPDATE of subscribers anywhere in it, which is the whole of "an
 * import never resubscribes, renames or re-consents anybody".
 *
 * It only moves a batch that is neither finished nor failed, so a retry of a
 * stopped batch cannot slip its rows in after the fact.
 */
export function promoteStatement(input: { workspaceId: number; batchId: number; sourceTag: string }) {
  return sql`
    WITH held AS (
      SELECT r.email, r.name, r.consent_at, r.consent_source
      FROM subscriber_import_rows r
      WHERE r.batch_id = ${input.batchId} AND r.workspace_id = ${input.workspaceId}
    ),
    fresh AS (
      SELECT v.email, v.name, v.consent_at, v.consent_source
      FROM held v
      LEFT JOIN subscribers s
        ON s.workspace_id = ${input.workspaceId}
       AND lower(btrim(s.email)) = v.email
      LEFT JOIN suppressions sup
        ON sup.workspace_id = ${input.workspaceId}
       AND lower(btrim(sup.email)) = v.email
      WHERE s.id IS NULL AND sup.id IS NULL
    ),
    ins AS (
      INSERT INTO subscribers (
        workspace_id, email, name, status, subscribed_at, source,
        consent_method, consent_at, consent_source, consent_ip, import_batch_id
      )
      SELECT
        b.workspace_id, f.email, f.name, 'subscribed', now(), ${input.sourceTag}::text,
        'import', f.consent_at, f.consent_source, NULL, b.id
      FROM fresh f
      JOIN subscriber_imports b
        ON b.id = ${input.batchId} AND b.workspace_id = ${input.workspaceId}
       AND b.completed_at IS NULL AND b.failed_at IS NULL
      ON CONFLICT (workspace_id, email) DO NOTHING
      RETURNING id
    )
    UPDATE subscriber_imports
    SET imported_count = (SELECT count(*)::int FROM ins)
    WHERE id = ${input.batchId} AND workspace_id = ${input.workspaceId}
    RETURNING (SELECT count(*)::int FROM ins) AS inserted
  `;
}

/**
 * Check-in 2's counts, read back from the tables after the move:
 * subscribers carrying this batch's id, and held people who are now either a
 * subscriber or suppressed (see promotionCheckIn).
 */
export function promotedCountStatement(input: { workspaceId: number; batchId: number }) {
  return sql`
    SELECT
      (SELECT count(*)::int FROM subscribers s
        WHERE s.workspace_id = ${input.workspaceId} AND s.import_batch_id = ${input.batchId}) AS linked,
      (SELECT count(*)::int FROM subscriber_import_rows r
        WHERE r.batch_id = ${input.batchId} AND r.workspace_id = ${input.workspaceId}
          AND (
            EXISTS (SELECT 1 FROM subscribers s
              WHERE s.workspace_id = ${input.workspaceId} AND lower(btrim(s.email)) = r.email)
            OR EXISTS (SELECT 1 FROM suppressions sup
              WHERE sup.workspace_id = ${input.workspaceId} AND lower(btrim(sup.email)) = r.email)
          )) AS accounted
  `;
}

/**
 * Stop a batch: take back out of subscribers everything it added, and say
 * why on the batch. One statement, so the batch never reads failed with its
 * people still in.
 *
 * Only rows carrying this batch's id are deleted, and an import never touches
 * an existing subscriber, so this removes exactly what the batch added and
 * nobody who was there before. The held rows stay, as the record of what was
 * going to be written.
 */
export function stopBatchStatement(input: { workspaceId: number; batchId: number; reason: string }) {
  return sql`
    WITH gone AS (
      DELETE FROM subscribers
      WHERE workspace_id = ${input.workspaceId} AND import_batch_id = ${input.batchId}
      RETURNING id
    )
    UPDATE subscriber_imports
    SET imported_count = 0, completed_at = NULL, failed_at = now(),
        failure_reason = ${input.reason.slice(0, 300)}
    WHERE id = ${input.batchId} AND workspace_id = ${input.workspaceId}
    RETURNING (SELECT count(*)::int FROM gone) AS removed
  `;
}

export type RunImportResult =
  | { ok: true; batchId: number; imported: number }
  | { ok: false; batchId: number; reason: string };

/**
 * Write an import that analyseImport has just approved.
 *
 * ── HOLD, COUNT, MOVE, COUNT ──
 * 1. The batch row, so every row can point at it and an import that dies
 *    part-way still says it was attempted.
 * 2. The new people into the holding table, subscriber_import_rows.
 * 3. Check-in 1: count the holding table back against what the preview
 *    approved. A mismatch stops here, and subscribers was never touched.
 * 4. The move into subscribers, in one statement.
 * 5. Check-in 2: count subscribers back. A mismatch takes the batch's rows
 *    back out (stopBatchStatement), so a stopped import leaves nothing.
 * 6. Only then is the batch marked complete, and the held rows deleted.
 *
 * A database error at any step after the move also takes the batch back out
 * before it is rethrown. One before the move leaves subscribers as it was.
 */
export async function runImport(input: {
  workspaceId: number;
  actorEmail: string;
  byOperator: boolean;
  fileName: string;
  fileSha256: string;
  source: ImportSourceId;
  sourceDetail: string | null;
  attestation: string;
  rowsInFile: number;
  counts: ImportCounts;
  rows: readonly ClassifiedRow[];
  attestedAt: Date;
}): Promise<RunImportResult> {
  const [batch] = await db
    .insert(subscriberImports)
    .values({
      workspaceId: input.workspaceId,
      actorEmail: input.actorEmail,
      byOperator: input.byOperator,
      fileName: input.fileName.slice(0, 200),
      fileSha256: input.fileSha256,
      sourceTool: input.source,
      sourceDetail: input.sourceDetail,
      attestation: input.attestation,
      rowsInFile: input.rowsInFile,
      newCount: input.counts.new,
      existingCount: input.counts.existing,
      suppressedCount: input.counts.suppressed,
      optedOutCount: input.counts.source_opted_out,
      invalidCount: input.counts.invalid,
      duplicateCount: input.counts.duplicate,
      createdAt: input.attestedAt,
    })
    .returning({ id: subscriberImports.id });
  const ids = { workspaceId: input.workspaceId, batchId: batch.id };

  const stop = async (reason: string): Promise<RunImportResult> => {
    await db.execute(stopBatchStatement({ ...ids, reason }));
    console.error("[subscriber-import] batch %d stopped: %s", batch.id, reason);
    return { ok: false, batchId: batch.id, reason };
  };

  const label =
    input.source === "other" && input.sourceDetail
      ? input.sourceDetail
      : importSourceLabel(input.source);
  const fresh = input.rows.filter((r) => r.class === "new");

  // ── 2. Hold ──
  for (let i = 0; i < fresh.length; i += CHUNK) {
    const rows = fresh.slice(i, i + CHUNK).map((r) => ({
      email: r.email,
      name: r.name,
      // The file's opt-in date when it had a readable one; otherwise the
      // attestation, which is the batch's own created_at. The evidence
      // string says which of the two this is.
      consentAt: (r.optInAt ?? input.attestedAt).toISOString(),
      evidence: importConsentEvidence({
        sourceLabel: label,
        fileName: input.fileName,
        attestedBy: input.actorEmail,
        attestedAt: input.attestedAt,
        optInRaw: r.optInRaw,
        optInAt: r.optInAt,
      }),
    }));
    await db.execute(stageChunkStatement({ ...ids, rows }));
  }

  // ── 3. Check-in 1 ──
  const stagedRes = await db.execute(stagedCountStatement(ids));
  const staged = Number((stagedRes.rows[0] as { staged: number } | undefined)?.staged ?? -1);
  const first = stagingCheckIn({ approved: input.counts.new, toStage: fresh.length, staged });
  if (!first.ok) return stop(first.reason);
  await db
    .update(subscriberImports)
    .set({ stagedCount: staged })
    .where(and(eq(subscriberImports.id, batch.id), eq(subscriberImports.workspaceId, input.workspaceId)));

  // ── 4. Move ──
  const moved = await db.execute(promoteStatement({ ...ids, sourceTag: importSourceTag(input.source) }));
  const inserted = Number((moved.rows[0] as { inserted: number } | undefined)?.inserted ?? -1);

  try {
    // ── 5. Check-in 2 ──
    const countRes = await db.execute(promotedCountStatement(ids));
    const counted = countRes.rows[0] as { linked: number; accounted: number } | undefined;
    const second = promotionCheckIn({
      staged,
      inserted,
      linked: Number(counted?.linked ?? -1),
      accounted: Number(counted?.accounted ?? -1),
    });
    if (!second.ok) return stop(second.reason);

    // ── 6. Finish ──
    await db
      .update(subscriberImports)
      .set({ completedAt: new Date() })
      .where(and(eq(subscriberImports.id, batch.id), eq(subscriberImports.workspaceId, input.workspaceId)));
  } catch (err) {
    // The move happened and the check did not finish: take it back out, so
    // nothing unverified is left in subscribers.
    await stop(`check-in did not finish: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }

  // The holding rows have done their job. A failure here leaves them for
  // the daily health job to delete; the import itself stands.
  await db
    .delete(subscriberImportRows)
    .where(and(eq(subscriberImportRows.batchId, batch.id), eq(subscriberImportRows.workspaceId, input.workspaceId)))
    .catch((err: unknown) => console.error("[subscriber-import] held rows not cleared for batch %d", batch.id, err));

  return { ok: true, batchId: batch.id, imported: inserted };
}

/** How long a stopped batch's held rows are kept for an operator to look at. */
export const STAGING_RETENTION_DAYS = 30;

/** Delete held rows older than STAGING_RETENTION_DAYS. Run by the daily health job. */
export async function pruneStagedImportRows(): Promise<number> {
  const gone = await db
    .delete(subscriberImportRows)
    .where(sql`${subscriberImportRows.createdAt} < now() - make_interval(days => ${STAGING_RETENTION_DAYS})`)
    .returning({ id: subscriberImportRows.id });
  return gone.length;
}

export type SubscriberImportRow = {
  id: number;
  workspaceId: number;
  workspaceName: string | null;
  actorEmail: string;
  byOperator: boolean;
  fileName: string;
  sourceTool: string;
  sourceDetail: string | null;
  rowsInFile: number;
  newCount: number;
  importedCount: number;
  skipped: number;
  createdAt: Date;
  completedAt: Date | null;
  /** A check-in stopped it; nothing from it is in subscribers. */
  failedAt: Date | null;
  failureReason: string | null;
};

/**
 * The newest imports across every workspace, for the operator console.
 * Callers must have passed requireAdmin(): this reads every tenant.
 */
export async function recentSubscriberImports(limit = 25): Promise<SubscriberImportRow[]> {
  const rows = await db
    .select({
      id: subscriberImports.id,
      workspaceId: subscriberImports.workspaceId,
      workspaceName: workspaces.name,
      actorEmail: subscriberImports.actorEmail,
      byOperator: subscriberImports.byOperator,
      fileName: subscriberImports.fileName,
      sourceTool: subscriberImports.sourceTool,
      sourceDetail: subscriberImports.sourceDetail,
      rowsInFile: subscriberImports.rowsInFile,
      newCount: subscriberImports.newCount,
      importedCount: subscriberImports.importedCount,
      existingCount: subscriberImports.existingCount,
      suppressedCount: subscriberImports.suppressedCount,
      optedOutCount: subscriberImports.optedOutCount,
      invalidCount: subscriberImports.invalidCount,
      duplicateCount: subscriberImports.duplicateCount,
      createdAt: subscriberImports.createdAt,
      completedAt: subscriberImports.completedAt,
      failedAt: subscriberImports.failedAt,
      failureReason: subscriberImports.failureReason,
    })
    .from(subscriberImports)
    .leftJoin(workspaces, eq(workspaces.id, subscriberImports.workspaceId))
    .orderBy(desc(subscriberImports.createdAt), desc(subscriberImports.id))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspaceId,
    workspaceName: r.workspaceName,
    actorEmail: r.actorEmail,
    byOperator: r.byOperator,
    fileName: r.fileName,
    sourceTool: r.sourceTool,
    sourceDetail: r.sourceDetail,
    rowsInFile: r.rowsInFile,
    newCount: r.newCount,
    importedCount: r.importedCount,
    skipped:
      r.existingCount + r.suppressedCount + r.optedOutCount + r.invalidCount + r.duplicateCount,
    createdAt: r.createdAt,
    completedAt: r.completedAt,
    failedAt: r.failedAt,
    failureReason: r.failureReason,
  }));
}
