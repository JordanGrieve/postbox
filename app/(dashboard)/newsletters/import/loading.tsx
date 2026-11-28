import "../../../skeleton.css";
import "../../../settings.css";
import "../../../newsletter.css";
import "../../../subscribers.css";

/**
 * /newsletters/import.
 *
 * Wears the page's own classes (.nw-head, .psb-imp, .stg-field), so the
 * header and the first step are laid out by the same rules as the real
 * screen and the button does not move when it arrives.
 */
export default function ImportSubscribersLoading() {
  return (
    <div className="pbm-page pb-scroll pbk" role="status" aria-busy="true" aria-label="Loading the import">
      <div className="nw" aria-hidden>
        <header className="nw-head">
          <div className="stg-button stg-button--secondary nw-back pbk-fill" style={{ width: 96 }}>
            &nbsp;
          </div>
          <div className="nw-head-row">
            <div className="nw-head-text">
              <div className="nw-title pbk-text" style={{ width: 200 }}>
                &nbsp;
              </div>
              <div className="nw-sub pbk-text" style={{ width: 260, maxWidth: "100%" }}>
                &nbsp;
              </div>
            </div>
          </div>
        </header>
        <div className="psb-imp">
          <div className="psb-imp-step">
            <div className="psb-imp-h pbk-text" style={{ width: 80 }}>
              &nbsp;
            </div>
            <div className="stg-field">
              <span className="stg-field-label pbk-text" style={{ width: 64 }}>
                &nbsp;
              </span>
              <span className="pbk-fill" style={{ display: "block", height: 44, borderRadius: 10 }} />
            </div>
            <span className="stg-button pbk-fill" style={{ width: 132 }} />
          </div>
        </div>
      </div>
    </div>
  );
}
