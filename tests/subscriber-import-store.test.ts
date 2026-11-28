import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { importChunkStatement } from "../lib/subscriber-import-store";

/**
 * The import's write, read as SQL.
 *
 * There is no database in this suite, so the statement is rendered through
 * Drizzle's own Postgres dialect (no connection is opened) and its promises
 * are read off the text: scoped to the workspace, never touching an existing
 * subscriber, never adding a suppressed one, and counting itself onto its
 * batch in the same statement.
 */

const q = new PgDialect().sqlToQuery(
  importChunkStatement({
    workspaceId: 3,
    batchId: 7,
    sourceTag: "mailchimp_import",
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
const text = q.sql.replace(/\s+/g, " ");

describe("the chunk INSERT", () => {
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

  it("is scoped to the workspace everywhere it names a table", () => {
    // Every workspace predicate is bound to the same value: 3.
    const bound = [...text.matchAll(/workspace_id = \$(\d+)/g)].map((m) => q.params[Number(m[1]) - 1]);
    expect(bound.length).toBe(4);
    expect(new Set(bound)).toEqual(new Set([3]));
  });

  it("counts what it inserted onto the batch in the same statement", () => {
    expect(text).toContain("SET imported_count = imported_count + (SELECT count(*)::int FROM ins)");
    expect(text).toContain("RETURNING (SELECT count(*)::int FROM ins) AS inserted");
  });

  it("carries each row's address, name, consent date and evidence as parameters", () => {
    expect(q.params).toEqual(
      expect.arrayContaining([
        "new@example.com",
        "New Person",
        "2023-04-21T11:16:57.000Z",
        'Imported from Mailchimp, file "x.csv".',
        "two@example.com",
        null,
        "mailchimp_import",
      ]),
    );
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
