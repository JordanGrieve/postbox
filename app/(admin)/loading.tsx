import { Suspense } from "react";
import ConsolePaneSkeleton, { ConsolePane } from "./ConsolePaneSkeleton";
import "../skeleton.css";

/**
 * /admin — the operator console.
 *
 * This used to re-export the dashboard's loading state, which meant the dark
 * console flashed a light full-screen panel with a centred logo on it. It
 * draws the console's own shell instead.
 *
 * Renders inside `.pba-root` (which carries data-theme="dark"), so every token
 * resolves to the dark palette exactly as the real console does — the skeleton
 * is dark even when the operator's own workspace is on the light theme.
 *
 * The shell is here: the sidebar's brand, its six nav rows and the one
 * log-out button, in the real .pba-* classes so admin.css and console.css lay
 * it out. The column beside it depends on ?section (ConsolePaneSkeleton.tsx).
 *
 * The nav labels are static and known, but they are drawn as blocks rather
 * than as text: a nav row that reads "Accounts" but does not navigate is worse
 * than one that plainly says nothing yet.
 */
export default function AdminLoading() {
  return (
    <div className="pba-page pbk" role="status" aria-busy="true" aria-label="Loading the admin console">
      <div className="pba-shell">
        <div className="pba-side" aria-hidden>
          <div className="pba-brand">
            <span className="pba-brand-tile pbk-fill" />
            <span>
              <span className="pba-brand-name pbk-text pbk-words">Postbox</span>
              <span className="pba-brand-sub pbk-text pbk-words">Internal admin</span>
            </span>
          </div>

          <div className="pba-divider" />

          <div className="pba-nav">
            {["Overview", "Accounts", "Requests", "Bug reports", "Billing", "Deliverability"].map((name) => (
              <span key={name} className="pba-navrow">
                <span className="pba-navlabel">
                  <span className="pbk-text pbk-words">{name}</span>
                </span>
              </span>
            ))}
          </div>

          <div className="pba-side-foot">
            <div className="stg-button stg-button--secondary stg-button--wide pbk-fill">Log out of admin</div>
          </div>
        </div>

        <Suspense fallback={<ConsolePane section={null} />}>
          <ConsolePaneSkeleton />
        </Suspense>
      </div>
    </div>
  );
}
