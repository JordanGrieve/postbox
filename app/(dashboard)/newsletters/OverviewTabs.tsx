"use client";

import Link from "next/link";
import LiveRegion from "@/components/LiveRegion";
import { useTabNav } from "@/lib/use-tab-nav";
import { TabRowsSkeleton, type OverviewTab } from "./OverviewRowsSkeleton";

/**
 * The two tabs on /newsletters, and whatever is under them.
 *
 * Links, not buttons: each tab is its own URL. The inbox's segmented tabs
 * (.pbm-tabs in mail.css), so both pages switch the same way. A tap selects
 * the tab and draws its skeleton at once; `children`, the server's rows,
 * come back when the navigation lands.
 */
export default function OverviewTabs({
  tab,
  people,
  children,
}: {
  tab: OverviewTab;
  /** How many are subscribed, for the count on the People tab. */
  people: number;
  children: React.ReactNode;
}) {
  const { shown, switching, go } = useTabNav(tab);
  const tabs = [
    { key: "newsletters", href: "/newsletters", label: "Newsletters", count: null },
    { key: "people", href: "/newsletters?tab=people", label: "People", count: people },
  ] as const;

  return (
    <>
      <nav className="pbm-tabs pbm-tabs--slide nl-ov-tabs" aria-label="Newsletter" data-view={shown}>
        {/* The raised part, drawn once and moved, so a switch slides. */}
        <span className="pbm-tab-thumb" aria-hidden />
        {tabs.map((t) => (
          <Link
            prefetch={false}
            key={t.key}
            href={t.href}
            onNavigate={go(t.key, t.href)}
            className="pbm-tab"
            data-on={shown === t.key || undefined}
            aria-current={shown === t.key ? "page" : undefined}
          >
            {t.label}
            {t.count !== null && (
              <>
                {/* "People, 104", not "People104": see MessageList. */}
                <span className="pbm-sr">,&nbsp;</span>
                <span className="pbm-tab-count">{t.count.toLocaleString()}</span>
              </>
            )}
          </Link>
        ))}
      </nav>
      <LiveRegion className="stg-sr-only">
        {switching && (shown === "people" ? "Loading people…" : "Loading newsletters…")}
      </LiveRegion>
      {switching ? <TabRowsSkeleton tab={shown} /> : children}
    </>
  );
}
