import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agents } from "@/db/schema";
import { BETA_LIMITS } from "@/lib/pricing";
import { addInviteWithinSeats } from "@/lib/team-store";
import { freshInvite } from "@/lib/workspace";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * The seat limit under two invites at once (23 Dec 2026). The action used to
 * count and then insert, so both could take the last seat.
 */
describe("addInviteWithinSeats", () => {
  let ws: ThrowawayWorkspace;
  const invite = (label: string, email = testEmail(label)) =>
    addInviteWithinSeats({
      workspaceId: ws.id,
      email,
      limit: BETA_LIMITS.seats,
      invite: freshInvite().row,
    });
  const team = () => db.select().from(agents).where(eq(agents.workspaceId, ws.id));

  beforeAll(async () => {
    ws = await throwawayWorkspace("team-seats");
  });
  afterAll(async () => {
    await ws?.remove();
  });

  it("writes the invite as a member's, claimable, with its link's hash", async () => {
    expect(await invite("first")).toBe("added");
    const row = (await team()).find((a) => a.email !== ws.ownerEmail);
    expect(row?.role).toBe("member");
    expect(row?.clerkUserId).toMatch(/^INVITE_/);
    expect(row?.inviteTokenHash).not.toBeNull();
    expect(row!.inviteExpiresAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("puts an address on the team once, however many invites to it arrive together", async () => {
    const before = (await team()).length;
    // One address for all four: testEmail is different on every call.
    const email = testEmail("twice");
    const results = await Promise.all(Array.from({ length: 4 }, () => invite("twice", email)));
    expect(results.filter((r) => r === "added")).toHaveLength(1);
    expect(results.filter((r) => r === "already")).toHaveLength(3);
    expect(await team()).toHaveLength(before + 1);
  });

  it("never goes over the limit, however many arrive together", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, n) => invite(`race-${n}`)));
    expect(await team()).toHaveLength(BETA_LIMITS.seats);
    // The owner and the two invites above hold three of the seats already.
    expect(results.filter((r) => r === "added")).toHaveLength(BETA_LIMITS.seats - 3);
    expect(await invite("late")).toBe("full");
  });
});
