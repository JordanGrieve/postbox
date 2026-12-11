import "../../../../skeleton.css";
import "../../../../settings.css";
import "../../../../newsletter.css";
import "../../../../subscribers.css";

/** One per section on the page, in its words. */
const SOURCES = [
  {
    title: "From Substack",
    how: "In Substack, go to Settings, then Exports, and create an export. Upload the ZIP file it emails you as it is.",
    field: "Substack export (ZIP file)",
    button: "Import from Substack",
  },
  {
    title: "From Mailchimp",
    how: "In Mailchimp, open your profile, then Extras, then API keys, and create a key. We use it once to read your sent campaigns and do not keep it.",
    field: "Mailchimp API key",
    button: "Import from Mailchimp",
  },
  {
    title: "From Beehiiv, or HTML files",
    how: "Beehiiv does not export the text of your posts. Open each post's analytics page, choose Download HTML, and upload the files here. Any newsletter saved as an HTML file works the same way.",
    field: "HTML files",
    button: "Import HTML files",
  },
];

/**
 * /newsletters/import/issues. Wears the page's own classes and words, so the
 * header and the sources are laid out by the same rules as the real screen.
 * Until 10 Dec 2026 each source lacked its paragraph, so the first field was
 * 54px too high and every one after it further out.
 */
export default function ImportIssuesLoading() {
  return (
    <div className="pbm-page pb-scroll pbk" role="status" aria-busy="true" aria-label="Loading the import">
      <div className="nw" aria-hidden>
        <header className="nw-head">
          <div className="stg-button stg-button--secondary pbk-fill">← Newsletters</div>
          <div className="nw-head-row">
            <div className="nw-head-text">
              <div className="nw-title pbk-text pbk-words">Import past newsletters</div>
              <div className="nw-sub pbk-text pbk-words">
                From Substack, Mailchimp or Beehiiv. They appear in your list as imported, ready to read or reuse. Text
                comes across; pictures and formatting do not.
              </div>
            </div>
          </div>
        </header>
        <div className="psb-imp">
          {SOURCES.map((s) => (
            <div className="psb-imp-step" key={s.title}>
              <div className="psb-imp-h pbk-text pbk-words">{s.title}</div>
              <div className="psb-imp-meta pbk-text pbk-words">{s.how}</div>
              <div className="stg-field">
                <span className="stg-field-label pbk-text pbk-words">{s.field}</span>
                <span className="stg-input pbk-fill" style={{ height: 44 }} />
              </div>
              <span className="stg-button pbk-fill">{s.button}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
