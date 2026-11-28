import { randomUUID } from "node:crypto";
import { eq, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { rateLimits, workspaces } from "@/db/schema";
import { inviteToken, provisionWorkspace } from "@/lib/workspace";

/**
 * A workspace that exists for one test file and is gone afterwards.
 *
 * Made the way an operator makes a client (provisionWorkspace with an INVITE_
 * placeholder owner), so the rows under test are the rows the product
 * writes. Every name and address carries a fresh UUID: the dev branch is
 * shared with the dev server and earlier runs, and a collision with any of
 * them would be a failure about the fixture, not the code.
 *
 * `remove()` deletes the workspace, which cascades to every table that
 * hangs off it (agents, subscribers, subscriber_imports, ...). rate_limits
 * is keyed by a text bucket rather than a foreign key, so the outbound
 * gate's buckets for this workspace are deleted by name as well. Call it in
 * afterAll; it is safe to call when setup failed half-way.
 */
export type ThrowawayWorkspace = {
  id: number;
  name: string;
  ownerEmail: string;
  /** The secret from the owner's invite link, which a claim must present. */
  ownerInviteSecret: string;
  remove: () => Promise<void>;
};

/** A unique lower-case address on a domain that cannot receive mail. */
export function testEmail(label: string): string {
  return `dbtest-${label}-${randomUUID()}@example.com`;
}

/** A unique stand-in for a real Clerk user id. */
export function testClerkId(): string {
  return `user_dbtest_${randomUUID()}`;
}

export async function throwawayWorkspace(label: string): Promise<ThrowawayWorkspace> {
  const name = `DB test ${label} ${randomUUID()}`;
  const ownerEmail = testEmail(`${label}-owner`);
  const { workspace, inviteSecret } = await provisionWorkspace({
    name,
    ownerEmail,
    clerkUserId: inviteToken(),
  });
  const id = workspace.id;
  const remove = async () => {
    await db.delete(rateLimits).where(like(rateLimits.bucket, `outbound:ws:${id}:%`));
    await db.delete(workspaces).where(eq(workspaces.id, id));
    const [left] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(workspaces)
      .where(eq(workspaces.id, id));
    if ((left?.n ?? 0) !== 0) {
      throw new Error(`Workspace ${id} was not deleted; remove it from the dev branch by hand.`);
    }
  };
  if (!inviteSecret) {
    await remove();
    throw new Error("provisionWorkspace made an INVITE_ owner without an invite secret.");
  }
  return {
    id,
    name,
    ownerEmail,
    ownerInviteSecret: inviteSecret,
    remove,
  };
}
