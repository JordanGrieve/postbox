import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  promoteStatement,
  promotedCountStatement,
  stageChunkStatement,
  stagedCountStatement,
  stopBatchStatement,
} from "../lib/subscriber-import-store";

/**
 * The import's write, read as SQL.
 *
 * There is no database in this suite, so each statement is rendered through
 * Drizzle's own Postgres dialect (no connection is opened) and its promises
 * are read off the text. Since 30 Nov 2026 an import is held, counted, moved
 * and counted again (runImport); tests/db/subscriber-import.test.ts runs the
 * whole thing against real tables.
 */

const dialect = new PgDialect();
const render = (s: Parameters<PgDialect["sqlToQuery"]>[0]) => {
  const q = dialect.sqlToQuery(s);
  return { q, text: q.sql.replace(/\s+/g, " ") };
};
const boundWorkspaces = (r: ReturnType<typeof render>) =>
  [...r.text.matchAll(/workspace_id = \$(\d+)/g)].map((m) => r.q.params[Number(m[1]) - 1]);

describe("holding the rows", () => {
  const r = render(
    stageChunkStatement({
      workspaceId: 3,
      batchId: 7,
      rows: [
        {
          email: "new@example.com",
          name: "New Person",
          consentAt: "2023-04-21T11:16:57.000Z",
          evidence: 'Imported from Mailchimp, file "x.csv".',
        },
        { email: "two@example.com", name: null, consentAt: "2026-11-28T10:31:00.000Z", evidence: "e" },
      ],
    }),
  );

  it("writes to the holding table and nowhere else", () => {
    expect(r.text).toContain("INSERT INTO subscriber_import_rows");
    expect(r.text).not.toMatch(/INTO subscribers\b/i);
    expect(r.text).not.toMatch(/UPDATE/i);
  });

  it("cannot count a person twice in one batch", () => {
    expect(r.text).toContain("ON CONFLICT (batch_id, email) DO NOTHING");
  });

  it("carries each row's address, name, consent date and evidence as parameters", () => {
    expect(r.q.params).toEqual(
      expect.arrayContaining([
        "new@example.com",
        "New Person",
        "2023-04-21T11:16:57.000Z",
        'Imported from Mailchimp, file "x.csv".',
        "two@example.com",
        null,
      ]),
    );
  });

  it("takes the batch and workspace from the batch row, scoped to this workspace", () => {
    expect(r.text).toContain("SELECT b.id, b.workspace_id, v.email");
    expect(r.text).toMatch(/JOIN subscriber_imports b ON b\.id = \$\d+ AND b\.workspace_id = \$\d+/);
    expect(new Set(boundWorkspaces(r))).toEqual(new Set([3]));
  });

  it("is counted back by batch AND workspace", () => {
    const c = render(stagedCountStatement({ workspaceId: 3, batchId: 7 }));
    expect(c.text).toMatch(/FROM subscriber_import_rows WHERE batch_id = \$\d+ AND workspace_id = \$\d+/);
    expect(new Set(boundWorkspaces(c))).toEqual(new Set([3]));
  });
});

