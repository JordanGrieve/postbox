import MailCardsSkeleton from "./MailCardsSkeleton";

/**
 * The inbox list, waiting: its title, the two tabs, the search box and the
 * cards. One component for the two routes that show the list, /inbox and a
 * cold load of /tickets/[id], so they cannot drift apart.
 *
 * The route that renders it imports app/skeleton.css, since components/ does
 * not import from app/ (tests/import-direction.test.ts).
 */
export default function MailListSkeleton({ hideOnMobile = false }: { hideOnMobile?: boolean }) {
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
        <span className="pbm-list-title pbk-text pbk-words">Inbox</span>
        <div className="pbm-tabs">
          <span className="pbm-tab pbk-fill" />
          <span className="pbm-tab pbk-fill" />
        </div>
        {/* .pbm-search is a fixed height, so nothing inside it can shift. */}
        <div className="pbm-search">
          <span
            className="pbm-search-icon pbk-fill"
            style={{ width: 16, height: 16, borderRadius: 5 }}
          />
          <span
            className="pbm-search-input pbk-text pbk-text--fixed"
            style={{ width: 128 }}
          >
            &nbsp;
          </span>
        </div>
      </div>

      <div className="pbm-list-scroll pb-scroll">
        <MailCardsSkeleton />
      </div>
    </section>
  );
}
