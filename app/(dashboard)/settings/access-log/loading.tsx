import "../../../skeleton.css";

/**
 * /settings/access-log.
 *
 * The three summary tiles are a fixed, predictable layout and worth drawing
 * shape-for-shape in the real .stg-al-* classes. The visits below them are
 * not — a visit with a reason and a list of opened records is three times the
 * height of one without — so they are three equal blocks in the real list.
 */
export default function AccessLogLoading() {
  return (
    <div className="stg-wrap pbk" role="status" aria-busy="true" aria-label="Loading the access log">
      {/* Title with "What this log covers" beside it, as the page draws it.
          A subtitle bar stood here until 21 Nov 2026; that text moved into
          the button's modal on 17 Nov. */}
      <header className="stg-head stg-head--action" aria-hidden>
        <div className="stg-title pbk-text pbk-words">Access log</div>
        <span className="stg-button stg-button--secondary pbk-fill">What this log covers</span>
      </header>

      <section className="stg-section" aria-hidden>
        <div className="stg-al-tiles">
          {["Recorded visits", "Happening now", "Never observed to end"].map((words) => (
            <div className="stg-al-tile" key={words}>
              <div className="stg-al-tile-value pbk-text pbk-words">12</div>
              <div className="stg-al-tile-label pbk-text pbk-words">{words}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="stg-section" aria-hidden>
        <div className="stg-section-title pbk-text pbk-words">Every recorded visit</div>
        <div className="stg-section-sub pbk-text pbk-words">Most recent first.</div>
        <div className="stg-al-list">
          {[0, 1, 2].map((i) => (
            <div className="stg-al-visit pbk-fill" style={{ height: 240 }} key={i} />
          ))}
        </div>
      </section>
    </div>
  );
}
