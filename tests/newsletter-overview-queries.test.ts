import { beforeEach, describe, expect, it, vi } from "vitest";

/*
  The SQL behind /newsletters (10 Dec 2026, "when changing tab it's very
  slow"): one statement per question, scoped to the workspace, and no column
  the screen does not draw. A newsletter's body and its products are the big
  ones. Drizzle builds the real statement; only the connection is a stand-in.
*/

const sent = vi.hoisted(() => ({ sql: [] as string[], params: [] as unknown[][] }));
vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return {
    db: drizzle(async (sql, params) => {
      sent.sql.push(sql);
      sent.params.push(params);
      return { rows: [] };
    }),
  };
});

import { lastCampaignSentAt, listCampaignRows } from "@/lib/campaign-send";
import { welcomeEmailEnabled } from "@/lib/welcome-store";
import { listSubscriberPage, statusCounts } from "../app/(dashboard)/subscribers/queries";

beforeEach(() => {
  sent.sql = [];
  sent.params = [];
});

const READS: [string, () => Promise<unknown>, string[]][] = [
  ["listCampaignRows", () => listCampaignRows(3), ["id", "name", "status", "recipient_count", "sent_at"]],
  ["lastCampaignSentAt", () => lastCampaignSentAt(3), ["sent_at"]],
  ["welcomeEmailEnabled", () => welcomeEmailEnabled(3), ["enabled"]],
  ["statusCounts", () => statusCounts(3), ["status"]],
  [
    "listSubscriberPage",
    () => listSubscriberPage(3, null, 1),
    ["id", "email", "name", "status", "source", "subscribed_at", "consent_method", "consent_at"],
  ],
];

describe("what /newsletters reads", () => {
  it.each(READS)("%s is one statement, for this workspace, with only its columns", async (_, read, columns) => {
    await read();
    expect(sent.sql).toHaveLength(1);
    const [sql] = sent.sql;
    expect(sql).toMatch(/"workspace_id" = \$\d/);
    expect(sent.params[0]).toContain(3);
    const selected = sql.slice(0, sql.indexOf(" from ")).match(/"[a-z_]+"/g) ?? [];
    expect([...new Set(selected.map((c) => c.replaceAll('"', "")))].sort()).toEqual([...columns].sort());
    expect(sql).not.toContain("join");
  });

  it("a workspace that never saved a welcome email sends the default one", async () => {
    expect(await welcomeEmailEnabled(3)).toBe(true);
  });
});
