import { TEMPLATE_KEYS, TEMPLATE_LABELS } from "@/lib/newsletter";
import { WELCOME_TOKENS } from "@/lib/welcome-tokens";
import "../../../skeleton.css";
import "../../../settings.css";
import "../../../newsletter.css";

/**
 * /newsletters/welcome.
 *
 * Wears the real .nw-* classes, so the header, the two columns, their padding
 * and the bar at the bottom are declared once, in app/newsletter.css, and
 * this cannot drift from the screen it stands in for. The labels are the
 * form's own words, painted over, so the look cards are as tall as theirs.
 */
export default function WelcomeNewsletterLoading() {
  return (
    <div className="pbm-page pb-scroll pbk" role="status" aria-busy="true" aria-label="Loading the welcome email">
      <div className="nw" aria-hidden>
        <header className="nw-head">
          {/* The real button's classes, so it is the button's size and the
              header does not move when the form arrives. */}
          <div className="stg-button stg-button--secondary pbk-fill">
            <span>←</span>
            Newsletter
          </div>
          <div className="nw-head-row">
            <div className="nw-head-text">
              <div className="nw-title pbk-text pbk-words">Welcome email</div>
              <div className="nw-sub pbk-text pbk-words">Goes out by itself the moment someone signs up.</div>
            </div>
            <div className="nw-onoff pbk-fill">
              <span>On — sending automatically</span>
              <span className="st-switch" />
            </div>
          </div>
        </header>

        <div className="nw-body">
          <div className="nw-form">
            <div className="nw-field">
              <span className="nw-label pbk-text pbk-words">Subject</span>
              <span className="stg-input pbk-fill" style={{ height: 44 }} />
            </div>
            <div className="nw-field">
              <span className="nw-label pbk-text pbk-words">Message</span>
              {/* The textarea's ten rows, as ten lines of its own type. */}
              <span className="stg-input stg-textarea pbk-fill" style={{ whiteSpace: "pre" }}>
                {Array.from({ length: 10 }, () => " ").join("\n")}
              </span>
              <div className="nw-insert">
                <span className="nw-insert-label pbk-text pbk-words">Insert:</span>
                {WELCOME_TOKENS.map((t) => (
                  <span key={t.stored} className="nw-chip pbk-fill">
                    + {t.insertLabel}
                  </span>
                ))}
              </div>
            </div>
            {/* A real fieldset and legend: a legend sits outside the
                fieldset's gap, so a div here was 8px out. */}
            <fieldset className="nw-field nw-fieldset">
              <legend className="nw-label pbk-text pbk-words">Look</legend>
              <div className="nw-looks">
                {TEMPLATE_KEYS.map((key) => (
                  <div className="nw-look" key={key}>
                    <span className="nw-look-pic pbk-fill" />
                    <span className="nw-look-name pbk-text pbk-words">{TEMPLATE_LABELS[key].name}</span>
                    <span className="nw-look-desc pbk-text pbk-words">{TEMPLATE_LABELS[key].description}</span>
                  </div>
                ))}
              </div>
            </fieldset>
            <div className="nw-field">
              <span className="nw-label pbk-text pbk-words">Picture · optional</span>
              <div className="nw-photo">
                <span className="nw-photo-icon pbk-fill" />
                <div className="nw-photo-text">
                  <div className="nw-photo-title pbk-text pbk-words">Add a photo</div>
                  <div className="nw-photo-help pbk-text pbk-words">
                    Paste a link to one on your website. Your shop front or a fresh bake works well.
                  </div>
                  <span className="stg-input pbk-fill" style={{ height: 44 }} />
                </div>
              </div>
            </div>
            {/* The products editor, with no products yet: label and button. */}
            <div className="nw-products">
              <div className="nl-field">
                <span className="nl-label pbk-text pbk-words">Products OPTIONAL</span>
                <span className="stg-button stg-button--secondary pbk-fill">Add a product</span>
              </div>
            </div>
          </div>

          <div className="nw-preview">
            <div className="nw-preview-head">
              <span className="nw-preview-title pbk-text pbk-words">What they’ll get</span>
              <div className="nw-seg pbk-fill">
                <span className="nw-seg-btn">With a name</span>
                <span className="nw-seg-btn">Without</span>
              </div>
            </div>
            <div className="nw-mail">
              <div className="nw-mail-head">
                <div className="nw-mail-from pbk-text pbk-words">Your business · replies@postbox.help</div>
                <div className="nw-mail-subject pbk-text pbk-words">Thanks for joining us</div>
              </div>
              {/* Shown until the client adds a photo and products of their own. */}
              <div className="nw-mail-sample">
                <span className="pbk-text pbk-words">
                  Sample photo and products. They show where yours go. Until you add your own under Picture and
                  Products, the email goes without a picture or products.
                </span>
              </div>
              <div className="nw-mail-frame pbk-fill" />
            </div>
          </div>
        </div>

        {/* The sticky bar: a status line, then Send me a test and Save. */}
        <footer className="nw-bar">
          <span className="nw-bar-status pbk-text pbk-words">Everything is saved.</span>
          <div className="nw-bar-actions">
            <span className="stg-button stg-button--secondary pbk-fill">Send me a test</span>
            <span className="stg-button pbk-fill">Save changes</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
