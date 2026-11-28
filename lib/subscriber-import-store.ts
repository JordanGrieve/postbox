import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { subscriberImports, subscribers, suppressions, workspaces, type PlanState } from "@/db/schema";
import { normaliseEmail } from "./newsletter";
import {
  attestationText,
  classifyRows,
  guessSource,
  importConsentEvidence,
  importRefusal,
  importSourceLabel,
  importSourceTag,
  mappingFor,
  parseMapping,
  readImportTable,
  sampleRows,
  TABLE_ERROR_MESSAGE,
  type ClassifiedRow,
  type ImportCounts,
  type ImportPreview,
  type ImportSourceId,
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
  const table = readImportTable(file.bytes);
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
    fileName: file.name,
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

/** Rows per INSERT. Four parameters each; far from Postgres' limit. */
const CHUNK = 500;

export type ImportChunkRow = {
  email: string;
  name: string | null;
  /** ISO timestamp: the file's opt-in date, or the attestation. */
  consentAt: string;
  evidence: string;
};

/**
 * One chunk's statement: insert these people AND count them onto the batch.
 * Exported so tests can render it and read what it promises.
 *
 * The anti-joins are the import's guarantees, enforced against the tables at
 * the moment of the write rather than against the analysis a few seconds
 * earlier: nobody suppressed, nobody already a subscriber in any
 * capitalisation, and ON CONFLICT DO NOTHING for the exact-match race. There
 * is no UPDATE of subscribers anywhere in it, which is the whole of "an
 * import never resubscribes, renames or re-consents anybody".
 */
export function importChunkStatement(input: {
  workspaceId: number;
  batchId: number;
  sourceTag: string;
  rows: readonly ImportChunkRow[];
}) {
  const values = input.rows.map(
    (r) => sql`(${r.email}::text, ${r.name}::text, ${r.consentAt}::timestamptz, ${r.evidence}::text)`,
  );
  return sql`
    WITH v(email, name, consent_at, consent_source) AS (
      VALUES ${sql.join(values, sql`, `)}
    ),
    fresh AS (
      SELECT v.email, v.name, v.consent_at, v.consent_source
      FROM v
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
      ON CONFLICT (workspace_id, email) DO NOTHING
      RETURNING id
    )
    UPDATE subscriber_imports
    SET imported_count = imported_count + (SELECT count(*)::int FROM ins)
    WHERE id = ${input.batchId} AND workspace_id = ${input.workspaceId}
    RETURNING (SELECT count(*)::int FROM ins) AS inserted
  `;
}

/**
 * Write an import that analyseImport has just approved.
 *
 * ── ORDER ──
 * The batch row first, so every subscriber can point at it and so an import
 * that dies part-way still says it was attempted (completedAt stays null).
 * Then the new people in chunks, each one statement that inserts AND counts
 * itself onto the batch, so importedCount cannot disagree with the rows.
 *
 * ── RE-CHECKED IN THE INSERT ──
 * Between the analysis and this write a person can unsubscribe, bounce, or
 * sign up through the form. So the INSERT re-asserts, against the tables and
 * not against the analysis: not suppressed, not already a subscriber in any
 * capitalisation, and ON CONFLICT DO NOTHING for the exact-match race. An
 * existing row is never updated, which is the whole of "never resubscribe
 * somebody who unsubscribed in Postbox".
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
}): Promise<{ batchId: number; imported: number }> {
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

  const label =
    input.source === "other" && input.sourceDetail
      ? input.sourceDetail
      : importSourceLabel(input.source);
  const tag = importSourceTag(input.source);
  const fresh = input.rows.filter((r) => r.class === "new");

  let imported = 0;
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
    const res = await db.execute(
      importChunkStatement({ workspaceId: input.workspaceId, batchId: batch.id, sourceTag: tag, rows }),
    );
    const row = res.rows[0] as { inserted: number } | undefined;
    imported += Number(row?.inserted ?? 0);
  }

  await db
    .update(subscriberImports)
    .set({ completedAt: new Date() })
    .where(and(eq(subscriberImports.id, batch.id), eq(subscriberImports.workspaceId, input.workspaceId)));

  return { batchId: batch.id, imported };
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
  }));
}
