import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Workspace } from "../db/schema";
import type { RateLimitResult } from "../lib/rate-limit";
import type { importIssueBatch as ImportIssueBatch } from "../lib/newsletter-import-store";
import type { IssueVerdict } from "../lib/newsletter-import";

/**
 * POST /api/campaigns/import and /api/campaigns/import/mailchimp, driven for
 * real. The conversion and validation run as they ship; the write is stood
 * in, and what it is handed is what this file checks.
 */

const h = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  viewer: vi.fn(),
  rate: vi.fn(),
  record: vi.fn(),
  batch: vi.fn(),
  mailchimp: vi.fn(),
  order: [] as string[],
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: h.userId }) }));
vi.mock("@/lib/viewer", () => ({ resolveViewer: h.viewer }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: h.rate }));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: h.record }));
vi.mock("@/lib/newsletter-import-store", () => ({ importIssueBatch: h.batch }));
vi.mock("@/lib/mailchimp-import", () => ({ readMailchimpPage: h.mailchimp }));

import { POST } from "../app/api/campaigns/import/route";
import { POST as POST_MAILCHIMP } from "../app/api/campaigns/import/mailchimp/route";

type Viewer = Awaited<ReturnType<typeof import("../lib/viewer").resolveViewer>>;
const ws = { id: 3, name: "Open Door Bakery", plan: "growth" } satisfies Partial<Workspace> as Workspace;
const client = {
  isAdmin: false,
  email: "owner@bakery.example",
  workspace: ws,
  agentEmail: "owner@bakery.example",
  agentRole: "owner",
} satisfies Viewer;
const allowed = { ok: true, remaining: 10, limit: 120, retryAfterSeconds: 0 } satisfies RateLimitResult;

const post = (body: unknown, url = "http://localhost/api/campaigns/import") =>
  (url.endsWith("mailchimp") ? POST_MAILCHIMP : POST)(
    new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  );

beforeEach(() => {
  h.userId = "user_1";
  h.viewer.mockReset().mockResolvedValue(client);
  h.rate.mockReset().mockResolvedValue(allowed);
  h.order.length = 0;
  h.record.mockReset().mockImplementation(async () => {
    h.order.push("record");
    return null;
  });
  h.batch.mockReset().mockImplementation(async (_ws: number, _src: string, verdicts: IssueVerdict[]) => {
    h.order.push("write");
    return {
      ok: true,
      imported: verdicts.filter((v) => "ok" in v).length,
      alreadyHere: 0,
      empty: verdicts.filter((v) => "skip" in v && v.skip === "empty").length,
      invalid: verdicts.filter((v) => "skip" in v && v.skip === "invalid").length,
    } satisfies Awaited<ReturnType<typeof ImportIssueBatch>>;
  });
  h.mailchimp.mockReset();
});

describe("a batch from the browser", () => {
  it("converts and checks every issue on the server, then writes it after recording", async () => {
    const res = await post({
      source: "substack",
      issues: [
        { sourceId: "101.first", title: "First", sentAt: "2023-01-03T09:05:00.000Z", html: "<p>Hello <b>there</b>.</p><script>x</script>" },
        { sourceId: "102.pod", title: "Episode", html: "<audio></audio>" },
        { title: "no id" },
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ imported: 1, alreadyHere: 0, empty: 1, invalid: 1 });
    const [workspaceId, source, verdicts] = h.batch.mock.calls[0]!;
    expect(workspaceId).toBe(3);
    expect(source).toBe("substack");
    expect(verdicts[0]).toEqual({
      ok: { sourceId: "101.first", subject: "First", preheader: null, body: "Hello there.", sentAt: new Date("2023-01-03T09:05:00.000Z") },
    });
    expect(h.order).toEqual(["record", "write"]);
  });

  it("refuses a source the browser may not send, and Mailchimp, which the server reads itself", async () => {
    for (const source of ["mailchimp", "myspace", undefined]) {
      expect((await post({ source, issues: [{ sourceId: "a", title: "a" }] })).status).toBe(400);
    }
    expect(h.batch).not.toHaveBeenCalled();
  });

  it("refuses an empty batch and one over the batch size", async () => {
    expect((await post({ source: "html", issues: [] })).status).toBe(400);
    const many = Array.from({ length: 21 }, (_, i) => ({ sourceId: `${i}.html`, title: "x", html: "<p>x</p>" }));
    expect((await post({ source: "html", issues: many })).status).toBe(400);
    expect(h.batch).not.toHaveBeenCalled();
  });

  it("says nothing was added when the count check stops a batch", async () => {
    h.batch.mockResolvedValue({ ok: false, reason: "counted 1 back, for 2 sent" } satisfies Awaited<ReturnType<typeof ImportIssueBatch>>);
    const res = await post({ source: "html", issues: [{ sourceId: "a.html", title: "a", html: "<p>a</p>" }] });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/numbers did not match, so none of this batch was added/);
    expect(body.error).not.toContain("counted 1 back");
  });

  it("does nothing when an operator's action cannot be recorded", async () => {
    h.record.mockResolvedValue("Could not record this in the client's access log, so it has not been done. Try again.");
    const res = await post({ source: "html", issues: [{ sourceId: "a.html", title: "a", html: "<p>a</p>" }] });
    expect(res.status).toBe(503);
    expect(h.batch).not.toHaveBeenCalled();
  });

  it("is signed-in only, needs a workspace, and is rate limited", async () => {
    h.userId = null;
    expect((await post({ source: "html", issues: [] })).status).toBe(401);
    h.userId = "user_1";
    h.viewer.mockResolvedValue({ ...client, workspace: null });
    expect((await post({ source: "html", issues: [] })).status).toBe(400);
    h.viewer.mockResolvedValue(client);
    h.rate.mockResolvedValue({ ...allowed, ok: false } satisfies RateLimitResult);
    expect((await post({ source: "html", issues: [] })).status).toBe(429);
  });
});

describe("a Mailchimp page", () => {
  const url = "http://localhost/api/campaigns/import/mailchimp";

  it("hands the key to the reader, writes the page, and says where the next one starts", async () => {
    h.mailchimp.mockResolvedValue({
      ok: true,
      total: 23,
      nextOffset: 10,
      verdicts: [{ ok: { sourceId: "c0", subject: "S", preheader: null, body: "B", sentAt: null } }],
    });
    const res = await post({ apiKey: "k-us21", offset: 0 }, url);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ imported: 1, alreadyHere: 0, empty: 0, invalid: 0, total: 23, nextOffset: 10 });
    expect(h.mailchimp).toHaveBeenCalledWith("k-us21", 0);
    expect(h.batch.mock.calls[0]![1]).toBe("mailchimp");
  });

  it("puts the reader's refusal on the key field, and writes nothing", async () => {
    h.mailchimp.mockResolvedValue({ ok: false, status: 400, error: "Mailchimp did not accept that API key." });
    const res = await post({ apiKey: "bad", offset: 0 }, url);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Mailchimp did not accept that API key.", field: "apiKey" });
    expect(h.batch).not.toHaveBeenCalled();
  });

  it("refuses an offset that is not a page position", async () => {
    for (const offset of [-1, 1.5, "ten", 10_000_000]) {
      expect((await post({ apiKey: "k-us21", offset }, url)).status).toBe(400);
    }
    expect(h.mailchimp).not.toHaveBeenCalled();
  });
});
