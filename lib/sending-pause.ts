import "server-only";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { workspaces } from "@/db/schema";

/**
 * An operator's pause on one workspace's outbound mail: reading it and
 * setting it. What a pause STOPS is decided in lib/outbound-gate.ts and
 * enforced by checkOutbound in lib/outbound-gate-store.ts, which reads
 * `isSendingPaused` from here on every send.
 *
 * Only the console writes it (pauseSendingAction / resumeSendingAction in
 * app/(admin)/admin/actions.ts), and every write is recorded in admin_actions.
 */

/** Longest reason kept, the same cap recordAdminAction puts on a detail. */
export const PAUSE_REASON_MAX = 500;

/**
 * Whether this workspace's sending is paused right now.
 *
 * Read fresh every time rather than from the request's viewer: a pause has to
 * stop the very next send, including a sweep that loaded its campaign before
 * the operator pressed the button. A missing workspace reads as not paused;
 * nothing can be sent for a workspace that does not exist anyway.
 */
export async function isSendingPaused(workspaceId: number): Promise<boolean> {
  const [row] = await db
    .select({ pausedAt: workspaces.sendingPausedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return row?.pausedAt != null;
}

/**
 * Pause. Returns the row as it now is, or null when the workspace is gone or
 * was already paused.
 *
 * "Not already paused" is in the WHERE rather than checked first, so two
 * operators pressing it at once produce one pause and one "already paused",
 * not two log rows each believing they did it.
 */
export async function pauseWorkspaceSending(
  workspaceId: number,
  reason: string,
): Promise<{ id: number; name: string; sendingPausedAt: Date } | null> {
  const [row] = await db
    .update(workspaces)
    .set({
      sendingPausedAt: new Date(),
      sendingPausedReason: reason.trim().slice(0, PAUSE_REASON_MAX),
    })
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.sendingPausedAt)))
    .returning({
      id: workspaces.id,
      name: workspaces.name,
      sendingPausedAt: workspaces.sendingPausedAt,
    });
  if (!row?.sendingPausedAt) return null;
  return { id: row.id, name: row.name, sendingPausedAt: row.sendingPausedAt };
}

/**
 * Resume. Returns the row, or null when the workspace is gone or was not
 * paused. Same conditional-WHERE reasoning as the pause.
 */
export async function resumeWorkspaceSending(
  workspaceId: number,
): Promise<{ id: number; name: string } | null> {
  const [row] = await db
    .update(workspaces)
    .set({ sendingPausedAt: null, sendingPausedReason: null })
    .where(and(eq(workspaces.id, workspaceId), isNotNull(workspaces.sendingPausedAt)))
    .returning({ id: workspaces.id, name: workspaces.name });
  return row ?? null;
}
