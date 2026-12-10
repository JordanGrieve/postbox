"use client";

import { useSearchParams } from "next/navigation";
import "../skeleton.css";

/**
 * The console's main column while it loads: the header's title and the pane
 * under it, which depend on ?section.
 *
 * A server loading.tsx is not given the query string, so this one piece reads
 * it on the client, as the newsletters overview's rows do
 * (newsletters/OverviewRowsSkeleton.tsx). Until 10 Dec 2026 a refresh on
 * Billing drew the accounts table, then swapped the whole pane.
 */
const TITLES: Record<string, string> = {
  overview: "Overview",
  requests: "Requests",
  bugs: "Bug reports",
  billing: "Billing",
  deliverability: "Deliverability",
};

/** One section's column. Accounts is the console's default (admin/page.tsx). */
export function ConsolePane({ section }: { section: string | null }) {
  const title = section === null ? undefined : TITLES[section];
  return (
    <div className="pba-main">
      <header className="pba-header" aria-hidden>
        <div className="pba-htitles">
          <div className="pba-htitle pbk-text pbk-words">{title ?? "Accounts"}</div>
        </div>
      </header>

      <div className="pba-body">
        <div className="pba-content" aria-hidden>
          {title === undefined ? <Accounts /> : <Card />}
        </div>
      </div>
    </div>
  );
}

export default function ConsolePaneSkeleton() {
  return <ConsolePane section={useSearchParams().get("section")} />;
}

/** Every other section opens on one card. What is in it, only the page knows. */
function Card() {
  return (
    <div className="pba-card">
      <div className="pba-card-head">
        <div className="pba-card-title pbk-text" style={{ width: 160 }}>
          &nbsp;
        </div>
      </div>
      <div className="pbk-fill" style={{ height: 220, borderRadius: "var(--radius-12)" }} />
    </div>
  );
}

/** The four totals, the filters and the search, the table, "New account". */
function Accounts() {
  return (
    <>
      <div className="pba-kpis">
        {[
          ["Workspaces", "2 signed in"],
          ["Enquiries", "All time, every workspace"],
          ["Open enquiries", "20% of all enquiries"],
          ["Awaiting sign-in", "Every client has signed in"],
        ].map(([label, note]) => (
          <div key={label} className="pba-kpi">
            <div className="pba-kpi-label pbk-text pbk-words">{label}</div>
            <div className="pba-kpi-value pbk-text pbk-words">12</div>
            <div className="pba-kpi-note pbk-text pbk-words">{note}</div>
          </div>
        ))}
      </div>

      <div className="pba-tabrow">
        <div className="pba-tabs">
          {["All accounts", "Needs a look", "Active", "Awaiting sign-in", "No enquiries yet"].map((name) => (
            <span key={name} className="pba-tab pbk-fill">
              {name}
              <span>0</span>
            </span>
          ))}
        </div>
        {/* The bar goes INSIDE the real box: .pbk-fill's flex: none would
            cancel admin.css's full-width row on a phone. */}
        <span className="pba-tabsearch">
          <span className="pbk-fill" style={{ width: "100%", height: 44, borderRadius: "var(--radius-12)" }} />
        </span>
      </div>

      <div className="pba-table">
        <div className="pba-scroll">
          <div className="pba-grid pba-grid-accounts">
            <div className="pba-thead">
              <div className="pba-row pba-row-accounts pba-th">
                {["Company", "Owner", "Plan", "Enquiries", "Open", "Created", "Status"].map((name) => (
                  <div key={name}>
                    <span className="pbk-text pbk-words">{name}</span>
                  </div>
                ))}
                <div />
              </div>
            </div>
            <div className="pba-tbody">
              {ROWS.map((r, i) => (
                <div key={i} className="pba-row pba-row-accounts">
                  <div>
                    <div className="pba-cell-main pbk-text" style={{ width: r.name, maxWidth: "100%" }}>
                      &nbsp;
                    </div>
                    <div className="pba-cell-sub pbk-text" style={{ width: r.sub, maxWidth: "100%" }}>
                      &nbsp;
                    </div>
                  </div>
                  <div className="pba-td pbk-text" style={{ width: r.owner, maxWidth: "100%" }}>
                    &nbsp;
                  </div>
                  <div className="pba-td pbk-text" style={{ width: 64 }}>
                    &nbsp;
                  </div>
                  <div className="pba-num pbk-text" style={{ width: 28 }}>
                    &nbsp;
                  </div>
                  <div className="pba-num pbk-text" style={{ width: 20 }}>
                    &nbsp;
                  </div>
                  <div className="pba-td pbk-text" style={{ width: 72 }}>
                    &nbsp;
                  </div>
                  <div>
                    <span className="pba-pill pbk-fill">Active</span>
                  </div>
                  <div>
                    <span className="stg-button stg-button--secondary pbk-fill">Details</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="pba-card">
        <div className="pba-card-head">
          <div className="pba-card-title pbk-text pbk-words">New account</div>
        </div>
        <div className="pba-form">
          {/* .pbk-fill sets flex: none; the real inputs grow. */}
          <span className="pba-input pba-input-grow pbk-fill" style={{ flex: "2 1 220px", height: 44 }} />
          <span className="pba-input pba-input-grow pbk-fill" style={{ flex: "2 1 220px", height: 44 }} />
          <span className="stg-button pbk-fill">Create workspace</span>
        </div>
      </div>
    </>
  );
}

const ROWS = [
  { name: 148, sub: 186, owner: 176 },
  { name: 112, sub: 214, owner: 150 },
  { name: 176, sub: 168, owner: 188 },
];
