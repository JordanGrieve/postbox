import "../../../skeleton.css";

/**
 * /settings/team, as the page draws it: the title with "Add new member"
 * beside it, the "N people" heading over the member rows, and the Postbox
 * access group with its one row (the link to the access log).
 *
 * ONE member row since 10 Dec 2026. It drew three, but most workspaces are
 * one person, and every row too many pushed the group below 75px down and
 * back up again. A second member arriving pushes it once.
 *
 * The row has no right-hand block: the only thing the page puts there is a
 * Remove button, and only the owner sees it, on rows other than their own.
 * The "Add someone" notice is left out too; it only appears on a full plan.
 */
export default function TeamLoading() {
  return (
    <div className="stg-wrap pbk" role="status" aria-busy="true" aria-label="Loading team">
      <header className="stg-head stg-head--action" aria-hidden>
        <div className="stg-title pbk-text pbk-words">Team</div>
        <span className="stg-button pbk-fill">Add new member</span>
      </header>

      <section className="stg-section" aria-hidden>
        <div className="stg-section-title pbk-text pbk-words">1 person</div>
        <ul className="stc-list">
          <li className="stc-row">
            <span className="stc-avatar pbk-fill" />
            <span className="stc-person">
              <span className="stc-name pbk-text pbk-words">hello@your-business.co.uk · Owner</span>
              <span className="stc-email pbk-text pbk-words">Has signed in</span>
            </span>
          </li>
        </ul>
      </section>

      <div className="stg-biz-group" aria-hidden>
        <div className="stg-biz-heading pbk-text pbk-words">Postbox access</div>
        <div className="stg-biz">
          <div className="stg-biz-row">
            <div className="stg-biz-label pbk-text pbk-words">Access log</div>
            <div className="stg-biz-body">
              <span className="stg-biz-value pbk-text pbk-words">
                Every time someone from Postbox opened your workspace
              </span>
            </div>
            <div className="stg-biz-side">
              <span className="stg-button stg-button--tertiary pbk-fill">View</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
