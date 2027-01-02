import { notFound, redirect } from "next/navigation";
import { ButtonLink } from "@/components/Button";
import OnboardingChecklist from "@/components/mail/OnboardingChecklist";
import { OnboardingRestore } from "@/components/mail/OnboardingDismiss";
import { getOnboardingProgress } from "@/lib/onboarding-query";
import { resolveViewer } from "@/lib/viewer";

export const metadata = { title: "Getting started" };

/**
 * /getting-started — the setup checklist as a page of its own, from the
 * account menu (28 Nov 2026).
 *
 * Two people could not reach the checklist before this: anybody on a phone,
 * where the inbox's empty pane that holds it is not drawn, and anybody who
 * had pressed "Don't show this again", which hid it in that browser for good.
 * Here it is always shown, finished or not, and OnboardingRestore offers to
 * put it back in the inbox for the second group.
 *
 * Steps are derived from the workspace (lib/onboarding.ts), so this is the
 * same list the inbox shows, never a copy that can drift.
 */
export default async function GettingStartedPage() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");

  const progress = await getOnboardingProgress(viewer.workspace.id);
  // Null only when the workspace row vanished mid-request; a checklist
  // claiming a real workspace has done nothing would be worse than a 404.
  if (!progress) notFound();

  return (
    <div className="pbm-page pb-scroll">
      <div className="pbo-page">
        <OnboardingChecklist progress={progress} titleAs="h1" />
        <ButtonLink variant="tertiary" href="/getting-started/business">
          Answer the setup questions
        </ButtonLink>
        <OnboardingRestore />
      </div>
    </div>
  );
}
