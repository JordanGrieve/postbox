import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  countIssuesStatement,
  insertIssuesStatement,
  removeIssuesStatement,
} from "../lib/newsletter-import-store";
import { DEFAULT_TEMPLATE_KEY } from "../lib/newsletter";

/**
 * Past newsletters' write, read as SQL (no connection is opened).
 * tests/db/newsletter-import.test.ts runs it against real tables.
 */

const dialect = new PgDialect();
const render = (s: Parameters<PgDialect["sqlToQuery"]>[0]) => {
  const q = dialect.sqlToQuery(s);
  return { q, text: q.sql.replace(/\s+/g, " ") };
};
const boundWorkspaces = (r: ReturnType<typeof render>) =>
  [...r.text.matchAll(/(?:workspace_id|w\.id) = \$(\d+)/g)].map((m) => r.q.params[Number(m[1]) - 1]);

describe("the insert", () => {
  const r = render(
    insertIssuesStatement({
      workspaceId: 3,
      source: "substack",
      issues: [
        { sourceId: "101.first", subject: "First", preheader: null, body: "Hello.", sentAt: new Date("2023-01-03T09:05:00Z") },
        { sourceId: "102.second", subject: "Second", preheader: "Sub", body: "Hi.", sentAt: null },
      ],
    }),
  );

  it("writes every row as imported: a status no send path acts on", () => {
    // In the default look, spelled as a literal in the SQL; this holds the
    // literal to DEFAULT_TEMPLATE_KEY so the two cannot drift.
    expect(r.text).toContain(`'${DEFAULT_TEMPLATE_KEY}', v.body, 'imported'`);
    expect(r.text).not.toMatch(/'draft'|'scheduled'/);
  });

  it("is one statement, so a batch is all or none", () => {
    expect(r.text.trim()).toMatch(/^WITH v\(/);
    expect(r.text).not.toContain(";");
  });

  it("adds only what an earlier import did not", () => {
    expect(r.text).toContain(
      "ON CONFLICT (workspace_id, import_source, import_source_id) WHERE import_source IS NOT NULL DO NOTHING",
    );
  });

  it("dates the row by its original send, so it sorts into history", () => {
    expect(r.text).toContain("coalesce(v.sent_at, now())");
  });

  it("is scoped to the workspace, and counts what was already here by workspace and source", () => {
    expect(r.text).toContain("JOIN workspaces w ON w.id = $");
    expect(r.text).toMatch(/c\.workspace_id = \$\d+ AND c\.import_source = \$\d+/);
    expect(new Set(boundWorkspaces(r))).toEqual(new Set([3]));
    expect(r.q.params).toEqual(expect.arrayContaining(["substack", "101.first", "Hello.", "2023-01-03T09:05:00.000Z", null]));
  });

  it("returns what it wrote, by id, so a failed count can take exactly that back out", () => {
    expect(r.text).toContain("(SELECT coalesce(array_agg(id), '{}') FROM ins) AS ids");
  });
});

describe("the count back and the undo", () => {
  it("counts by workspace, source and the batch's ids", () => {
    const r = render(countIssuesStatement({ workspaceId: 3, source: "html", sourceIds: ["a.html", "b.html"] }));
    expect(r.text).toMatch(/WHERE c\.workspace_id = \$\d+ AND c\.import_source = \$\d+ AND c\.import_source_id IN \(\$\d+, \$\d+\)/);
    expect(new Set(boundWorkspaces(r))).toEqual(new Set([3]));
  });

  it("deletes only imported rows of this workspace, by id", () => {
    const r = render(removeIssuesStatement({ workspaceId: 3, ids: [7, 8] }));
    expect(r.text).toMatch(/DELETE FROM campaigns WHERE workspace_id = \$\d+ AND status = 'imported' AND id IN \(\$\d+, \$\d+\)/);
    expect(new Set(boundWorkspaces(r))).toEqual(new Set([3]));
  });
});
