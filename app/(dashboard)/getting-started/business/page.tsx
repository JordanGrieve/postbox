import { redirect } from "next/navigation";
import { DEFAULT_CONFIG } from "@/lib/auto-reply";
import { getAutoReplyConfig } from "@/lib/auto-reply-send";
import { DEFAULT_BUSINESS_HOURS } from "@/lib/business-hours";
import { hasNewsletters } from "@/lib/pricing";
import { needsSetupQuestions } from "@/lib/setup-answers";
import { resolveViewer } from "@/lib/viewer";
import { SettingsHeader } from "../../settings/rows";
import SetupQuestions from "./SetupQuestions";
import "../../../settings.css";

export const metadata = { title: "Tell us about your business" };

/**
 * /getting-started/business — the setup questions (2 Jan 2027).
 *
 * The inbox opens this once, for an owner nobody has asked
 * (needsSetupQuestions); after that it is a link on /getting-started. It
 * always shows what is stored, so coming back changes only what is changed.
 */
export default async function SetupQuestionsPage() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const w = viewer.workspace;
  const stored = await getAutoReplyConfig(w.id);
  const { body, outOfHoursBody, businessHours } = stored ?? DEFAULT_CONFIG;

  return (
    <div className="pbm-page pb-scroll">
      <div className="stg-wrap stg-ask-page">
        <SettingsHeader
          title="Tell us about your business"
          sub="Answer these and most of Postbox is set up for you. You can change any of it later in Settings."
        />
        <SetupQuestions
          name={w.name}
          siteBuilder={w.siteBuilder}
          hours={businessHours ?? DEFAULT_BUSINESS_HOURS}
          timezone={stored?.timezone ?? null}
          // Yes to begin with, with the message under it, until they have said.
          autoReply={stored?.enabled ?? true}
          message={body}
          closedMessage={outOfHoursBody}
          postalAddress={hasNewsletters(w.plan) ? (w.postalAddress ?? "") : null}
          firstTime={needsSetupQuestions(viewer)}
        />
      </div>
    </div>
  );
}
