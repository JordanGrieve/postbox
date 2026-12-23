import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { freshInvite } from "./workspace";

/**
 * Taking a seat on a team. lib/team.ts holds the rules and the words; this is
 * the write that keeps them when two invites arrive at once.
 *
 * ── WHY CHECKING FIRST IS NOT ENOUGH (23 Dec 2026) ──
 * The invite action read the team, saw four of five, and then inserted. Two
 * invites sent together could both see four, and the workspace had six
 * people. So the count and the insert are one statement, and each invite also
 * moves ONE usage_counters row on, only from the value it saw: the second
 * waits for the first's lock, finds the value has changed, and writes
 * nothing. It then asks again with a fresh count. The same fence as
 * takeNewsletterSlot in lib/newsletter-cap-store.ts, which says more; its
 * number is never read as a total.
 */

/** usage_counters.metric and .period for the fence. Seats have no month. */
const SEAT_SLOT_METRIC = "seat_slot";
const SEAT_SLOT_PERIOD = "all";

/** Every lost race has a winner, so a handful of tries is enough. */
const SEAT_ATTEMPTS = 5;

/**
 * Add a teammate's invite if the workspace has room under `limit`
 * (seatLimit in lib/team.ts). "full" when it has none, "busy" when every try
 * lost a race, "already" when the address is on this team: two invites to one
 * address sent together used to write two rows and use two seats. An invite
 * nobody has claimed holds a seat, as it does on screen.
 */
export async function addInviteWithinSeats(i: {
  workspaceId: number;
  email: string;
  limit: number;
  invite: ReturnType<typeof freshInvite>["row"];
}): Promise<"added" | "already" | "full" | "busy"> {
  for (let attempt = 0; attempt < SEAT_ATTEMPTS; attempt += 1) {
    const res = await db.execute(sql`
      WITH seats AS (
        SELECT count(*)::int AS used,
               count(*) FILTER (WHERE lower(a.email) = lower(${i.email}::text))::int AS same
        FROM agents a
        WHERE a.workspace_id = ${i.workspaceId}
      ),
      slot AS (
        INSERT INTO usage_counters AS held (workspace_id, metric, period, count, updated_at)
        SELECT ${i.workspaceId}::int, ${SEAT_SLOT_METRIC}::text, ${SEAT_SLOT_PERIOD}::text, 1, now()
        FROM seats
        WHERE seats.used < ${i.limit}::int AND seats.same = 0
        ON CONFLICT (workspace_id, metric, period) DO UPDATE
          SET count = held.count + 1, updated_at = now()
          WHERE held.count = (
            SELECT seen.count FROM usage_counters seen
            WHERE seen.workspace_id = ${i.workspaceId}
              AND seen.metric = ${SEAT_SLOT_METRIC}
              AND seen.period = ${SEAT_SLOT_PERIOD}
          )
        RETURNING 1 AS taken
      ),
      added AS (
        INSERT INTO agents
          (workspace_id, clerk_user_id, email, invite_expires_at, invite_token_hash)
        SELECT ${i.workspaceId}::int, ${i.invite.clerkUserId}::text, ${i.email}::text,
               ${i.invite.inviteExpiresAt.toISOString()}::timestamptz,
               ${i.invite.inviteTokenHash}::text
        FROM slot
        RETURNING id
      )
      SELECT (SELECT used FROM seats) AS used,
             (SELECT same FROM seats) AS same,
             (SELECT count(*)::int FROM added) AS added
    `);
    const row = res.rows[0] as { used: number; same: number; added: number };
    if (Number(row.added) > 0) return "added";
    if (Number(row.same) > 0) return "already";
    if (Number(row.used) >= i.limit) return "full";
  }
  return "busy";
}
