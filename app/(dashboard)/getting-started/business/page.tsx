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
 * (needsSetupQuestions); after that it is a link on /getting-started, and
 * shows what is stored.
 */
export default async function SetupQuestionsPage() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const w = viewer.workspace;
  const stored = await getAutoReplyConfig(w.id);
  const { body, outOfHoursBody, businessHours, scheduleMode } = stored ?? DEFAULT_CONFIG;
  const firstTime = needsSetupQuestions(viewer);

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
          // Yes the first time, with the message under it. After that it is
          // whatever Settings says, so coming back cannot turn it on.
          autoReply={stored?.enabled ?? firstTime}
          message={scheduleMode === "out_of_hours" ? outOfHoursBody || body : body}
          closedMessage={scheduleMode === "always" ? outOfHoursBody : null}
          postalAddress={hasNewsletters(w.plan) ? (w.postalAddress ?? "") : null}
          firstTime={firstTime}
        />
      </div>
    </div>
  );
}
