import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/db/schema";
import type { FoundFile } from "@/lib/attachment-store";
import nextConfig from "../next.config";

/**
 * GET /api/attachments/:id, which hands back a file a stranger may have sent.
 * Who may have it, and that it can never run as part of Postbox.
 */

type Impersonation = NonNullable<Awaited<ReturnType<typeof import("@/lib/viewer").currentImpersonation>>>;
type Session = NonNullable<Impersonation["session"]>;

const h = vi.hoisted(() => ({
  userId: "u1" as string | null,
  workspace: { id: 3 } as { id: number } | null,
  session: null as { id: number } | null,
  find: vi.fn<typeof import("@/lib/attachment-store").fileInWorkspace>(),
  copy: vi.fn<typeof import("@/lib/attachment-store").copyFile>(),
  open: vi.fn<typeof import("@/lib/file-store").openFile>(),
  record: vi.fn<typeof import("@/lib/impersonation-reads").recordImpersonationRead>(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: h.userId }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () => h.workspace satisfies Partial<Workspace> | null as Workspace | null,
  currentImpersonation: async () =>
    ({ session: h.session satisfies Partial<Session> | null as Session | null }) satisfies Partial<Impersonation> as Impersonation,
}));
vi.mock("@/lib/attachment-store", () => ({ fileInWorkspace: h.find, copyFile: h.copy }));
vi.mock("@/lib/file-store", () => ({ openFile: h.open }));
vi.mock("@/lib/impersonation-reads", () => ({ recordImpersonationRead: h.record }));

const { GET } = await import("@/app/api/attachments/[id]/route");

const pdf = {
  id: 12,
  messageId: 90,
  ticketId: 41,
  filename: "Invoice “May”.pdf",
  mimeType: "application/pdf",
  byteSize: 4,
  state: "stored",
  storageKey: "test/ws/3/abc",
  providerEmailId: "em_1",
  providerFileId: "file_1",
  createdAt: new Date("2027-01-02T09:00:00Z"),
} satisfies FoundFile;

const get = (id = "12", headers: Record<string, string> = {}) =>
  GET(new Request(`https://postbox.test/api/attachments/${id}`, { headers }), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  h.userId = "u1";
  h.workspace = { id: 3 };
  h.session = null;
  h.find.mockReset().mockResolvedValue(pdf);
  h.copy.mockReset();
  h.open.mockReset().mockResolvedValue("%PDF");
  h.record.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("who may have one", () => {
  it("is nobody who is signed out", async () => {
    h.userId = null;
    expect((await get()).status).toBe(401);
    expect(h.find).not.toHaveBeenCalled();
  });

  it("is only the workspace it was sent to", async () => {
    await get();
    expect(h.find).toHaveBeenCalledExactlyOnceWith(3, 12);
    h.find.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
    expect(h.open).toHaveBeenCalledOnce();
  });

  it("is nobody with no workspace, and there is no file called nonsense", async () => {
    expect((await get("../12")).status).toBe(404);
    expect((await get("99999999999")).status).toBe(404);
    h.workspace = null;
    expect((await get()).status).toBe(404);
    expect(h.find).not.toHaveBeenCalled();
  });

  it("is still asked when the browser already has it", async () => {
    const etag = (await get()).headers.get("etag")!;
    expect((await get("12", { "if-none-match": etag })).status).toBe(304);
    h.userId = null;
    expect((await get("12", { "if-none-match": etag })).status).toBe(401);
    h.userId = "u1";
    h.find.mockResolvedValue(null);
    expect((await get("12", { "if-none-match": etag })).status).toBe(404);
  });

  it("is written in the client's access log when it is one of us", async () => {
    await get();
    expect(h.record).not.toHaveBeenCalled();
    h.session = { id: 7 };
    await get();
    expect(h.record).toHaveBeenCalledExactlyOnceWith(7, 41, "file");
  });
});

describe("how it comes", () => {
  it("is downloaded under its own name", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("%PDF");
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-length")).toBe("4");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; .*%E2%80%9CMay%E2%80%9D\.pdf$/);
    // Asked for again every time, and never kept for anybody else.
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
  });

  it("is shown only when it is a picture a browser draws", async () => {
    for (const [mimeType, how] of [
      ["image/png", "inline"],
      ["image/svg+xml", "attachment"],
      ["text/html", "attachment"],
      ["application/octet-stream", "attachment"],
    ] as const) {
      h.find.mockResolvedValue({ ...pdf, mimeType });
      expect((await get()).headers.get("content-disposition"), mimeType).toMatch(new RegExp(`^${how};`));
    }
  });

  it("runs nothing, whatever a browser does with it", async () => {
    const rules = await nextConfig.headers!();
    const at = (source: string) => rules.findIndex((r) => r.source === source);
    const mine = at("/api/attachments/:path*");
    // The last rule to name a header is the one that is sent.
    expect(mine).toBeGreaterThan(at("/:path*"));
    const policy = rules[mine]!.headers.find((x) => x.key === "Content-Security-Policy")!.value;
    expect(policy.split("; ")).toEqual(expect.arrayContaining(["default-src 'none'", "sandbox"]));
    expect(policy).not.toMatch(/script-src|allow-/);
  });
});

describe("one that is not here yet", () => {
  const waiting = { ...pdf, state: "pending", storageKey: null } satisfies FoundFile;

  it("is fetched there and then", async () => {
    h.find.mockResolvedValue(waiting);
    h.copy.mockResolvedValue(pdf);
    expect((await get()).status).toBe(200);
    expect(h.copy).toHaveBeenCalledExactlyOnceWith(3, waiting);
  });

  it("says to try again when it still will not come, and that it has gone when it has", async () => {
    h.find.mockResolvedValue(waiting);
    h.copy.mockResolvedValue(waiting);
    const late = await get();
    expect(late.status).toBe(503);
    expect(await late.text()).toContain("Try again");
    expect(late.headers.get("cache-control")).toBe("no-store");

    h.copy.mockResolvedValue({ ...waiting, state: "lost" });
    const lost = await get();
    expect(lost.status).toBe(404);
    expect(await lost.text()).toContain("sent again");
    expect(h.open).not.toHaveBeenCalled();
  });

  it("is an error in the log, by number and not by name, when the store has lost it", async () => {
    h.open.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
    const said = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(said).toContain("12");
    expect(said).not.toContain("Invoice");
  });
});
