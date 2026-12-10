import "../../../skeleton.css";
import "./forms.css";

/**
 * /settings/forms.
 *
 * It once fell through to the General tab's theme grid. The shapes here are
 * the page's own — the title, the main form's card, "Add a form", and the
 * list of form cards — all in the real .pbf-* classes so nothing shifts when
 * the page swaps in. The page has no subtitle, so neither does this (it drew
 * one until 21 Nov 2026).
 */
export default function FormsLoading() {
  return (
    <div className="stg-wrap pbk" role="status" aria-busy="true" aria-label="Loading forms">
      <header className="stg-head" aria-hidden>
        <div className="stg-title pbk-text pbk-words">Forms</div>
      </header>

      <div className="pbf-card pbf-card--default" aria-hidden>
        <div className="pbf-row">
          <div className="pbf-main">
            <div className="pbf-name pbk-text pbk-words">Main form</div>
          </div>
          <div className="pbf-count pbk-text pbk-words">12 enquiries</div>
        </div>
      </div>

      <section className="pbf-new" aria-hidden>
        <div className="stg-h2 pbk-text pbk-words">Add a form</div>
        <div className="pbf-newform">
          <div className="pbf-label pbk-text pbk-words">What is it for?</div>
          <div className="pbf-newrow">
            <span className="pbf-input pbk-fill" style={{ flex: "1 1 auto" }} />
            <span className="stg-button pbk-fill">Create</span>
          </div>
          {/* The link is a 44px target (forms.css), so the line is as tall. */}
          <div className="pbf-hint" style={{ minHeight: "var(--tap-min, 44px)" }}>
            <span className="pbk-text pbk-words">Setup steps</span>
          </div>
        </div>
      </section>

      <section aria-hidden>
        <div className="stg-h2 pbk-text pbk-words">Your forms</div>
        <div className="pbf-list">
          {[0, 1].map((i) => (
            <div className="pbf-card" key={i}>
              <div className="pbf-row">
                <div className="pbf-main">
                  <span className="pbf-input pbf-input--name pbk-fill" style={{ display: "block" }} />
                </div>
                <div className="pbf-count pbk-text pbk-words">12 enquiries</div>
              </div>
              <div className="pbf-keyrow">
                <span className="pbf-key pbk-text">&nbsp;</span>
                <span className="stg-button stg-button--secondary pbk-fill">Revoke</span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
