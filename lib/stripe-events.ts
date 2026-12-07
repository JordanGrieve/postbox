import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Which Stripe events have been applied, so a redelivery is applied once.
 * An active claim also holds the event's subscription id, serializing
 * different event ids for the same subscription until its current state has
 * been fetched and written.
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
 *  1. claimStripeEvent inserts the id and subscription id. A new row is ours
 *     to apply, and no other event for that subscription can pass.
 *  2. The handler applies it.
 *  3. markStripeEventDone stamps processed_at. A failure in 2 calls
 *     releaseStripeEvent instead, which deletes the claim, so Stripe's retry
 *     finds nothing and applies it then. A failure must never leave the event
 *     looking handled.
 *
 * A claim that was neither stamped nor released — the function was killed
 * between 1 and 3 — goes stale after STALE_CLAIM_SECONDS, and the next
 * delivery takes it over. Until then a second delivery
 * is told "busy" and answered with a retryable status, never a 200: Stripe
 * may treat a 200 on any delivery as the event done, and the first attempt
 * could still fail.
 */

/**
 * Longer than the serverless function's maximum run, so a live handler cannot
 * lose its per-subscription serialization lease while fetching from Stripe.
 */
const STALE_CLAIM_SECONDS = 900;

export type StripeEventClaim = "claimed" | "done" | "busy";

export async function claimStripeEvent(
  id: string,
  type: string,
  subscriptionId: string | null = null,
): Promise<StripeEventClaim> {
  // The partial unique index on stripe_events.subscription_id is a durable
  // per-subscription lock. Remove an abandoned claim first so a different
  // Stripe event can take over after a killed handler. With no subscription
  // id the comparison is against NULL, which matches no row, so only the
  // event's own stale claim goes. (A bare parameter tested for NULL has no
  // type Postgres can infer, so it is not written that way.)
  await db.execute(sql`
    DELETE FROM stripe_events
    WHERE processed_at IS NULL
      AND claimed_at < now() - (${STALE_CLAIM_SECONDS} * interval '1 second')
      AND (id = ${id} OR subscription_id = ${subscriptionId})
  `);
  /*
    One atomic insert claims both the event id and, when present, the
    subscription id. A conflicting event id or subscription id means another
    handler owns the work. The outer SELECT distinguishes an already-applied
    event from one that must be retried.
  */
  const res = await db.execute(sql`
    WITH claim AS (
      INSERT INTO stripe_events (id, type, subscription_id, claimed_at)
      VALUES (${id}, ${type}, ${subscriptionId}, now())
      ON CONFLICT DO NOTHING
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
