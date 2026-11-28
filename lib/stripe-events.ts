import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Which Stripe events have been applied, so a redelivery is applied once.
 *
 * Stripe delivers at least once: a timeout on our side, a retry on theirs, or
 * the same event to two instances, and the handler runs twice. The webhook's
 * writes are full overwrites from the subscription as Stripe has it now
 * (app/api/webhooks/stripe), so a second run converges — but "converges" was
 * the only thing standing between a redelivery and a second write, and that
 * is an argument about today's handler rather than a property of the
 * endpoint. This makes it one.
 *
 * ── CLAIM, APPLY, STAMP ──
 *  1. claimStripeEvent inserts the id. A new row is ours to apply.
 *  2. The handler applies it.
 *  3. markStripeEventDone stamps processed_at. A failure in 2 calls
 *     releaseStripeEvent instead, which deletes the claim, so Stripe's retry
 *     finds nothing and applies it then. A failure must never leave the event
 *     looking handled.
 *
 * A claim that was neither stamped nor released — the function was killed
 * between 1 and 3 — goes stale after STALE_CLAIM_SECONDS, and the next
 * delivery takes it over in the same statement. Until then a second delivery
 * is told "busy" and answered with a retryable status, never a 200: Stripe
 * may treat a 200 on any delivery as the event done, and the first attempt
 * could still fail.
 */

/** Long past any real handler run; short against Stripe's retry schedule. */
const STALE_CLAIM_SECONDS = 120;

export type StripeEventClaim = "claimed" | "done" | "busy";

export async function claimStripeEvent(id: string, type: string): Promise<StripeEventClaim> {
  /*
    One statement. The insert claims a new id; ON CONFLICT re-claims a row
    only when it was never stamped and its claim is stale. The outer SELECT
    reads the row as it was BEFORE this statement (a data-modifying CTE's
    effects are invisible to the rest of its query), which is exactly what
    tells "already applied" from "somebody is applying it now".
  */
  const res = await db.execute(sql`
    WITH claim AS (
      INSERT INTO stripe_events (id, type, claimed_at)
      VALUES (${id}, ${type}, now())
      ON CONFLICT (id) DO UPDATE SET claimed_at = now()
        WHERE stripe_events.processed_at IS NULL
          AND stripe_events.claimed_at < now() - (${STALE_CLAIM_SECONDS} * interval '1 second')
      RETURNING id
    )
    SELECT
      EXISTS (SELECT 1 FROM claim) AS claimed,
      EXISTS (
        SELECT 1 FROM stripe_events
        WHERE id = ${id} AND processed_at IS NOT NULL
      ) AS done
  `);
  const row = res.rows[0] as { claimed: boolean; done: boolean } | undefined;
  if (!row) throw new Error("stripe_events claim returned no row");
  if (row.claimed) return "claimed";
  return row.done ? "done" : "busy";
}

/** The event was applied: a redelivery from now on is a no-op. */
export async function markStripeEventDone(id: string): Promise<void> {
  await db.execute(sql`
    UPDATE stripe_events SET processed_at = now() WHERE id = ${id}
  `);
}

/** Applying it failed: forget the claim so Stripe's retry applies it. */
export async function releaseStripeEvent(id: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM stripe_events WHERE id = ${id} AND processed_at IS NULL
  `);
}
