import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { importIssueBatch } from "@/lib/newsletter-import-store";
import { duplicateCampaign, listCampaigns } from "@/lib/campaign-send";
import { DEFAULT_TEMPLATE_KEY, isEditableStatus } from "@/lib/newsletter";
import { normaliseIssue } from "@/lib/newsletter-import";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * Past newsletters against real tables (lib/newsletter-import-store.ts):
 * the batch is written and counted, a second run adds nothing, the rows can
 * never be sent, and a duplicate is an ordinary draft.
 */

let ws: ThrowawayWorkspace;
let other: ThrowawayWorkspace;

const batch = [
  { sourceId: "101.first", title: "First post", subtitle: "A beginning", sentAt: "2023-01-03T09:05:00.000Z", html: "<p>Hello.</p>" },
  { sourceId: "102.second", title: "Second post", sentAt: "2024-06-10T08:00:00.000Z", html: "<p>Again.</p><ul><li>One</li></ul>" },
  // A podcast episode: no words once converted.
  { sourceId: "103.audio", title: "Episode 1", sentAt: "2024-07-01T08:00:00.000Z", html: "<audio src=x></audio>" },
  // Not usable as sent.
  { title: "No id", html: "<p>x</p>" },
];

beforeAll(async () => {
  ws = await throwawayWorkspace("issues");
  other = await throwawayWorkspace("issues-other");
});

afterAll(async () => {
  await ws?.remove();
  await other?.remove();
});

const imported = (workspaceId: number) =>
  db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.workspaceId, workspaceId), eq(campaigns.status, "imported")));

describe("a first import", () => {
  it("writes the two issues with words, and accounts for every one sent", async () => {
    const out = await importIssueBatch(ws.id, "substack", batch.map((b) => normaliseIssue(b)));
    expect(out).toEqual({ ok: true, imported: 2, alreadyHere: 0, empty: 1, invalid: 1 });
  });

  it("stores them as imported, dated by their original send, with the source's ids", async () => {
    const rows = (await imported(ws.id)).sort((a, b) => a.importSourceId!.localeCompare(b.importSourceId!));
    expect(rows.map((r) => [r.importSource, r.importSourceId, r.subject, r.preheader])).toEqual([
      ["substack", "101.first", "First post", "A beginning"],
      ["substack", "102.second", "Second post", null],
    ]);
    expect(rows[0]!.sentAt?.toISOString()).toBe("2023-01-03T09:05:00.000Z");
    expect(rows[0]!.createdAt.toISOString()).toBe("2023-01-03T09:05:00.000Z");
    expect(rows[1]!.body).toBe("Again.\n\n- One");
    expect(
      rows.every((r) => r.recipientCount === 0 && r.templateKey === DEFAULT_TEMPLATE_KEY),
    ).toBe(true);
  });

  it("can never be sent: no send path acts on its status", async () => {
    for (const r of await imported(ws.id)) expect(isEditableStatus(r.status)).toBe(false);
  });

  it("does not touch another workspace", async () => {
    expect(await imported(other.id)).toHaveLength(0);
  });
});

describe("running it again", () => {
  it("adds nothing, and says both were already here", async () => {
    const out = await importIssueBatch(ws.id, "substack", batch.slice(0, 2).map((b) => normaliseIssue(b)));
    expect(out).toEqual({ ok: true, imported: 0, alreadyHere: 2, empty: 0, invalid: 0 });
    expect(await imported(ws.id)).toHaveLength(2);
  });

  it("the same id from another tool, or another workspace, is a different issue", async () => {
    const fromHtml = await importIssueBatch(ws.id, "html", [normaliseIssue(batch[0])]);
    expect(fromHtml).toMatchObject({ ok: true, imported: 1 });
    const elsewhere = await importIssueBatch(other.id, "substack", [normaliseIssue(batch[0])]);
    expect(elsewhere).toMatchObject({ ok: true, imported: 1 });
  });
});

describe("in the rail, and duplicated", () => {
  it("is listed with the workspace's campaigns", async () => {
    const rows = await listCampaigns(ws.id);
    expect(rows.filter((r) => r.status === "imported")).toHaveLength(3);
  });

  it("duplicates into an ordinary draft that does not claim to be imported", async () => {
    const [first] = (await imported(ws.id)).filter((r) => r.importSourceId === "101.first" && r.importSource === "substack");
    const copy = await duplicateCampaign(ws.id, first!.id);
    expect(copy).not.toBeNull();
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, copy!.id));
    expect(row).toMatchObject({ status: "draft", body: "Hello.", importSource: null, importSourceId: null, sentAt: null });
  });
});
