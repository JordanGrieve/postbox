import { Suspense } from "react";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/Button";
import { resolveViewer } from "@/lib/viewer";
import { lastCampaignSentAt } from "@/lib/campaign-send";
import { listSubscriberPage, parseStatus, statusCounts } from "../subscribers/queries";
import NewsletterRows, { readNewsletters } from "./NewsletterRows";
import { TabRowsSkeleton, type OverviewTab } from "./OverviewRowsSkeleton";
import OverviewTabs from "./OverviewTabs";
import People from "./People";
import { formatDay } from "./format-day";
import "../../newsletter.css";

export const metadata = { title: "Newsletter" };

/**
 * /newsletters — the overview, from Jordan's mockup (19 Nov 2026).
 *
 * What a client comes here to see, in the order they look for it: what this
 * is for, how many people signed up, when the last one went out, then either
 * the newsletters (the default tab) or the people (?tab=people). Writing one
 * is a button at the top that opens /newsletters/write; "Keep writing" and
 * "View" open a campaign there.
 *
 * The People tab is the subscriber list that was /subscribers and its own
 * row in the navigation ("we are removing subscribers and moving it into
 * there"); /subscribers redirects here.
 *
 * Server-rendered, both tabs: they are links, so each has its own URL and
 * survives a refresh and the back button.
 */
export default async function NewslettersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; status?: string; page?: string }>;
}) {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const workspace = viewer.workspace;

  const { tab: tabParam, status: statusParam, page: pageParam } = await searchParams;
  const tab: OverviewTab = tabParam === "people" ? "people" : "newsletters";
  const status = parseStatus(statusParam);
  const page = Math.max(1, Math.floor(Number(pageParam)) || 1);

  /*
    Only what the tab on screen draws (10 Dec 2026, "when changing tab it's
    very slow"). Both tabs used to read the campaigns, the welcome email and
    the sending gate, which is four reads in a row, and People shows none of
    them.

    Started here, before the tiles are awaited, so both go to the database
    together; awaited inside the Suspense below, so the head, the tiles and
    the tabs never wait for rows.
  */
  const people = tab === "people" ? listSubscriberPage(workspace.id, status, page) : null;
  const newsletters = people ? null : readNewsletters(workspace.id);
  // If the tiles' read throws, the child that awaits this never mounts.
  // Without a handler that would be an unhandled rejection on top.
  (people ?? newsletters)?.catch(() => {});

  const [counts, lastSent] = await Promise.all([
    statusCounts(workspace.id),
    lastCampaignSentAt(workspace.id),
  ]);

  return (
    <div className="pbm-page pb-scroll">
      <div className="nl-overview">
        <header className="nl-ov-head">
          <div>
            <h1 className="nl-ov-title">Newsletter</h1>
            <p className="nl-ov-sub">
              Send news and offers to people who signed up on your website.
            </p>
          </div>
          <div className="nl-ov-head-acts">
            <ButtonLink variant="secondary" href="/newsletters/import/issues">
              Import past newsletters
            </ButtonLink>
            <ButtonLink href="/newsletters/write">Write a newsletter</ButtonLink>
          </div>
        </header>

        <div className="nl-ov-tiles">
          <div className="nl-ov-tile">
            <p className="nl-ov-tile-label">People signed up</p>
            <p className="nl-ov-tile-value">{counts.subscribed.toLocaleString()}</p>
          </div>
          <div className="nl-ov-tile">
            <p className="nl-ov-tile-label">Last newsletter</p>
            <p className="nl-ov-tile-value">
              {lastSent ? formatDay(lastSent) : "None yet"}
            </p>
          </div>
        </div>

        <OverviewTabs tab={tab} people={counts.subscribed}>
          {/* Keyed by tab, so switching shows the skeleton instead of holding
              the other tab's rows until these arrive. */}
          <Suspense key={tab} fallback={<TabRowsSkeleton tab={tab} />}>
            {people && (
              <People
                workspaceName={workspace.name}
                counts={counts}
                data={people}
                status={status}
                page={page}
              />
            )}
            {newsletters && <NewsletterRows data={newsletters} />}
          </Suspense>
        </OverviewTabs>
      </div>
    </div>
  );
}
