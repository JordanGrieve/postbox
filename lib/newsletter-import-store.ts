import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import {
  issueBatchAddsUp,
  type IssueBatchResult,
  type NewsletterImportSource,
  type NormalisedIssue,
  type IssueVerdict,
} from "./newsletter-import";

/**
 * Past newsletters into campaigns — the IO half of lib/newsletter-import.ts.
 *
 * ── COUNTED, LIKE THE SUBSCRIBER IMPORT ──
 * Jordan, 30 Nov 2026: count what was sent, write it, count it back, and
 * only let it stand if it all adds up. Here a batch is at most
 * ISSUES_PER_BATCH rows, so the write is ONE statement (all or none), and
 * the check is:
 *   - before: every issue is new, or already here from an earlier import;
 *     written + already here = issues sent.
 *   - after: every issue sent is now in campaigns for this workspace and
 *     source, counted back from the table.
 * A mismatch deletes what this batch wrote, by id, and reports it.
 *
 * ── NEVER SENT ──
 * Every row is status "imported", which no send path acts on
 * (isEditableStatus is draft|scheduled). created_at is the original send
 * date, so a back catalogue sorts into the rail's history under the
 * campaigns written here.
 */

export type IssueBatchOutcome =
  | ({ ok: true } & IssueBatchResult)
  | { ok: false; reason: string };

/**
 * The write. Exported so tests can render it and read what it promises.
 * Scoped to the workspace twice: the rows take their workspace from the
 * workspaces row, and the "already here" count is by workspace and source.
 */
export function insertIssuesStatement(input: {
  workspaceId: number;
  source: NewsletterImportSource;
  issues: readonly NormalisedIssue[];
}) {
  const values = input.issues.map(
    (i) =>
      sql`(${i.sourceId}::text, ${i.subject}::text, ${i.preheader}::text, ${i.body}::text, ${
        i.sentAt ? i.sentAt.toISOString() : null
      }::timestamptz)`,
  );
  return sql`
    WITH v(source_id, subject, preheader, body, sent_at) AS (
      VALUES ${sql.join(values, sql`, `)}
    ),
    ins AS (
      INSERT INTO campaigns (
        workspace_id, name, subject, preheader, template_key, body, status,
        sent_at, recipient_count, import_source, import_source_id, created_at, updated_at
      )
      SELECT
        w.id, v.subject, v.subject, v.preheader, 'journal', v.body, 'imported',
        v.sent_at, 0, ${input.source}::text, v.source_id, coalesce(v.sent_at, now()), now()
      FROM v
      JOIN workspaces w ON w.id = ${input.workspaceId}
      ON CONFLICT (workspace_id, import_source, import_source_id)
        WHERE import_source IS NOT NULL
        DO NOTHING
      RETURNING id
    )
    SELECT
      (SELECT count(*)::int FROM ins) AS inserted,
      (SELECT coalesce(array_agg(id), '{}') FROM ins) AS ids,
      (SELECT count(*)::int FROM campaigns c
        WHERE c.workspace_id = ${input.workspaceId}
          AND c.import_source = ${input.source}
          AND c.import_source_id IN (SELECT source_id FROM v)) AS already_here
  `;
}

/** The count back: how many of these issues campaigns now holds. */
export function countIssuesStatement(input: {
  workspaceId: number;
  source: NewsletterImportSource;
  sourceIds: readonly string[];
}) {
  return sql`
    SELECT count(*)::int AS present
    FROM campaigns c
    WHERE c.workspace_id = ${input.workspaceId}
      AND c.import_source = ${input.source}
      AND c.import_source_id IN (${sql.join(input.sourceIds.map((s) => sql`${s}`), sql`, `)})
  `;
}

/** Take a batch back out, by the ids it wrote. Only imported rows. */
export function removeIssuesStatement(input: { workspaceId: number; ids: readonly number[] }) {
  return sql`
    DELETE FROM campaigns
    WHERE workspace_id = ${input.workspaceId}
      AND status = 'imported'
      AND id IN (${sql.join(input.ids.map((id) => sql`${id}`), sql`, `)})
  `;
}

/**
 * Write one batch of verdicts and count it. `verdicts` is every issue the
 * browser sent, checked; skipped ones are counted, not written.
 */
export async function importIssueBatch(
  workspaceId: number,
  source: NewsletterImportSource,
  verdicts: readonly IssueVerdict[],
): Promise<IssueBatchOutcome> {
  const empty = verdicts.filter((v) => "skip" in v && v.skip === "empty").length;
  const invalid = verdicts.filter((v) => "skip" in v && v.skip === "invalid").length;

  // The same issue twice in one batch is one issue; the second counts as
  // already here.
  const seen = new Set<string>();
  const issues: NormalisedIssue[] = [];
  let repeated = 0;
  for (const v of verdicts) {
    if (!("ok" in v)) continue;
    if (seen.has(v.ok.sourceId)) {
      repeated++;
      continue;
    }
    seen.add(v.ok.sourceId);
    issues.push(v.ok);
  }
  if (issues.length === 0) {
    const result = { imported: 0, alreadyHere: repeated, empty, invalid };
    return issueBatchAddsUp(verdicts.length, result)
      ? { ok: true, ...result }
      : { ok: false, reason: `counted ${verdicts.length} sent, accounted for ${repeated + empty + invalid}` };
  }

  const res = await db.execute(insertIssuesStatement({ workspaceId, source, issues }));
  const row = res.rows[0] as { inserted: number; ids: number[] | string; already_here: number } | undefined;
  const inserted = Number(row?.inserted ?? -1);
  const ids = parseIds(row?.ids);
  const alreadyHere = Number(row?.already_here ?? -1);

  const undo = async (reason: string): Promise<IssueBatchOutcome> => {
    if (ids.length > 0) await db.execute(removeIssuesStatement({ workspaceId, ids }));
    console.error("[newsletter-import] batch from %s stopped: %s", source, reason);
    return { ok: false, reason };
  };

  // Before: each issue is either written now or was already here.
  if (inserted + alreadyHere !== issues.length || ids.length !== inserted) {
    return undo(`wrote ${inserted} and found ${alreadyHere} already here, for ${issues.length} sent`);
  }
  // After: counted back from the table.
  const back = await db.execute(countIssuesStatement({ workspaceId, source, sourceIds: issues.map((i) => i.sourceId) }));
  const present = Number((back.rows[0] as { present: number } | undefined)?.present ?? -1);
  if (present !== issues.length) {
    return undo(`counted ${present} back, for ${issues.length} sent`);
  }

  const result = { imported: inserted, alreadyHere: alreadyHere + repeated, empty, invalid };
  if (!issueBatchAddsUp(verdicts.length, result)) {
    return undo(`accounted for ${result.imported + result.alreadyHere + empty + invalid} of ${verdicts.length} sent`);
  }
  return { ok: true, ...result };
}

/** neon-http returns an int[] as an array, or as "{1,2,3}" from some paths. */
function parseIds(raw: unknown): number[] {
  if (Array.isArray(raw)) return raw.map(Number).filter(Number.isInteger);
  if (typeof raw === "string") {
    return raw
      .replace(/[{}]/g, "")
      .split(",")
      .filter(Boolean)
      .map(Number)
      .filter(Number.isInteger);
  }
  return [];
}
