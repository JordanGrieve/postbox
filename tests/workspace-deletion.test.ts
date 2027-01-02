import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { accessRequests, bugReports } from "@/db/schema";

/**
 * Deleting a workspace deletes its bug reports and its access requests
 * (28 Nov 2026). Both used to survive it: bug_reports.workspace_id and
 * access_requests.workspace_id were plain integers, and nothing deleted a
 * request a teammate had filed before they were invited. The privacy policy
 * says deleting a workspace deletes what it holds; this keeps that true.
 *
 *  - both workspace_id columns are foreign keys that cascade (migration 0035
 *    adds them, after removing what earlier deletions left behind);
 *  - deleteWorkspace also deletes the requests of the workspace's people,
 *    matched on their Clerk ids, in the SAME statement as the delete;
 *  - the policy's deletion paragraph names both.
 */

const dialect = new PgDialect();

const db = vi.hoisted(() => ({
  execute: vi.fn<(q: unknown) => Promise<{ rows: unknown[] }>>(async () => ({ rows: [] })),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: { execute: db.execute } }));

const { deleteWorkspace } = await import("@/lib/data");

beforeEach(() => {
  db.execute.mockClear();
});

describe("the keys", () => {
  it.each([
    ["bug_reports", bugReports],
    ["access_requests", accessRequests],
  ] as const)("%s.workspace_id cascades from workspaces", (_name, table) => {
    const fk = getTableConfig(table).foreignKeys.map((k) => k.reference());
    const ws = fk.find((r) => r.columns.some((c) => c.name === "workspace_id"));
    expect(ws, "no foreign key on workspace_id").toBeTruthy();
    expect(getTableConfig(ws!.foreignTable).name).toBe("workspaces");
    const key = getTableConfig(table).foreignKeys.find((k) =>
      k.reference().columns.some((c) => c.name === "workspace_id"),
    );
    expect(key!.onDelete).toBe("cascade");
  });

  it("are added by 0035 after the rows earlier deletions left behind are removed", () => {
    const dir = join(process.cwd(), "db", "migrations");
    const sql = readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith("0035_"))!), "utf8");
    for (const table of ["bug_reports", "access_requests"]) {
      const cleanup = sql.indexOf(`DELETE FROM "${table}"`);
      const fk = sql.indexOf(`ALTER TABLE "${table}" ADD CONSTRAINT "${table}_workspace_id_workspaces_id_fk"`);
      expect(cleanup, `${table}: no cleanup`).toBeGreaterThan(-1);
      expect(fk, `${table}: no key`).toBeGreaterThan(cleanup);
      // Only rows whose workspace is gone: a null workspace_id (an operator's
      // report, a request not yet approved) is kept.
      const stmt = sql.slice(cleanup, sql.indexOf("--> statement-breakpoint", cleanup));
      expect(stmt).toMatch(/"workspace_id" IS NOT NULL\s+AND NOT EXISTS \(SELECT 1 FROM "workspaces" w WHERE w\."id" = \w\."workspace_id"\)/);
    }
  });
});

describe("deleteWorkspace", () => {
  it("deletes the requests of the workspace's people in the same statement as the workspace", async () => {
    db.execute.mockResolvedValueOnce({ rows: [{ id: 27, name: "Willow", requests_deleted: 1, sending_domain_id: "dom_1" }] });
    expect(await deleteWorkspace(27)).toEqual({ id: 27, name: "Willow", sendingDomainId: "dom_1" });
    expect(db.execute).toHaveBeenCalledTimes(1);
    const { sql, params } = dialect.sqlToQuery(db.execute.mock.calls[0]![0] as SQL);
    const flat = sql.replace(/\s+/g, " ").trim();
    expect(flat).toMatch(
      /^WITH people_requests AS \( DELETE FROM access_requests WHERE workspace_id = \$1 OR clerk_user_id IN \(SELECT clerk_user_id FROM agents WHERE workspace_id = \$2\) RETURNING id \) DELETE FROM workspaces WHERE id = \$3 RETURNING/,
    );
    expect(params).toEqual([27, 27, 27, 27]);
  });

  it("returns null for a workspace that does not exist", async () => {
    db.execute.mockResolvedValueOnce({ rows: [] });
    expect(await deleteWorkspace(999)).toBeNull();
  });
});

describe("the privacy policy", () => {
  it("says deleting a workspace removes its bug reports and requests for access", () => {
    const page = readFileSync(join(process.cwd(), "app", "(legal)", "privacy", "page.tsx"), "utf8");
    const at = page.indexOf("Deleting a workspace permanently removes");
    expect(at).toBeGreaterThan(-1);
    const para = page.slice(at, page.indexOf("</p>", at)).replace(/\s+/g, " ");
    expect(para).toContain("bug reports");
    expect(para).toMatch(/requests? for access/);
  });
});
