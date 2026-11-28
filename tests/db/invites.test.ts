import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agents, workspaces } from "@/db/schema";
import { claimInviteForEmail, inviteToken, INVITE_PREFIX } from "@/lib/workspace";
import { INVITE_TTL_HOURS } from "@/lib/invite-expiry";
import { newInviteSecret } from "@/lib/invite-link";
import { setTrialStart } from "@/lib/trial-controls";
import { removeClerkUser } from "@/lib/clerk-sync";
import {
  testClerkId,
  testEmail,
  throwawayWorkspace,
  type ThrowawayWorkspace,
} from "./throwaway-workspace";

/**
 * Invites, the trial clock at first sign-in, and what happens to a workspace
 * when its only member's Clerk login is deleted (lib/workspace.ts,
 * lib/clerk-sync.ts). All of it is conditional SQL — `invite_expires_at >
 * now()`, GREATEST, NOT EXISTS inside an UPDATE, a data-modifying CTE — and
 * the unit suite could only read it.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

async function trialStart(workspaceId: number): Promise<Date> {
  const [row] = await db
    .select({ t: workspaces.trialStartedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  expect(row).toBeDefined();
  return row!.t;
}

async function agentsIn(workspaceId: number) {
  return db.select().from(agents).where(eq(agents.workspaceId, workspaceId));
}

/**
 * A teammate's invite row, written the way Settings → Team writes one: an
 * INVITE_ placeholder, an expiry, and the hash of its link's secret. Returns
 * the secret, which a claim has to present.
 */
async function inviteTeammate(
  workspaceId: number,
  email: string,
  expiresAt: Date,
): Promise<string> {
  const { secret, hash } = newInviteSecret();
  await db.insert(agents).values({
    workspaceId,
    clerkUserId: inviteToken(),
    email,
    role: "member",
    inviteExpiresAt: expiresAt,
    inviteTokenHash: hash,
  });
  return secret;
}

const made: ThrowawayWorkspace[] = [];
async function workspace(label: string): Promise<ThrowawayWorkspace> {
  const ws = await throwawayWorkspace(label);
  made.push(ws);
  return ws;
}

afterAll(async () => {
  for (const ws of made) await ws.remove();
});

describe("a provisioned workspace's invite", () => {
  it("is the owner's, and expires INVITE_TTL_HOURS from now", async () => {
    const before = Date.now();
    const ws = await workspace("invite-expiry");
    const [owner, ...others] = await agentsIn(ws.id);

    expect(others).toEqual([]);
    expect(owner.role).toBe("owner");
    expect(owner.clerkUserId.startsWith(INVITE_PREFIX)).toBe(true);
    expect(owner.inviteTokenHash).not.toBeNull();
    expect(owner.inviteExpiresAt).toBeInstanceOf(Date);
    const ttl = owner.inviteExpiresAt!.getTime() - before;
    // Within a minute of 48 hours: the app's clock and the row's are the
    // same clock here, so anything wider is a wrong TTL, not drift.
    expect(Math.abs(ttl - INVITE_TTL_HOURS * HOUR_MS)).toBeLessThan(60_000);
  });
});

describe("an expired invite", () => {
  let ws: ThrowawayWorkspace;
  let lateSecret: string;
  const late = testEmail("late");

  beforeAll(async () => {
    ws = await workspace("expired-invite");
    lateSecret = await inviteTeammate(ws.id, late, new Date(Date.now() - HOUR_MS));
  });

  it("cannot be claimed, even with its link's secret", async () => {
    // The right secret, so the refusal can only be the expiry.
    expect(await claimInviteForEmail(late, testClerkId(), { secret: lateSecret })).toBeNull();
  });

  it("and is left exactly as it was", async () => {
    const [row] = (await agentsIn(ws.id)).filter((a) => a.email === late);
    expect(row.clerkUserId.startsWith(INVITE_PREFIX)).toBe(true);
    expect(row.inviteExpiresAt!.getTime()).toBeLessThan(Date.now());
    expect(row.inviteTokenHash).not.toBeNull();
  });

  it("while an unexpired one for the same workspace can, once", async () => {
    const fresh = testEmail("fresh");
    const clerkId = testClerkId();
    const secret = await inviteTeammate(ws.id, fresh, new Date(Date.now() + HOUR_MS));

    // Not without the secret from its link.
    expect(await claimInviteForEmail(fresh, clerkId)).toBeNull();

    const claimed = await claimInviteForEmail(fresh, clerkId, { secret });
    expect(claimed?.clerkUserId).toBe(clerkId);
    expect(claimed?.inviteExpiresAt).toBeNull();
    expect(claimed?.inviteTokenHash).toBeNull();

    // The link is spent: nothing is left to claim with it.
    expect(await claimInviteForEmail(fresh, testClerkId(), { secret })).toBeNull();
  });
});

describe("the owner's first sign-in starts the trial, and never shortens it", () => {
  it("moves a trial that started when the operator made the workspace to now", async () => {
    const ws = await workspace("trial-now");
    const weekAgo = new Date(Date.now() - 7 * DAY_MS);
    expect(await setTrialStart(ws.id, weekAgo)).not.toBeNull();

    const before = Date.now();
    const claimed = await claimInviteForEmail(ws.ownerEmail, testClerkId(), {
      secret: ws.ownerInviteSecret,
    });
    expect(claimed?.role).toBe("owner");

    const started = (await trialStart(ws.id)).getTime();
    expect(started).toBeGreaterThan(before - 60_000);
    expect(started).toBeLessThan(Date.now() + 60_000);
  });

  it("keeps a trial an operator moved forward before anybody signed in (GREATEST)", async () => {
    const ws = await workspace("trial-greatest");
    const granted = new Date(Date.now() + 10 * DAY_MS);
    expect(await setTrialStart(ws.id, granted)).not.toBeNull();

    const claimed = await claimInviteForEmail(ws.ownerEmail, testClerkId(), {
      secret: ws.ownerInviteSecret,
    });
    expect(claimed?.role).toBe("owner");

    // timestamptz keeps microseconds; a JS Date keeps milliseconds.
    expect(Math.abs((await trialStart(ws.id)).getTime() - granted.getTime())).toBeLessThan(1000);
  });
});

describe("a deleted Clerk login, and the workspace it leaves behind", () => {
  let ws: ThrowawayWorkspace;
  const ownerClerkId = testClerkId();

  beforeAll(async () => {
    ws = await workspace("clerk-deleted");
    expect(
      await claimInviteForEmail(ws.ownerEmail, ownerClerkId, { secret: ws.ownerInviteSecret }),
    ).not.toBeNull();
  });

  it("removes that person's agent row and keeps the workspace", async () => {
    const removed = await removeClerkUser(ownerClerkId);
    expect(removed).toEqual({
      workspaceId: ws.id,
      promotedOwner: false,
      noMembersLeft: true,
      adminUnlinked: false,
    });

    expect(await db.select().from(agents).where(eq(agents.clerkUserId, ownerClerkId))).toEqual([]);
    const [still] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, ws.id));
    expect(still?.id).toBe(ws.id);
  });

  it("makes the next teammate to sign in its owner, without restarting the trial", async () => {
    const before = await trialStart(ws.id);
    const mate = testEmail("heir");
    const secret = await inviteTeammate(ws.id, mate, new Date(Date.now() + HOUR_MS));

    const adopted = await claimInviteForEmail(mate, testClerkId(), { secret });
    expect(adopted?.role).toBe("owner");
    expect((await trialStart(ws.id)).getTime()).toBe(before.getTime());
  });
});
