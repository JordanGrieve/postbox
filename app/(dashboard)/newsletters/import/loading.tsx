import "../../../skeleton.css";
import "../../../settings.css";
import "../../../newsletter.css";
import "../../../subscribers.css";

/**
 * /newsletters/import.
 *
 * Wears the page's own classes (.nw-head, .psb-imp, .stg-field) and its
 * words, painted over, so the header and the first step are laid out by the
 * same rules as the real screen and the button does not move when it arrives.
 */
export default function ImportSubscribersLoading() {
  return (
    <div className="pbm-page pb-scroll pbk" role="status" aria-busy="true" aria-label="Loading the import">
      <div className="nw" aria-hidden>
        <header className="nw-head">
          <div className="stg-button stg-button--secondary pbk-fill">← People</div>
          <div className="nw-head-row">
            <div className="nw-head-text">
              <div className="nw-title pbk-text pbk-words">Import subscribers</div>
              <div className="nw-sub pbk-text pbk-words">
                From Mailchimp, Substack, Shopify, Kit or any CSV file. A ZIP export works as it is.
              </div>
            </div>
          </div>
        </header>
        <div className="psb-imp">
          <div className="psb-imp-step">
            <div className="psb-imp-h pbk-text pbk-words">Your file</div>
            <div className="stg-field">
              <span className="stg-field-label pbk-text pbk-words">CSV or ZIP file</span>
              <span className="stg-input pbk-fill" style={{ height: 44 }} />
            </div>
            <span className="stg-button pbk-fill">Check the file</span>
          </div>
        </div>
      </div>
    </div>
  );
}
