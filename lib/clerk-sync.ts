import "server-only";
import { and, eq, ne, sql } from "drizzle-orm";
import { clerkClient } from "@clerk/nextjs/server";
import { db } from "@/db";
import { agents } from "@/db/schema";
import { getAgentByEmail } from "./data";
import { verifiedPrimaryEmail, type ClerkEmailCarrier } from "./clerk-email";

/**
 * The user's verified primary address as Clerk holds it NOW, "gone" if Clerk
 * no longer has the user, or null when the current primary is unverified.
 *
 * user.updated is applied from this, not from the event's payload, for the
 * reason the Stripe webhook re-reads its subscription: Svix does not promise
 * order, so an older event retried after a newer one would write the old
 * address back over the new (review, 28 Nov 2026). Reading the current state
 * makes every delivery converge on the same answer, whichever comes last.
 *
 * `getUser` is injectable so tests need no Clerk instance.
 */
export async function currentVerifiedEmail(
  clerkUserId: string,
  getUser: (id: string) => Promise<ClerkEmailCarrier> = async (id) =>
    (await clerkClient()).users.getUser(id),
): Promise<string | null | "gone"> {
  try {
    return verifiedPrimaryEmail(await getUser(clerkUserId));
  } catch (err) {
    // Deleted since the event was sent: user.deleted handles the row.
    if ((err as { status?: unknown } | null)?.status === 404) return "gone";
    throw err;
  }
}

/**
 * Keeping the agents table in step with Clerk, for app/api/webhooks/clerk.
 *
 * Before 28 Nov 2026 nothing did. A deleted Clerk user's agent row lived on,
 * so they kept getting every new-ticket notification (lib/notify.ts mails
 * every signed-in agent) and their address could not be invited anywhere else
 * (lib/team.ts refuses an address any agent holds). And an address changed in
 * Clerk never reached the row, because the viewer's fast path reads
 * agent.email and never asks Clerk again (lib/viewer.ts).
 *
 * Both operations are keyed on the Clerk user id and are idempotent: a
 * redelivered event finds nothing left to delete, or the address already
 * set, and changes nothing.
 */

/** The shape of a user.updated payload this reads. Structural, for tests. */
export type ClerkUserPayload = {
  id: string;
  primary_email_address_id: string | null;
  email_addresses: {
    id: string;
    email_address: string;
    verification: { status: string } | null;
  }[];
};

/**
 * The user's primary address, lower-cased, if it is verified — the same rule
 * as lib/clerk-email.ts applies at sign-in, read from the webhook's
 * snake_case payload. Null when there is no such address: an unverified
 * address must never be written onto a row, because the row's address is
 * what invites and notifications go to.
 */
export function verifiedPrimaryEmailFromPayload(user: ClerkUserPayload): string | null {
  const primary = user.email_addresses.find((e) => e.id === user.primary_email_address_id);
  if (!primary || primary.verification?.status !== "verified") return null;
  const email = primary.email_address.trim().toLowerCase();
  return email || null;
}

export type RemovedClerkUser = {
  /** The workspace whose agent row was deleted, or null if they had none. */
  workspaceId: number | null;
  /** Another signed-in member was made owner in their place. */
  promotedOwner: boolean;
  /** Nobody who has signed in is left in that workspace. */
  noMembersLeft: boolean;
  /** They were a Postbox operator, and their admin row was unlinked. */
  adminUnlinked: boolean;
};

