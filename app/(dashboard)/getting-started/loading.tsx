import { onboardingSteps } from "@/lib/onboarding";
import "../../skeleton.css";
import "@/components/mail/onboarding.css";

/*
  The steps of a workspace that has done nothing yet, which is who most people
  opening this page are. The list is the real one (lib/onboarding.ts), so a
  step added there is drawn here too.
*/
const STEPS = onboardingSteps(
  {
    hasFormTicket: false,
    hasAnyTicket: false,
    hasSentReply: false,
    autoReplyEnabled: false,
    hasPostalAddress: false,
    hasSubscriber: false,
    hasImportedList: false,
    hasSentNewsletter: false,
    hasTeammate: false,
    newslettersAvailable: true,
  },
  { inboundEmail: "your-business-k3f9@inbound.postbox.help" },
);

/**
 * /getting-started while the checklist's one query runs.
 *
 * Wears the real classes (.pbo-page, .pbo-card, .pbo-step) and the steps' own
 * words, painted over, so each is as tall as the step it becomes. It drew
 * four one-line steps until 10 Dec 2026; the real ones are up to 314px each
 * on a phone, so the first tap landed on a step that had moved.
 */
export default function GettingStartedLoading() {
  return (
    <div
      className="pbm-page pb-scroll pbk"
      role="status"
      aria-busy="true"
      aria-label="Loading your setup steps"
    >
      <div className="pbo-page" aria-hidden>
        <div className="pbo-card">
          <div className="pbo-head">
            <div className="pbo-title pbk-text pbk-words">Get set up</div>
            <div className="pbo-sub pbk-text pbk-words">4 short steps and your inbox is doing real work.</div>
            <div className="pbo-bar" />
          </div>
          <div className="pbo-steps">
            {STEPS.map((step) => (
              <div className="pbo-step" key={step.id}>
                <span className="pbo-check" />
                <span className="pbo-body">
                  <span className="pbo-step-title pbk-text pbk-words">
                    {step.title}
                    {step.optional && " · optional"}
                  </span>
                  <span className="pbo-detail pbk-text pbk-words">{step.detail}</span>
                  {step.address && (
                    <span className="pbo-address">
                      <span className="pbo-address-value pbk-text">{step.address}</span>
                      <span className="stg-button stg-button--secondary pbk-fill">Copy</span>
                    </span>
                  )}
                </span>
                <span className="stg-button pbo-do pbk-fill">Do it</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
