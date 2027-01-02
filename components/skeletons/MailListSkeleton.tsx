import { SearchIcon } from "@/components/mail/icons";
import type { InboxView } from "@/components/mail/types";
import MailCardsSkeleton from "./MailCardsSkeleton";

/** As wide as a count of two figures, so the tab's name stays put when it comes. */
const COUNT = (
  <span className="pbm-tab-count" style={{ visibility: "hidden" }}>
    00
  </span>
);

/**
 * The inbox list, waiting: its title, the two tabs, the search box and the
 * cards. One component for the two routes that show the list, /inbox and a
 * cold load of /tickets/[id], so they cannot drift apart.
 *
 * Only the messages and the counts are being waited for, so only the cards
 * are painted over, and each count has its room kept. The title, the tabs'
 * names and the search box are the same for everybody and are drawn as they
 * are (Jordan, 2 Jan 2027). view is the tab being opened; leave it out where
 * the route cannot know.
 *
 * The route that renders it imports app/skeleton.css, since components/ does
 * not import from app/ (tests/import-direction.test.ts).
 */
export default function MailListSkeleton({
  view,
  hideOnMobile = false,
}: {
  view?: InboxView;
  hideOnMobile?: boolean;
}) {
  return (
    <section
      // pb-scroll, as MessageList: on a phone the list is the scroller.
      className="pbm-list pb-scroll pbk"
      data-hide-mobile={hideOnMobile || undefined}
      role="status"
      aria-busy="true"
      aria-label="Loading messages"
    >
      <div className="pbm-list-head" aria-hidden>
        <span className="pbm-list-title">Inbox</span>
        <div className="pbm-tabs">
          <span className="pbm-tab" data-on={view === "inbox" || undefined}>
            To reply
            {COUNT}
          </span>
          <span className="pbm-tab" data-on={view === "closed" || undefined}>
            Done
            {COUNT}
          </span>
        </div>
        <div className="pbm-search">
          <span className="pbm-search-icon">
            <SearchIcon size={16} />
          </span>
          <span className="pbm-search-input pbm-search-words">Search messages…</span>
        </div>
      </div>

      <div className="pbm-list-scroll pb-scroll">
        <MailCardsSkeleton />
      </div>
    </section>
  );
}
