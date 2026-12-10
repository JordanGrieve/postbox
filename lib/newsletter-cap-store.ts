import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import type { PlanState } from "@/db/schema";
import { monthOf, newsletterCap } from "./newsletter-cap";
import { periodKey } from "./usage";

/**
 * The newsletter cap in SQL. lib/newsletter-cap.ts says what counts and why;
 * this counts it, and takes a place under it without two sends at once both
 * getting the last one. The sweep's own check is in lib/campaign-send.ts
 * (promoteDueScheduledCampaigns).
 */

/** The one plan state with a cap, for the statements that name it. */
export const CAPPED_PLAN = "beta" satisfies PlanState;

/** usage_counters.metric for the fence below. */
export const NEWSLETTER_SLOT_METRIC = "newsletter_slot";

/**
 * This workspace's newsletters for the month `when` is in, as a scalar
 * subquery.
 */
export function newslettersCounted(i: {
  workspaceId: number;
  when: Date;
  /** A campaign to leave out: the one being asked about. */
  exceptId?: number;
}): SQL {
  const { from, to } = monthOf(i.when);
  return sql`(
    SELECT count(*)::int FROM campaigns u
    WHERE u.workspace_id = ${i.workspaceId}
      AND u.id <> ${i.exceptId ?? 0}
      AND u.import_source IS NULL
      AND COALESCE(u.scheduled_at, u.sent_at) >= ${from.toISOString()}::timestamptz
      AND COALESCE(u.scheduled_at, u.sent_at) < ${to.toISOString()}::timestamptz
      AND (
        u.status IN ('scheduled', 'sending', 'sent')
        OR (u.status = 'failed' AND EXISTS (
          SELECT 1 FROM campaign_recipients ur
          WHERE ur.campaign_id = u.id
            AND ur.status IN ('sent', 'delivered', 'bounced', 'complained')
        ))
      )
  )`;
}

/**
 * Take a place under the cap: an INSERT that returns a row only when there is
 * one. It goes in a WITH in front of the UPDATE that arms the campaign, so
 * the check and the arming are one statement (neon-http has no interactive
 * transactions). A workspace with no cap gets no row and needs none.
 *
 * ── WHY COUNTING IS NOT ENOUGH ──
 * Two sends at the same moment each count from a snapshot without the other
 * in it, so both could see three of four. So each also moves ONE row on, in
 * usage_counters, and only from the value it saw: the second waits for the
 * first's lock, finds the value has changed, and gets no row. The caller then
 * asks again with a fresh count (scheduleCampaign). The row is a fence: its
 * number is never read as a total, so nothing can drift when a schedule is
 * cancelled.
 */
export function takeNewsletterSlot(i: {
  workspaceId: number;
  campaignId: number;
  when: Date;
}): SQL {
  const period = periodKey(i.when);
  const used = newslettersCounted({
    workspaceId: i.workspaceId,
    when: i.when,
    exceptId: i.campaignId,
  });
  return sql`
    INSERT INTO usage_counters AS held (workspace_id, metric, period, count, updated_at)
    SELECT w.id, ${NEWSLETTER_SLOT_METRIC}::text, ${period}::text, 1, now()
    FROM workspaces w
    WHERE w.id = ${i.workspaceId}
      AND w.plan = ${CAPPED_PLAN}
      AND ${used} < ${newsletterCap(CAPPED_PLAN)}::int
    ON CONFLICT (workspace_id, metric, period) DO UPDATE
      SET count = held.count + 1, updated_at = now()
      WHERE held.count = (
        SELECT seen.count FROM usage_counters seen
        WHERE seen.workspace_id = ${i.workspaceId}
          AND seen.metric = ${NEWSLETTER_SLOT_METRIC}
          AND seen.period = ${period}
      )
    RETURNING 1 AS taken
  `;
}

export type NewsletterUsage = { cap: number; used: number };

/**
 * Where a workspace stands against its cap in the month `when` is in, or null
 * when it has none. For saying so; takeNewsletterSlot is what decides.
 */
export async function newsletterUsage(
  workspaceId: number,
  when: Date,
  options: { exceptId?: number } = {},
): Promise<NewsletterUsage | null> {
  const res = await db.execute(sql`
    SELECT w.plan, ${newslettersCounted({ workspaceId, when, ...options })} AS used
    FROM workspaces w
    WHERE w.id = ${workspaceId}
  `);
  const row = res.rows[0] as { plan: PlanState; used: number } | undefined;
  if (!row) return null;
  const cap = newsletterCap(row.plan);
  return cap === null ? null : { cap, used: Number(row.used) };
}