/**
 * A Clerk user was deleted: take them out of every workspace.
 *
 * ── THE WORKSPACE STAYS ──
 * Deleting a login is not closing a business. If they were its only member
 * the workspace, its customer mail and its subscribers are kept exactly as
 * they were, and the console shows "Nobody can sign in" on it
 * (memberCount in lib/data.ts) for an operator to decide what happens next.
 *
 * ── OWNERSHIP PASSES ON ──
 * If they were the owner and someone else has signed in to the workspace,
 * the earliest of those becomes owner, in the same statement. Without that the
 * team is left with nobody allowed to remove anyone (checkRevoke in
 * lib/team.ts), and "every workspace has one owner" (db/schema.ts) quietly
 * stops being true. A pending invite never inherits it: nobody has proved
 * they own that address yet.
 *
 * ── AN OPERATOR IS UNLINKED, NOT REMOVED ──
 * Operator access is granted by the admins row's EMAIL, matched against a
 * verified address at sign-in (lib/viewer.ts); clerk_user_id there is a cache
 * of who last signed in with it. So the id is cleared and the row kept. A
 * deleted login can no longer match it, a new Clerk account proving the same
 * address is linked again on its first sign-in, and taking somebody's console
 * access away stays what it is now: a deliberate, audited action in the
 * console (removeAdminAction). Deleting the row from a webhook would let an
 * account deletion silently remove an operator — possibly the last one.
 *
 * agents.clerk_user_id is unique, so a user has at most one agent row.
 */
export async function removeClerkUser(clerkUserId: string): Promise<RemovedClerkUser> {
  /*
    One statement, so the delete and the hand-over cannot be separated by a
    failure. Every part of a data-modifying CTE reads the table as it was
    before the statement, so `agents` below still contains the deleted row;
    it is excluded by id rather than assumed gone.
  */
  const res = await db.execute(sql`
    WITH removed AS (
      DELETE FROM agents
      WHERE clerk_user_id = ${clerkUserId}
      RETURNING id, workspace_id, role
    ),
    heir AS (
      SELECT a.id
      FROM agents a
      JOIN removed r ON r.workspace_id = a.workspace_id
      WHERE r.role = 'owner'
        AND a.id <> r.id
        AND a.clerk_user_id NOT LIKE 'INVITE\\_%'
        AND a.clerk_user_id NOT LIKE 'SEED\\_%'
      ORDER BY a.id
      LIMIT 1
    ),
    promoted AS (
      UPDATE agents SET role = 'owner'
      WHERE id IN (SELECT id FROM heir)
      RETURNING id
    )
    SELECT
      r.workspace_id,
      EXISTS (SELECT 1 FROM promoted) AS promoted_owner,
      NOT EXISTS (
        SELECT 1 FROM agents a
        WHERE a.workspace_id = r.workspace_id
          AND a.id <> r.id
          AND a.clerk_user_id NOT LIKE 'INVITE\\_%'
          AND a.clerk_user_id NOT LIKE 'SEED\\_%'
      ) AS no_members_left
    FROM removed r
  `);
  const row = res.rows[0] as
    | { workspace_id: number; promoted_owner: boolean; no_members_left: boolean }
    | undefined;

  const unlinked = await db.execute(sql`
    UPDATE admins SET clerk_user_id = NULL
    WHERE clerk_user_id = ${clerkUserId}
    RETURNING id
  `);

  return {
    workspaceId: row ? Number(row.workspace_id) : null,
    promotedOwner: Boolean(row?.promoted_owner),
    noMembersLeft: Boolean(row?.no_members_left),
    adminUnlinked: unlinked.rows.length > 0,
  };
}

export type EmailSync = "updated" | "unchanged" | "taken";

/**
 * A Clerk user's verified primary address changed: put it on their agent row.
 *
 * "One address, one workspace" still holds. If any OTHER row holds the new
 * address — another member, a seed, or an invite that has not expired
 * (getAgentByEmail) — nothing is written and the collision is reported.
 * Writing it would put two rows on one address, and the next sign-in or
 * notification would pick between them. Their row keeps its old address
 * until the other one is dealt with; their sign-in is by Clerk id and is
 * unaffected either way.
 *
 * admins.email is deliberately not synced: it is what grants operator
 * access, and a webhook must not move that grant to a new address.
 */
export async function syncClerkUserEmail(
  clerkUserId: string,
  email: string,
): Promise<EmailSync> {
  if (await getAgentByEmail(email, { clerkUserId })) return "taken";
  // Keyed on the Clerk id alone, which is unique on agents: this can only
  // ever reach the one row that is this person's own.
  const updated = await db
    .update(agents)
    .set({ email })
    .where(and(eq(agents.clerkUserId, clerkUserId), ne(agents.email, email)))
    .returning({ id: agents.id });
  return updated.length > 0 ? "updated" : "unchanged";
}
