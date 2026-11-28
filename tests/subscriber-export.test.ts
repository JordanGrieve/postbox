import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Workspace } from "../db/schema";
import type { RateLimitResult } from "../lib/rate-limit";

const h = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  workspace: vi.fn(),
  rate: vi.fn(),
  record: vi.fn(),
  csv: vi.fn(),
  order: [] as string[],
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: h.userId }) }));
vi.mock("@/lib/viewer", () => ({ activeWorkspace: h.workspace }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: h.rate }));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: h.record }));
vi.mock("@/lib/subscriber-export", async () => ({
  ...(await vi.importActual<typeof import("../lib/subscriber-export")>("../lib/subscriber-export")),
  subscriberExportCsv: h.csv,
}));

import { GET } from "../app/api/subscribers/export/route";
import {
  EXPORT_HEADERS,
  subscriberExportRows,
  type ExportSubscriber,
  type ExportSuppression,
} from "../lib/subscriber-export";
import { parseCsv, toCsv } from "../lib/csv";
import { classifyRows, mappingFor, readImportTable } from "../lib/subscriber-import";

/**
 * "Export subscribers": everybody, the blocked included, in a file that
 * comes back in through our own import without anybody choosing columns and
 * without the blocked coming back as subscribed.
 */

const at = new Date("2026-03-01T09:00:00Z");
const person = (over: Partial<ExportSubscriber>) =>
  ({
    email: "ann@example.com",
    name: "Ann Lee",
    status: "subscribed",
    consentMethod: "signup_form",
    consentAt: at,
    consentSource: "Single opt-in",
    source: "signup_form",
    subscribedAt: at,
    unsubscribedAt: null,
    ...over,
  }) satisfies ExportSubscriber;

const people = [
  person({}),
  person({ email: "gone@example.com", status: "unsubscribed", unsubscribedAt: at }),
  // Subscribed in the table, but blocked: a complaint landed after.
  person({ email: "Spam@Example.com", name: "=HYPERLINK(\"http://x\")" }),
] satisfies ExportSubscriber[];

const blocked = [
  { email: "spam@example.com", reason: "complaint" },
  // Deleted from subscribers, still blocked.
  { email: "orphan@example.com", reason: "hard_bounce" },
] satisfies ExportSuppression[];

describe("the rows", () => {
  const rows = subscriberExportRows(people, blocked);

  it("has the header, every subscriber, and blocked addresses with no subscriber row", () => {
    expect(rows[0]).toEqual([...EXPORT_HEADERS]);
    expect(rows.map((r) => r[0])).toEqual([
      "Email",
      "ann@example.com",
      "gone@example.com",
      "Spam@Example.com",
      "orphan@example.com",
    ]);
  });

  it("marks a blocked subscriber, matched case-insensitively", () => {
    const spam = rows[3];
    expect(spam[2]).toBe("subscribed");
    expect(spam[3]).toBe("complained");
    expect(rows[4].slice(0, 4)).toEqual(["orphan@example.com", "", "bounced", "bounced"]);
  });

  it("writes consent method, date and evidence", () => {
    expect(rows[1].slice(4, 8)).toEqual(["signup_form", "2026-03-01T09:00:00.000Z", "Single opt-in", "signup_form"]);
  });

  it("comes back through our own import with only the mailable as new", () => {
    const file = toCsv(rows, { bom: true });
    const table = readImportTable(new TextEncoder().encode(file));
    if ("error" in table) throw new Error(table.error);
    const out = classifyRows(table, mappingFor(table), {
      existing: new Set(),
      suppressed: new Set(),
      now: new Date("2026-11-28T00:00:00Z"),
    });
    expect(out.rows.filter((r) => r.class === "new").map((r) => r.email)).toEqual(["ann@example.com"]);
    expect(out.counts.source_opted_out).toBe(3);
    // The consent date survives the trip.
    expect(out.rows[0].optInAt?.toISOString()).toBe("2026-03-01T09:00:00.000Z");
  });

  it("defuses a formula somebody typed as their name", () => {
    const cell = parseCsv(toCsv(rows)).rows[3][1];
    expect(cell.startsWith("'=")).toBe(true);
  });
});

const ws = { id: 3, name: "Open Door Bakery!" } satisfies Partial<Workspace> as Workspace;
const allowed = { ok: true, remaining: 4, limit: 5, retryAfterSeconds: 0 } satisfies RateLimitResult;

describe("GET /api/subscribers/export", () => {
  beforeEach(() => {
    h.userId = "user_1";
    h.order.length = 0;
    h.workspace.mockReset().mockResolvedValue(ws);
    h.rate.mockReset().mockResolvedValue(allowed);
    h.record.mockReset().mockImplementation(async () => {
      h.order.push("record");
      return null;
    });
    h.csv.mockReset().mockImplementation(async () => {
      h.order.push("read");
      return "﻿Email\r\nann@example.com\r\n";
    });
  });

  it("downloads the active workspace's list as CSV, uncached", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(h.csv).toHaveBeenCalledWith(3);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="postbox-open-door-bakery-subscribers-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store, private");
  });

  it("records an operator BEFORE reading, and refuses if it cannot", async () => {
    await GET();
    expect(h.record).toHaveBeenCalledWith("operator_subscribers_exported", "Subscriber list (CSV)");
    expect(h.order).toEqual(["record", "read"]);

    h.csv.mockClear();
    h.record.mockResolvedValue("Could not record this in the client's access log, so it has not been done. Try again.");
    const res = await GET();
    expect(res.status).toBe(503);
    expect(h.csv).not.toHaveBeenCalled();
  });

  it("is for signed-in members of a workspace only", async () => {
    h.userId = null;
    expect((await GET()).status).toBe(401);
    h.userId = "user_1";
    h.workspace.mockResolvedValue(null);
    expect((await GET()).status).toBe(400);
    expect(h.csv).not.toHaveBeenCalled();
  });
});