describe("the move into subscribers", () => {
  const r = render(promoteStatement({ workspaceId: 3, batchId: 7, sourceTag: "mailchimp_import" }));
  const text = r.text;

  it("moves only what is held for this batch", () => {
    expect(text).toMatch(/FROM subscriber_import_rows r WHERE r\.batch_id = \$\d+ AND r\.workspace_id = \$\d+/);
  });

  it("is one statement: all of them or none", () => {
    // A single WITH … UPDATE: Postgres runs it as one transaction.
    expect(text.trim()).toMatch(/^WITH held AS/);
    expect(text.match(/;/g)).toBeNull();
  });

  it("never updates a subscriber: no resubscribe, no rename, no new consent", () => {
    expect(text).not.toMatch(/UPDATE subscribers/i);
    expect(text).toContain("ON CONFLICT (workspace_id, email) DO NOTHING");
  });

  it("skips anybody already a subscriber, in any capitalisation", () => {
    expect(text).toMatch(/LEFT JOIN subscribers s ON s\.workspace_id = \$\d+ AND lower\(btrim\(s\.email\)\) = v\.email/);
    expect(text).toContain("WHERE s.id IS NULL AND sup.id IS NULL");
  });

  it("skips anybody suppressed, checked at the moment of the write", () => {
    expect(text).toMatch(
      /LEFT JOIN suppressions sup ON sup\.workspace_id = \$\d+ AND lower\(btrim\(sup\.email\)\) = v\.email/,
    );
  });

  it("writes consent method import and links every row to its batch", () => {
    expect(text).toContain("'import', f.consent_at, f.consent_source, NULL, b.id");
    expect(text).toMatch(/JOIN subscriber_imports b ON b\.id = \$\d+ AND b\.workspace_id = \$\d+/);
  });

  it("will not move a batch that is finished or stopped", () => {
    expect(text).toContain("AND b.completed_at IS NULL AND b.failed_at IS NULL");
  });

  it("is scoped to the workspace everywhere it names a table", () => {
    const bound = boundWorkspaces(r);
    expect(bound.length).toBe(5);
    expect(new Set(bound)).toEqual(new Set([3]));
  });

  it("reports what it inserted, in the same statement", () => {
    expect(text).toContain("SET imported_count = (SELECT count(*)::int FROM ins)");
    expect(text).toContain("RETURNING (SELECT count(*)::int FROM ins) AS inserted");
    expect(r.q.params).toContain("mailchimp_import");
  });
});

describe("the count after the move", () => {
  const r = render(promotedCountStatement({ workspaceId: 3, batchId: 7 }));

  it("counts subscribers carrying the batch's id", () => {
    expect(r.text).toMatch(/FROM subscribers s WHERE s\.workspace_id = \$\d+ AND s\.import_batch_id = \$\d+\) AS linked/);
  });

  it("accounts for every held person as a subscriber or suppressed", () => {
    expect(r.text).toContain("AS accounted");
    expect(r.text).toMatch(/EXISTS \(SELECT 1 FROM subscribers s WHERE s\.workspace_id = \$\d+ AND lower\(btrim\(s\.email\)\) = r\.email\)/);
    expect(r.text).toMatch(/OR EXISTS \(SELECT 1 FROM suppressions sup WHERE sup\.workspace_id = \$\d+ AND lower\(btrim\(sup\.email\)\) = r\.email\)/);
    expect(new Set(boundWorkspaces(r))).toEqual(new Set([3]));
  });
});

describe("stopping a batch", () => {
  const r = render(stopBatchStatement({ workspaceId: 3, batchId: 7, reason: "move: reported 2 added, counted 1" }));

  it("deletes only the subscribers this batch added", () => {
    expect(r.text).toMatch(/DELETE FROM subscribers WHERE workspace_id = \$\d+ AND import_batch_id = \$\d+/);
  });

  it("marks the batch failed with the reason, in the same statement", () => {
    expect(r.text).toContain("SET imported_count = 0, completed_at = NULL, failed_at = now()");
    expect(r.q.params).toContain("move: reported 2 added, counted 1");
    expect(new Set(boundWorkspaces(r))).toEqual(new Set([3]));
  });

  it("leaves the held rows as the record of what was going to be written", () => {
    expect(r.text).not.toMatch(/subscriber_import_rows/);
  });
});

describe("the import sends nothing", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  for (const file of [
    "lib/subscriber-import.ts",
    "lib/subscriber-import-store.ts",
    "app/api/subscribers/import/route.ts",
  ]) {
    it(`${file} imports no mailer`, () => {
      // Every module specifier, including the ones on the last line of a
      // multi-line import.
      const specifiers = [...read(file).matchAll(/(?:from|import)\s+"([^"]+)"/g)].map((m) => m[1]);
      expect(specifiers.length, "found the imports").toBeGreaterThan(2);
      for (const s of specifiers) {
        expect(s).not.toMatch(/welcome|\/email$|deliver|campaign-send|subscribe-store/);
      }
    });
  }
});
