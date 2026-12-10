"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { STATUS_LABEL } from "../subscribers/labels";
import "../../subscribers.css";
import "../../skeleton.css";

/**
 * The part of the /newsletters skeleton below the tabs, which depends on the
 * tab: newsletter rows by default, the People filters and person rows on
 * ?tab=people (and on /subscribers, which redirects there).
 *
 * A server loading.tsx is not given the query string, so this one piece reads
 * it on the client. loading.tsx wraps it in Suspense with the newsletter rows
 * as the fallback, which is also what a build-time render without a query
 * string gets. Real .nl-ov-* and .psb-* classes, as everywhere else.
 */
export function CampaignRows() {
  return (
    <ul className="nl-ov-list" aria-hidden>
      {/* The welcome email is always the first row, so it is drawn in its own
          words, painted over; the rest are example lengths. */}
      {[
        ["Welcome email", "Sent automatically when someone signs up", "Edit"],
        ["Spring menu and opening hours", "Sent 3 Nov to 104 people", "View"],
        ["October news", "Sent 12 Oct to 98 people", "View"],
        ["Thank you for a great summer", "Sent 1 Sep to 96 people", "View"],
      ].map(([name, meta, act]) => (
        <li className="nl-ov-row" key={name}>
          <div className="nl-ov-row-text">
            <div className="nl-ov-row-name pbk-text pbk-words">{name}</div>
            <div className="nl-ov-row-meta pbk-text pbk-words">{meta}</div>
          </div>
          <div className="stg-button stg-button--secondary nl-ov-act pbk-fill">{act}</div>
        </li>
      ))}
    </ul>
  );
}

function PeopleRows() {
  return (
    <section className="nl-people" aria-hidden>
      {/* Import and Export, the row People opens with. It was missing here,
          so the filters were drawn where the buttons go and the whole list
          jumped down when the page arrived (Jordan, 30 Nov 2026: "its not
          the correct layout"). */}
      <div className="psb-tools">
        {/* The real labels, painted over, so each is exactly as wide. */}
        {["Import subscribers", "Export subscribers"].map((label) => (
          <span key={label} className="stg-button stg-button--secondary pbk-fill">
            {label}
          </span>
        ))}
      </div>
      {/* All, then one filter per subscriber status. */}
      <div className="psb-filters">
        {["All", ...Object.values(STATUS_LABEL)].map((name) => (
          <span className="psb-filter pbk-fill" key={name}>
            {name}
            <span className="psb-filter-count">0</span>
          </span>
        ))}
      </div>
      <ul className="psb-list">
        {[172, 204, 158, 188, 140].map((w, i) => (
          <li key={i}>
            <div className="psb-row">
              <span className="psb-avatar pbk-fill" />
              <span className="psb-person">
                <span className="psb-name pbk-text" style={{ width: w, maxWidth: "100%" }}>
                  &nbsp;
                </span>
                <span className="psb-email pbk-text" style={{ width: w + 40, maxWidth: "100%" }}>
                  &nbsp;
                </span>
              </span>
              {/* Consent, status, source and when, as each real row has. */}
              <span className="psb-meta">
                <span className="psb-consent pbk-fill">Consent ✓</span>
                <span className="psb-chip pbk-fill">Subscribed</span>
                <span className="psb-source pbk-text">Signup form</span>
                <span className="psb-when pbk-text">2d</span>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export type OverviewTab = "newsletters" | "people";

/**
 * One tab's rows, for a place that knows which tab: the page's Suspense
 * fallback, and OverviewTabs the moment a tab is tapped. Brings its own .pbk,
 * which every skeleton fill hangs off; loading.tsx has one further out.
 */
export function TabRowsSkeleton({ tab }: { tab: OverviewTab }) {
  return (
    <div className="pbk" aria-busy="true">
      {tab === "people" ? <PeopleRows /> : <CampaignRows />}
    </div>
  );
}

export default function OverviewRowsSkeleton() {
  const tab = useSearchParams().get("tab");
  // /subscribers redirects to the People tab, and shows this while it does:
  // its own URL has no ?tab, so until 10 Dec 2026 it drew newsletter rows.
  const onSubscribers = usePathname() === "/subscribers";
  return tab === "people" || onSubscribers ? <PeopleRows /> : <CampaignRows />;
}
