import "../../../../skeleton.css";
import "../../../../settings.css";
import "../../../../newsletter.css";
import "../../../../subscribers.css";

/**
 * /newsletters/import/issues. Wears the page's own classes, so the header and
 * the first source are laid out by the same rules as the real screen.
 */
export default function ImportIssuesLoading() {
  return (
    <div className="pbm-page pb-scroll pbk" role="status" aria-busy="true" aria-label="Loading the import">
      <div className="nw" aria-hidden>
        <header className="nw-head">
          <div className="stg-button stg-button--secondary nw-back pbk-fill" style={{ width: 128 }}>
            &nbsp;
          </div>
          <div className="nw-head-row">
            <div className="nw-head-text">
              <div className="nw-title pbk-text" style={{ width: 240 }}>
                &nbsp;
              </div>
              <div className="nw-sub pbk-text" style={{ width: 320, maxWidth: "100%" }}>
                &nbsp;
              </div>
            </div>
          </div>
        </header>
        <div className="psb-imp">
          {[0, 1, 2].map((i) => (
            <div className="psb-imp-step" key={i}>
              <div className="psb-imp-h pbk-text" style={{ width: 140 }}>
                &nbsp;
              </div>
              <div className="stg-field">
                <span className="stg-field-label pbk-text" style={{ width: 120 }}>
                  &nbsp;
                </span>
                <span className="pbk-fill" style={{ display: "block", height: 44, borderRadius: 10 }} />
              </div>
              <span className="stg-button pbk-fill" style={{ width: 168 }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
