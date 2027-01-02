import { expect, it, vi } from "vitest";

/**
 * The daily tidy deletes every file no message claims, and a deleted file
 * cannot be got back. To an empty database that is every file there is, so it
 * must not believe one. tests/db/attachments.test.ts covers the rest of it,
 * and cannot cover this: its database has workspaces in it.
 */

const h = vi.hoisted(() => ({ rows: [] as { id: number }[], deleted: vi.fn<(keys: string[]) => Promise<void>>() }));

/** Every query answers the same rows, however it is built. */
function query(): unknown {
  return new Proxy(() => {}, {
    get: (_, name) => (name === "then" ? (done: (rows: unknown) => void) => done(h.rows) : query()),
    apply: () => query(),
  });
}
vi.mock("@/db", () => ({ db: query() }));
vi.mock("@/lib/file-store", () => ({
  canKeepFiles: () => true,
  allFiles: () => "production/ws/",
  deleteFiles: h.deleted,
  async *listFiles() {
    yield [{ key: "production/ws/3/old", savedAt: new Date(0) }];
  },
}));

const { tidyFiles } = await import("@/lib/attachment-store");

it("deletes nothing when the database has no workspaces in it", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await tidyFiles()).toEqual({ lost: 0, copiedLate: 0, deleted: 0 });
  expect(h.deleted).not.toHaveBeenCalled();
  expect(said.mock.calls.flat().join(" ")).toContain("[attachments] the database has no workspaces");
});
