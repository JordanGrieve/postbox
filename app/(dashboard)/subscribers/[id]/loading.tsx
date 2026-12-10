import "../../../subscribers.css";
import "../../../skeleton.css";

/**
 * /subscribers/[id].
 *
 * ── THE VERDICT'S BOX, AND NOT THE VERDICT ──
 * The page's first block after the person is the consent verdict, in red,
 * amber or green. Until 10 Dec 2026 nothing stood in for it, on the argument
 * that a coloured placeholder would flash a verdict this page does not know
 * yet, on the one screen where a wrong-coloured box is a claim about the law.
 * But its absence put every card below it 120px too high. So its box is drawn
 * with no data-tone, which is the only thing that colours it: the same grey
 * as every other bar. The status chip is neutral for the same reason.
 *
 * Below that, the three cards every subscriber has, as the page draws them:
 * Consent evidence (a note, then four facts), Subscription (four facts, no
 * note) and Lists (a row of list chips). The Suppressed card only appears for
 * a suppressed address and is left out.
 *
 * Everything follows the usual rule: real .psb-* classes, fills painted over
 * them by skeleton.css, no geometry restated.
 */
function Facts({ rows }: { rows: readonly (readonly [key: string, value: string])[] }) {
  return (
    <dl className="psb-facts">
      {rows.map(([key, value]) => (
        <div style={{ display: "contents" }} key={key}>
          <dt className="psb-fact-k">
            <span className="pbk-text pbk-words">{key}</span>
          </dt>
          <dd className="psb-fact-v">
            <span className="pbk-text pbk-words">{value}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function SubscriberDetailLoading() {
  return (
    <div className="pbm-page pb-scroll">
      <div className="psb-wrap pbk" role="status" aria-busy="true" aria-label="Loading subscriber">
        <div className="psb-col" aria-hidden>
          <span className="stg-button stg-button--secondary psb-to-people pbk-fill">← People</span>

          <header className="psb-identity">
            <span className="psb-avatar pbk-fill" />
            <span className="psb-identity-text">
              <span className="psb-identity-email pbk-text" style={{ width: 244, maxWidth: "100%" }}>
                &nbsp;
              </span>
              <span className="psb-identity-name pbk-text" style={{ width: 132 }}>
                &nbsp;
              </span>
            </span>
            <span className="psb-chip pbk-fill">Subscribed</span>
          </header>

          <div className="psb-banner pbk-fill">
            <p className="psb-banner-title">Consent on record</p>
            <p className="psb-banner-body">Method, timestamp and source are all present for this address.</p>
          </div>

          <section className="psb-card">
            <div className="psb-card-title pbk-text pbk-words">Consent evidence</div>
            <div className="psb-card-note pbk-text pbk-words">
              Captured once, at opt-in, and never rewritten. This is separate from the subscription dates below: those
              say since when they have been on the list, these say what you can show someone who asks.
            </div>
            <Facts
              rows={[
                ["Method", "Signup form"],
                ["Consented at", "2026-09-03 11:20:00 UTC"],
                ["Source", "https://your-business.co.uk"],
                ["IP address", "203.0.113.24"],
              ]}
            />
          </section>

          <section className="psb-card">
            <div className="psb-card-title pbk-text pbk-words">Subscription</div>
            <Facts
              rows={[
                ["Status", "Subscribed"],
                ["Source", "Website form"],
                ["Subscribed", "2026-09-03 11:20:00 UTC"],
                ["First seen", "2026-09-03 11:20:00 UTC"],
              ]}
            />
          </section>

          <section className="psb-card">
            <div className="psb-card-title pbk-text pbk-words">Lists</div>
            <div className="psb-chips">
              <span className="psb-listchip pbk-fill">Newsletter</span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
