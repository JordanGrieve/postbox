import { describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/db/schema";

/**
 * POST /api/welcome/test when the workspace may not send at all (28 Nov
 * 2026): an ended trial, a pause, a spent allowance or day. The welcome
 * settings screen shows `message`, so the gate's own wording — which names
 * what the account holder can do — has to reach it rather than a generic
 * "It could not be sent."
 */

const h = vi.hoisted(() => ({ sendWelcomeEmail: vi.fn() }));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_1" }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () => ({ id: 3, name: "Open Door Bakery" }) satisfies Partial<Workspace>,
  resolveViewer: async () => ({ email: "owner@bakery.test" }),
}));
vi.mock("@/lib/rate-limit-store", () => ({
  rateLimitDurable: async () => ({ ok: true, limit: 6, remaining: 5, retryAfterSeconds: 0 }),
}));
vi.mock("@/lib/welcome-store", () => ({ sendWelcomeEmail: h.sendWelcomeEmail }));

const { POST } = await import("@/app/api/welcome/test/route");

type Result = Awaited<ReturnType<typeof import("@/lib/welcome-store").sendWelcomeEmail>>;

describe("a welcome test the workspace may not send", () => {
  it("answers with the gate's own words", async () => {
    const refused = {
      sent: false,
      reason: "not_allowed",
      refusal: { reason: "billing", blocked: "trial_expired" },
      message: "Your free trial has ended. Choose a plan to start sending newsletters again.",
    } satisfies Result;
    h.sendWelcomeEmail.mockResolvedValue(refused);

    const res = await POST();
    const body = (await res.json()) as { sent?: boolean; reason?: string; message?: string };

    expect(body).toEqual({
      ok: true,
      sent: false,
      reason: "not_allowed",
      message: refused.message,
    });
  });
});
