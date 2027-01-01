import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/db/schema";
import { pngOf } from "./png";

/**
 * Adding and removing a logo (/api/workspace/logo), and the public address its
 * picture is served from (/logo/<key>.png), called for real with the database
 * stood in for. tests/db/brand-logo.test.ts has the SQL.
 */

type Store = typeof import("@/lib/brand-logo-store");

const KEY = "0123456789abcdef0123456789abcdef";
const PNG = pngOf(60, 20);

const h = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  hasWorkspace: true,
  unrecorded: null as string | null,
  limit: vi.fn<typeof import("@/lib/rate-limit-store").rateLimitDurable>(),
  save: vi.fn<Store["saveBrandLogo"]>(),
  remove: vi.fn<Store["removeBrandLogo"]>(),
  read: vi.fn<Store["readBrandLogo"]>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: h.userId }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () =>
    h.hasWorkspace ? ({ id: 7 } satisfies Partial<Workspace> as Workspace) : null,
}));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: h.limit }));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: async () => h.unrecorded }));
vi.mock("@/lib/brand-logo-store", () => ({
  saveBrandLogo: h.save,
  removeBrandLogo: h.remove,
  readBrandLogo: h.read,
}));

const { PUT, DELETE } = await import("@/app/api/workspace/logo/route");
const { GET } = await import("@/app/logo/[file]/route");

const ask = (method: "PUT" | "DELETE", ground: string, body?: BodyInit) =>
  (method === "PUT" ? PUT : DELETE)(
    new Request(`https://postbox.test/api/workspace/logo?ground=${ground}`, { method, body }),
  );

beforeEach(() => {
  h.userId = "user_1";
  h.hasWorkspace = true;
  h.unrecorded = null;
  h.limit.mockReset().mockResolvedValue({ ok: true, remaining: 19, limit: 20, retryAfterSeconds: 0 });
  h.save.mockReset().mockResolvedValue({ key: KEY, width: 60, height: 20 });
  h.remove.mockReset().mockResolvedValue(undefined);
  h.read.mockReset().mockResolvedValue(PNG);
});

describe("adding a logo", () => {
  it.each(["light", "dark"] as const)("saves the %s one to the caller's own workspace", async (ground) => {
    expect((await ask("PUT", ground, PNG)).status).toBe(200);
    expect(h.save).toHaveBeenCalledExactlyOnceWith(7, ground, PNG, { width: 60, height: 20 });
  });

  it("refuses anything that is not a small PNG", async () => {
    for (const body of ["<svg onload='alert(1)'/>", "", pngOf(649, 20)]) {
      expect((await ask("PUT", "light", body)).status).toBe(400);
    }
    expect(h.save).not.toHaveBeenCalled();
  });

  it("counts them in turn, and stops a rush of them", async () => {
    await ask("PUT", "light", PNG);
    expect(h.limit).toHaveBeenCalledExactlyOnceWith("logo:7", { max: 20, windowMs: 3_600_000 });
    h.save.mockClear();
    h.limit.mockResolvedValue({ ok: false, remaining: 0, limit: 20, retryAfterSeconds: 60 });
    expect((await ask("PUT", "light", PNG)).status).toBe(429);
    expect(h.save).not.toHaveBeenCalled();
  });

  it("says so when it was not kept, because there are too many", async () => {
    h.save.mockResolvedValue(null);
    const res = await ask("PUT", "light", PNG);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.stringContaining("as many logos as") });
  });
});

describe("removing a logo", () => {
  it("removes only the one asked for", async () => {
    expect((await ask("DELETE", "dark")).status).toBe(200);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(7, "dark");
  });
});

describe("adding and removing", () => {
  it.each(["PUT", "DELETE"] as const)("%s refuses whoever should not, and changes nothing", async (method) => {
    const status = async (ground = "light") =>
      (await ask(method, ground, method === "PUT" ? PNG : undefined)).status;

    expect(await status("either")).toBe(400);
    h.unrecorded = "Couldn’t record that.";
    expect(await status(), "an operator's change that could not be recorded").toBe(503);
    h.hasWorkspace = false;
    expect(await status(), "no workspace chosen").toBe(400);
    h.userId = null;
    expect(await status(), "signed out").toBe(401);

    expect(h.save).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });
});

describe("the picture itself", () => {
  const get = (file: string) =>
    GET(new Request(`https://postbox.test/logo/${file}`), {
      params: Promise.resolve({ file: file.split("?")[0]! }),
    });

  it("is served to anybody, and kept", async () => {
    h.userId = null;
    const res = await get(`${KEY}.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toContain("immutable");
    // Vercel keeps its own copy only for a route that says s-maxage.
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=86400");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(h.read).toHaveBeenCalledExactlyOnceWith(KEY);
  });

  it("is a 404 nobody keeps, when there is no such logo", async () => {
    h.read.mockResolvedValue(null);
    const res = await get(`${KEY}.png`);
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("sends an address with anything added back to the one Vercel keeps", async () => {
    const res = await get(`${KEY}.png?n=1`);
    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe(`/logo/${KEY}.png`);
    expect(h.read).not.toHaveBeenCalled();
  });

  it("never asks the database about a name that could not be one", async () => {
    expect((await get("favicon.png")).status).toBe(404);
    expect(h.read).not.toHaveBeenCalled();
  });
});
