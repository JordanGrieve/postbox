"use server";

import { revalidatePath } from "next/cache";
import { recordOperatorAction } from "@/lib/operator-actions";
import { needsSetupQuestions, parseSetupAnswers, type SetupRefusal } from "@/lib/setup-answers";
import { saveSetupAnswers, skipSetupQuestions } from "@/lib/setup-store";
import { resolveViewer } from "@/lib/viewer";

/**
 * Both exports are public POST endpoints, callable with anything: the
 * workspace comes from the session, never from what was sent.
 */

export async function saveSetupAnswersAction(raw: unknown): Promise<{ ok: true } | SetupRefusal> {
  const { workspace } = await resolveViewer();
  if (!workspace) {
    return { ok: false, field: null, error: "Your session has ended. Sign in again, then try once more." };
  }

  const parsed = parseSetupAnswers(raw);
  if (!parsed.ok) return parsed;

  // A Postbox operator answering as the client is recorded first, or refused
  // (lib/operator-actions.ts).
  const unrecorded = await recordOperatorAction("operator_settings_changed", "Answered the setup questions");
  if (unrecorded) return { ok: false, field: null, error: unrecorded };

  await saveSetupAnswers(workspace.id, parsed.answers);
  // The business's name is in the navigation, on every page.
  revalidatePath("/", "layout");
  return { ok: true };
}

/** "Skip for now". Only for somebody being asked: anybody else has nothing to skip. */
export async function skipSetupQuestionsAction(): Promise<void> {
  const viewer = await resolveViewer();
  if (!viewer.workspace || !needsSetupQuestions(viewer)) return;
  await skipSetupQuestions(viewer.workspace.id);
}
