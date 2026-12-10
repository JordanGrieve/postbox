import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Admin } from "@/db/schema";

/*
  An operator whose row holds a different Clerk id is relinked the first time
  they get in by email (10 Dec 2026). Only a null id was linked before, so
  such an operator took the slow path for good: a Clerk API call on every
  render, 187ms of a 245ms /newsletters in production.
*/

const h = vi.hoisted(() => ({
  rows: [] as Admin[],
  currentUser: vi.fn(),
  linkAdminClerkId: vi.fn(),
  claimInviteForEmail: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "user_now" }),
  currentUser: h.currentUser,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/clerk-email", () => ({
  verifiedPrimaryEmail: (u: { email: string } | null) => u?.email ?? null,
}));
vi.mock("@/lib/admin", () => ({
  // Copies, as a query returns: a later link must not change a row in hand.
  findAdminByClerkId: async (id: string) =>
    structuredClone(h.rows.find((r) => r.clerkUserId === id) ?? null),
  findAdminByEmail: async (email: string) =>
    structuredClone(h.rows.find((r) => r.email === email) ?? null),
  linkAdminClerkId: h.linkAdminClerkId,
}));
vi.mock("@/lib/impersonation", () => ({
  ADMIN_IMP_COOKIE: "pb_admin_imp",
  getOpenSession: vi.fn(),
  touchImpersonation: vi.fn(),
}));
vi.mock("@/lib/data", () => ({
  getAgentWithWorkspaceByClerkId: async () => null,
  getWorkspaceById: async () => null,
}));
vi.mock("@/lib/workspace", () => ({
  claimInviteForEmail: h.claimInviteForEmail,
  resolveWorkspace: async () => null,
}));

import { resolveViewer } from "@/lib/viewer";

const admin = (clerkUserId: string | null) =>
  ({ id: 1, email: "op@example.com", clerkUserId, createdAt: new Date(0) }) satisfies Admin;

const errors = vi.spyOn(console, "error").mockImplementation(() => {});

beforeEach(() => {
  vi.clearAllMocks();
  h.currentUser.mockResolvedValue({ email: "op@example.com" });
  h.linkAdminClerkId.mockImplementation(async (id: number, clerkUserId: string) => {
    h.rows.find((r) => r.id === id)!.clerkUserId = clerkUserId;
  });
});

describe("an operator's Clerk id", () => {
  it("that has changed is relinked once, and Clerk is not asked again", async () => {
    h.rows = [admin("user_before")];
    expect((await resolveViewer()).isAdmin).toBe(true);
    expect(h.linkAdminClerkId).toHaveBeenCalledExactlyOnceWith(1, "user_now");
    // The invite claim belongs to a first sign-in, which this is not.
    expect(h.claimInviteForEmail).not.toHaveBeenCalled();

    await resolveViewer();
    expect(h.currentUser).toHaveBeenCalledTimes(1);
  });

  it("that is replaced leaves a trace: the row, and nobody's address or id", async () => {
    h.rows = [admin("user_before")];
    await resolveViewer();
    expect(errors).toHaveBeenCalledTimes(1);
    const said = errors.mock.calls[0]!.join(" ");
    expect(said).toMatch(/^\[admin\] .*row 1\b/);
    expect(said).not.toMatch(/@|user_/);
  });

  it("that is empty is linked, and their waiting invite claimed", async () => {
    h.rows = [admin(null)];
    await resolveViewer();
    expect(h.linkAdminClerkId).toHaveBeenCalledExactlyOnceWith(1, "user_now");
    expect(h.claimInviteForEmail).toHaveBeenCalledWith("op@example.com", "user_now", { operator: true });
    // A first sign-in replaces nothing, so it is not reported.
    expect(errors).not.toHaveBeenCalled();
  });

  it("is never linked for somebody whose verified email is not an operator's", async () => {
    h.rows = [admin("user_before")];
    h.currentUser.mockResolvedValue({ email: "someone@example.com" });
    expect((await resolveViewer()).isAdmin).toBe(false);
    expect(h.linkAdminClerkId).not.toHaveBeenCalled();
  });
});
