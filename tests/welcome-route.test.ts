import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/db/schema";
import { DEFAULT_WELCOME, type WelcomeConfig } from "@/lib/welcome-store";
import { HERO_ALT_REQUIRED } from "@/lib/newsletter";

/** PATCH /api/welcome, called for real with the database stood in for. */

const h = vi.hoisted(() => ({ saved: vi.fn(), upsert: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_1" }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () => ({ id: 7 }) satisfies Partial<Workspace> as Workspace,
}));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: async () => null }));
vi.mock("@/lib/welcome-store", async () => ({
  ...(await vi.importActual<typeof import("@/lib/welcome-store")>("@/lib/welcome-store")),
  getWelcomeEmail: h.saved,
  upsertWelcomeEmail: h.upsert,
  welcomeConfigFrom: (row: WelcomeConfig) => row,
}));

const { PATCH } = await import("@/app/api/welcome/route");

const PICTURE = "https://shop.example/loaf.jpg";
const patch = async (body: Record<string, unknown>) => {
  const res = await PATCH(
    new Request("https://postbox.test/api/welcome", { method: "PATCH", body: JSON.stringify(body) }),
  );
  return { status: res.status, body: (await res.json()) as { error?: string } };
};

beforeEach(() => {
  h.saved.mockReset();
  h.saved.mockResolvedValue(null);
  h.upsert.mockReset();
  h.upsert.mockImplementation(async (_id: number, next: WelcomeConfig) => next);
});

describe("a picture in the welcome email", () => {
  it("is refused without a description, as a newsletter's is", async () => {
    for (const heroImageAlt of [undefined, "", "   "]) {
      expect(await patch({ heroImageUrl: PICTURE, heroImageAlt })).toEqual({
        status: 400,
        body: { error: HERO_ALT_REQUIRED },
      });
    }
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("is saved with one", async () => {
    expect((await patch({ heroImageUrl: PICTURE, heroImageAlt: "A loaf" })).status).toBe(200);
    expect(h.upsert).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ heroImageUrl: PICTURE, heroImageAlt: "A loaf" }),
    );
  });

  it("does not stop an email saved before this rule being switched off", async () => {
    const old = {
      ...DEFAULT_WELCOME,
      enabled: true,
      heroImageUrl: PICTURE,
      heroImageAlt: null,
    } satisfies WelcomeConfig;
    h.saved.mockResolvedValue(old);
    expect((await patch({ enabled: false })).status).toBe(200);
    expect(h.upsert).toHaveBeenCalledWith(7, { ...old, enabled: false });
  });
});
