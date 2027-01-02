import "server-only";
import { DEFAULT_CONFIG } from "./auto-reply";
import { getAutoReplyConfig, saveAutoReplyConfig } from "./auto-reply-send";
import { updateWorkspace } from "./data";
import type { SetupAnswers } from "./setup-answers";

/**
 * The setup questions — the writing half.
 *
 * Two statements, the workspace last, because that is the one that says the
 * questions have been answered. If it fails, the form says so and saving
 * again writes the same answers over themselves.
 *
 * The auto-reply keeps whatever the client had written: only whether it is
 * on, the hours and the time zone are asked.
 */
export async function saveSetupAnswers(workspaceId: number, answers: SetupAnswers): Promise<void> {
  const { autoReply, hours, timezone, name, siteBuilder, postalAddress } = answers;

  const stored = (await getAutoReplyConfig(workspaceId)) ?? DEFAULT_CONFIG;
  await saveAutoReplyConfig(workspaceId, {
    ...stored,
    enabled: autoReply,
    businessHours: hours,
    timezone,
  });

  await updateWorkspace(workspaceId, {
    name,
    siteBuilder,
    // Undefined when it was not asked, which Drizzle leaves out of the UPDATE.
    postalAddress,
    setupAskedAt: new Date(),
  });
}

export async function skipSetupQuestions(workspaceId: number): Promise<void> {
  await updateWorkspace(workspaceId, { setupAskedAt: new Date() });
}
