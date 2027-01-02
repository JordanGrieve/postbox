import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { DEFAULT_CONFIG } from "./auto-reply";
import { updateWorkspace } from "./data";
import type { SetupAnswers } from "./setup-answers";

/**
 * The setup questions — the writing half.
 *
 * One statement, so a save that fails has saved nothing: with two, somebody
 * told it had failed could skip and leave the auto-reply on.
 *
 * An auto-reply that exists keeps its message, its subject and when it goes
 * out. Only whether it is on, the hours and the time zone are asked.
 */
export async function saveSetupAnswers(workspaceId: number, answers: SetupAnswers): Promise<void> {
  const { name, siteBuilder, postalAddress, autoReply, hours, timezone } = answers;
  const first = DEFAULT_CONFIG;
  await db.execute(sql`
    WITH business AS (
      UPDATE workspaces SET
        name = ${name},
        site_builder = ${siteBuilder},
        postal_address = ${postalAddress === undefined ? sql`postal_address` : sql`${postalAddress}`},
        setup_asked_at = now()
      WHERE id = ${workspaceId}
      RETURNING id
    )
    INSERT INTO auto_replies (
      workspace_id, enabled, business_hours, timezone,
      subject, body, out_of_hours_body, delay, schedule_mode, skip_if_teammate_replied
    )
    SELECT
      id, ${autoReply}::boolean, ${JSON.stringify(hours)}::jsonb, ${timezone}::text,
      ${first.subject}::text, ${first.body}::text, ${first.outOfHoursBody}::text,
      ${first.delay}::text, ${first.scheduleMode}::text, ${first.skipIfTeammateReplied}::boolean
    FROM business
    ON CONFLICT (workspace_id) DO UPDATE SET
      enabled = excluded.enabled,
      business_hours = excluded.business_hours,
      timezone = excluded.timezone,
      updated_at = now()
    WHERE auto_replies.workspace_id = ${workspaceId}
  `);
}

export async function skipSetupQuestions(workspaceId: number): Promise<void> {
  await updateWorkspace(workspaceId, { setupAskedAt: new Date() });
}
