import { CAMPAIGN_TEMPLATES } from "@/lib/campaign-templates";
import { NEWSLETTER_MERGE_TOKENS } from "@/lib/newsletter";
import "../../../skeleton.css";
import "../../../newsletter.css";

/** One labelled box, as the composer's fields are. */
function Field({ label, help }: { label: string; help?: string }) {
  return (
    <div className="nl-field">
      <span className="nl-label pbk-text pbk-words">{label}</span>
      <span className="nl-input pbk-fill" />
      {help && <span className="nl-help pbk-text pbk-words">{help}</span>}
    </div>
  );
}

/**
 * /newsletters/write skeleton: the composer without its rail (the overview
 * at /newsletters is the list since 19 Nov 2026).
 *
 * A NEW campaign, which is also what the composer draws first when it is
 * opening an old one. Reuses the real .nl-* classes down to the fields, so
 * the cards' padding, gaps and collapse points are declared once and nothing
 * shifts when the composer swaps in. Until 10 Dec 2026 each card was one
 * block of a height measured at 1280px, so on a phone, where a card is
 * taller, every one below the first was in the wrong place.
 *
 * The cards under the preview (who gets it, when it goes) depend on the
 * campaign, so they are two plain boxes.
 */
export default function WriteNewsletterLoading() {
  return (
    <div className="pbm-page pb-scroll">
      <div
        className="nl-wrap pbk"
        data-rail="off"
        role="status" aria-busy="true"
        aria-label="Loading the newsletter"
      >
        <div className="nl-main" aria-hidden>
          <header className="nl-head">
            <div className="nl-head-text">
              <span className="stg-button stg-button--secondary pbk-fill">← Newsletters</span>
              <div className="nl-title pbk-text pbk-words">New campaign</div>
            </div>
            <div className="nl-head-actions">
              <span className="stg-button pbk-fill">Create draft</span>
            </div>
          </header>

          <div className="nl-grid">
            <div className="nl-col">
              <div className="nl-card">
                <div className="nl-card-title pbk-text pbk-words">Start from</div>
                <div className="nl-seg nl-seg--wrap">
                  {CAMPAIGN_TEMPLATES.map((t) => (
                    <span className="nl-seg-btn pbk-fill" key={t.key}>
                      {t.name}
                    </span>
                  ))}
                </div>
                <div className="nl-help pbk-text pbk-words">{CAMPAIGN_TEMPLATES[0]?.description}</div>
              </div>

              <div className="nl-card">
                <div className="nl-card-title pbk-text pbk-words">The email</div>
                <Field label="Campaign name" />
                <Field label="Subject line" help="0/200 characters." />
                <Field label="Preheader optional" />
                <Field label="Image OPTIONAL" />
                <div className="nl-field">
                  <span className="nl-label pbk-text pbk-words">Products OPTIONAL</span>
                  <span className="stg-button stg-button--secondary pbk-fill">Add a product</span>
                </div>
                <Field label="Layout" />
              </div>

              <div className="nl-card">
                <div className="nl-card-title pbk-text pbk-words">Body</div>
                <div className="nl-tokens">
                  {NEWSLETTER_MERGE_TOKENS.map((t) => (
                    <span className="nl-token pbk-fill" key={t.name}>
                      {t.label}
                    </span>
                  ))}
                </div>
                <div className="nl-field">
                  <span className="nl-label pbk-text pbk-words">Message</span>
                  {/* The textarea's fourteen rows, as lines of its own type. */}
                  <span className="nl-textarea pbk-fill" style={{ whiteSpace: "pre" }}>
                    {Array.from({ length: 14 }, () => " ").join("\n")}
                  </span>
                  <span className="nl-help pbk-text pbk-words">
                    400 of 20,000 characters. In Journal, the first paragraph is set as the headline — the preview
                    shows it.
</span>
                </div>
              </div>

              <div className="nl-card">
                <div className="nl-card-title pbk-text pbk-words">Audience</div>
                <div className="nl-help pbk-text pbk-words">Save the draft to count its audience.</div>
              </div>
            </div>

            <div className="nl-col">
              <div className="nl-card nl-card--preview">
                <div className="nl-preview-head">
                  <div className="nl-card-title pbk-text pbk-words">Preview</div>
                  <div className="nl-seg">
                    <span className="nl-seg-btn pbk-fill">Desktop</span>
                    <span className="nl-seg-btn pbk-fill">Mobile</span>
                  </div>
                </div>
                <div className="nl-envelope">
                  {[
                    ["Subject", "No subject yet"],
                    ["Preview line", "None — the inbox will scrape your opening words"],
                  ].map(([key, value]) => (
                    <p className="nl-env-row" key={key}>
                      <span className="nl-env-key">
                        <span className="pbk-text pbk-words">{key}</span>
                      </span>
                      <span className="nl-env-val">
                        <span className="pbk-text pbk-words">{value}</span>
                      </span>
                    </p>
                  ))}
                </div>
                <div className="nl-frame">
                  <div className="nl-iframe pbk-fill" />
                </div>
                <div className="nl-details">
                  <div className="nl-summary">
                    <span className="pbk-text pbk-words">Plain-text part (what text-only clients get)</span>
                  </div>
                </div>
              </div>
              <div className="pbk-fill" style={{ height: 146, borderRadius: 18 }} />
              <div className="pbk-fill" style={{ height: 400, borderRadius: 18 }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
