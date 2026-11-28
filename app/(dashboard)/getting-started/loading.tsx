import "../../skeleton.css";
import "@/components/mail/onboarding.css";

/**
 * /getting-started while the checklist's one query runs.
 *
 * Wears the real classes (.pbo-page, .pbo-card, .pbo-step), so the card, its
 * padding and the row height come from onboarding.css and the steps land
 * where the real ones will. Four rows: the required steps a new workspace
 * has, which is what most people opening this page are looking at.
 */
export default function GettingStartedLoading() {
  return (
    <div
      className="pbm-page pb-scroll pbk"
      role="status"
      aria-busy="true"
      aria-label="Loading your setup steps"
    >
      <div className="pbo-page" aria-hidden>
        <div className="pbo-card">
          <div className="pbo-head">
            <div className="pbo-title pbk-text" style={{ width: 140 }}>
              &nbsp;
            </div>
            <div className="pbo-sub pbk-text" style={{ width: 240, maxWidth: "100%" }}>
              &nbsp;
            </div>
            <div className="pbo-bar" />
          </div>
          <div className="pbo-steps">
            {["62%", "48%", "55%", "44%"].map((w, i) => (
              <div className="pbo-step" key={i}>
                <span className="pbo-check" />
                <span className="pbo-body">
                  <span className="pbo-step-title pbk-text" style={{ width: w }}>
                    &nbsp;
                  </span>
                  <span className="pbo-detail pbk-text" style={{ width: "86%" }}>
                    &nbsp;
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
