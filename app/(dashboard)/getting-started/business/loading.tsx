import { DEFAULT_BODY } from "@/lib/auto-reply";
import { DAY_SHORT, WEEK_ORDER } from "@/lib/business-hours";
import "../../../skeleton.css";
import "../../../settings.css";

/**
 * /getting-started/business, drawn as most people first see it: nothing
 * answered, and the instant reply's own words under Yes. The classes and the
 * words are the page's, painted over, so each answer is as tall as its own.
 */
export default function SetupQuestionsLoading() {
  return (
    <div className="pbm-page pb-scroll pbk" role="status" aria-busy="true" aria-label="Loading the setup questions">
      <div className="stg-wrap stg-ask-page" aria-hidden>
        <header className="stg-head">
          <div className="stg-title pbk-text pbk-words">Tell us about your business</div>
          <div className="stg-sub pbk-text pbk-words">
            Answer these and most of Postbox is set up for you. You can change any of it later in Settings.
          </div>
        </header>
        <div className="stg-biz-editor stg-ask-form">
          <Ask title="What’s your business called?">
            <Field />
          </Ask>
          <Ask title="What’s your website built with?">
            <Field />
            <span className="stg-field-hint pbk-text pbk-words">
              So we can show you how to connect its contact form.
            </span>
          </Ask>
          <Ask title="When are you open?">
            <div className="stg-biz-days">
              {WEEK_ORDER.map((d) => (
                <span className="stg-biz-day pbk-fill" key={d}>
                  {DAY_SHORT[d]}
                </span>
              ))}
            </div>
            <div className="stg-biz-times">
              <Labelled label="Opens" />
              <Labelled label="Closes" />
            </div>
            <Labelled label="Time zone" />
          </Ask>
          <Ask title="Send an instant reply to every new message?">
            <div className="stg-biz-choices">
              {["Yes, send this for me", "No, I’ll answer them myself"].map((label) => (
                <div className="stg-biz-choice" key={label}>
                  <span className="pbk-fill" style={{ width: "1.125rem", height: "1.125rem", borderRadius: "50%" }} />
                  <span className="stg-biz-choice-label">
                    <span className="pbk-text">{label}</span>
                  </span>
                </div>
              ))}
            </div>
            <div className="st-email">
              <div className="st-email-body">
                <span className="pbk-text">{DEFAULT_BODY}</span>
              </div>
            </div>
          </Ask>
        </div>
      </div>
    </div>
  );
}

function Ask({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="stg-ask">
      <div className="stg-ask-title pbk-text pbk-words">{title}</div>
      {children}
    </div>
  );
}

function Labelled({ label }: { label: string }) {
  return (
    <div className="stg-field">
      <span className="stg-field-label pbk-text pbk-words">{label}</span>
      <Field />
    </div>
  );
}

function Field() {
  return <span className="stg-input pbk-fill" style={{ height: 44 }} />;
}
