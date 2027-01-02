"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/Button";
import LiveRegion from "@/components/LiveRegion";
import MailCardsSkeleton from "@/components/skeletons/MailCardsSkeleton";
import { useInboxLive } from "@/lib/use-inbox-live";
import { useTabNav } from "@/lib/use-tab-nav";
import { SOURCE_META } from "@/lib/theme";
import {
  heldSearch,
  holdList,
  keepHeldList,
  noteFocus,
  noteSearch,
  noteTabMove,
  restoreFocus,
  tabMoveInto,
} from "./held-list";
import { Icon, SearchIcon } from "./icons";
import type { MailRow } from "./types";
import type { InboxView } from "./types";

/**
 * The list pane (full width below 768px).
 *
 * ── TWO TABS, NOT ELEVEN FOLDERS ──
 * Jordan, 18 Nov 2026, from a mockup: the dashboard was "too complicated".
 * The list is the inbox and nothing else: "To reply" (open conversations)
 * and "Done" (closed ones), as two tabs at the top. They replace the nav's
 * eleven folders on a desktop and the phone's horizontally scrolling folder
 * strip. Stars, labels, the unread dot, the Awaiting and order tags and
 * swipe-to-archive went with the features behind them.
 *
 * The tabs and pagination are resolved on the server; the search box
 * refines the page that is already loaded.
 *
 * ── THE TAB SLIDE (14 Dec 2026) ──
 * One raised thumb under both tabs, moved with a transform, following
 * useTabNav's `shown` so it moves the moment a tab is tapped. If the list is
 * replaced part-way through, the new one finishes the same slide
 * (held-list.ts, tabMoveInto), so it reads as one movement.
 */
export default function MessageList({
  rows,
  view,
  counts,
  page,
  pageCount,
  total,
  selectedId,
  hideOnMobile = false,
  intro,
  held = false,
  pending = false,
}: {
  /**
   * Drawn by HeldMessageList as the stand-in while the next page's list
   * loads: it keeps the held list alive but never replaces it, and does not
   * check for new mail.
   */
  held?: boolean;
  /** The rows belong to another tab or page: skeleton cards instead. */
  pending?: boolean;
  /**
   * Drawn at the top of the list, above the first conversation: the setup
   * card on a phone (components/mail/OnboardingNext.tsx), which hides itself
   * above 768px. Inside the scroller, so it scrolls away with the cards.
   * Null when there is none, and left out where that is not known
   * (held-list.ts).
   */
  intro?: React.ReactNode;
  rows: MailRow[];
  view: InboxView;
  /** The two tab counts: open (To reply) and closed (Done). */
  counts: { toReply: number; done: number };
  page: number;
  pageCount: number;
  /** Real COUNT(*) for this tab — not the length of the loaded page. */
  total: number;
  selectedId?: number;
  /** True on a thread route, where the phone shows the thread instead. */
  hideOnMobile?: boolean;
}) {
  const [search, setSearch] = useState(() => heldSearch());
  // The tapped tab at once, and cards loading under it until it lands.
  const tabNav = useTabNav(view);
  const { shown, go } = tabNav;
  // Cards loading: a tab just tapped, or a held list showing another tab.
  const switching = tabNav.switching || pending;

  // A slide the previous list started and did not get to finish. Read once,
  // on mount: it is the animation this instance was born into. Cleared when
  // it ends, or tapping back to the first tab would replay it as a jump.
  const [carried, setCarried] = useState(() => tabMoveInto(view));

  // Keep the list live: new tickets used to appear only on manual reload.
  // Re-renders only when something changed (lib/use-inbox-live.ts). Skipped
  // while a thread is open: Thread runs the same check for the whole route,
  // and two on one page is just double the server work.
  useInboxLive(selectedId === undefined && !held);

  // What the next page's list falls back to while it loads (held-list.ts).
  useEffect(() => {
    if (held) return keepHeldList();
    return holdList({ rows, view, counts, page, pageCount, total, intro });
  }, [held, rows, view, counts, page, pageCount, total, intro]);

  // The focus moves from the list this one replaces before the browser paints.
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const list = root.current;
    restoreFocus(list);
    return () => noteFocus(list);
  }, []);

  useEffect(() => noteSearch(search), [search]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.subject.toLowerCase().includes(q) ||
        r.preview.toLowerCase().includes(q) ||
        (r.orderId ?? "").toLowerCase().includes(q)
      );
    });
  }, [rows, search]);

  const refined = search.trim() !== "";
  const viewQuery = view === "closed" ? "folder=closed&" : "";

  const tabs: { key: InboxView; label: string; count: number; href: string }[] = [
    { key: "inbox", label: "To reply", count: counts.toReply, href: "/inbox" },
    { key: "closed", label: "Done", count: counts.done, href: "/inbox?folder=closed" },
  ];

  return (
    // `pb-scroll` because on a phone the LIST is the scroller (mail.css moves
    // the overflow up from .pbm-list-scroll so the search and tabs scroll
    // away with the cards), and pb-scroll is what the drawer's scroll-lock
    // targets. Harmless on desktop, where the section does not scroll.
    <section
      ref={root}
      className="pbm-list pb-scroll"
      data-hide-mobile={hideOnMobile || undefined}
      aria-label="Message list"
    >
      <div className="pbm-list-head">
        {/* h2 beside an open conversation, whose customer name is the h1. */}
        {hideOnMobile ? (
          <h2 className="pbm-list-title">Inbox</h2>
        ) : (
          <h1 className="pbm-list-title">Inbox</h1>
        )}

        {/* Links, not buttons: each tab is its own URL, so a refresh, the
            back button and a shared link all land on the same tab. */}
        <nav
          className="pbm-tabs pbm-tabs--slide"
          aria-label="Inbox"
          data-view={shown}
          data-from={carried?.from}
        >
          {/* The raised part of the control. Drawn once and moved, so a
              switch slides rather than blinks. */}
          <span
            className="pbm-tab-thumb"
            aria-hidden
            style={carried ? { animationDelay: `-${carried.elapsed}ms` } : undefined}
            onAnimationEnd={() => setCarried(null)}
          />
          {tabs.map((t) => (
            <Link prefetch={false}
              key={t.key}
              href={t.href}
              onNavigate={(e) => {
                noteTabMove(shown, t.key);
                go(t.key, t.href)(e);
              }}
              className="pbm-tab"
              data-held-focus={t.key}
              data-on={shown === t.key || undefined}
              aria-current={shown === t.key ? "page" : undefined}
            >
              {t.label}
              {/* "To reply, 0", not "To reply0" (NVDA, 2 Dec 2026). The
                  tab is a flex row, and Chrome drops a space between flex
                  items from what it reads out; a hidden no-break space is
                  kept. tests/spoken-separators.test.tsx. */}
              <span className="pbm-sr">,&nbsp;</span>
              <span className="pbm-tab-count">{t.count}</span>
            </Link>
          ))}
        </nav>
        <LiveRegion className="pbm-sr">{switching && "Loading messages…"}</LiveRegion>

        <div className="pbm-search">
          <span className="pbm-search-icon" aria-hidden>
            <SearchIcon size={16} />
          </span>
          <input
            type="search"
            name="q"
            autoComplete="off"
            className="pbm-search-input"
            data-held-focus="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search messages"
            placeholder="Search messages…"
          />
        </div>

        {refined && !switching && (
          <p className="pbm-list-meta">
            {visible.length} of {rows.length} on this page
          </p>
        )}
      </div>

      <div
        className={`pbm-list-scroll pb-scroll${switching ? " pbk" : ""}`}
        aria-busy={switching || undefined}
      >
        {intro}
        {switching ? (
          <MailCardsSkeleton />
        ) : visible.length === 0 ? (
          <EmptyList
            view={view}
            search={search}
            refined={refined}
            hasAny={counts.toReply + counts.done > 0}
            onClear={() => setSearch("")}
          />
        ) : (
          visible.map((r) => (
            <MailCard
              key={r.id}
              row={r}
              selected={r.id === selectedId}
              href={`/tickets/${r.id}?${viewQuery}page=${page}`}
            />
          ))
        )}

        {pageCount > 1 && !switching && (
          <nav className="pbm-pager" aria-label="Message pages">
            {page > 1 ? (
              <Link prefetch={false} href={`/inbox?${viewQuery}page=${page - 1}`}>← Newer</Link>
            ) : (
              <span className="pbm-pager-off">← Newer</span>
            )}
            <span className="pbm-pager-pos">
              Page {page} of {pageCount}
            </span>
            {page < pageCount ? (
              <Link prefetch={false} href={`/inbox?${viewQuery}page=${page + 1}`}>Older →</Link>
            ) : (
              <span className="pbm-pager-off">Older →</span>
            )}
          </nav>
        )}
        {/* Read by the pager's absence too: one page of `total` is the
            whole tab. */}
        <span className="pbm-sr">
          {total} {total === 1 ? "conversation" : "conversations"}
        </span>
      </div>
    </section>
  );
}

/**
 * One conversation: who, when, what they said last, and where it came from.
 * The mockup's row, and nothing else.
 */
function MailCard({
  row,
  selected,
  href,
}: {
  row: MailRow;
  selected: boolean;
  href: string;
}) {
  const src = SOURCE_META[row.source];
  return (
    <Link prefetch={false}
      href={href}
      className="pbm-card"
      data-held-focus={`card-${row.id}`}
      data-selected={selected || undefined}
      aria-current={selected ? "true" : undefined}
    >
      <div className="pbm-card-top">
        <span className="pbm-card-name">{row.name}</span>
        <span className="pbm-card-time">{row.time}</span>
      </div>
      <div className="pbm-card-preview">
        {row.preview || "No messages on this conversation yet."}
      </div>
      <div className="pbm-card-from">from {src.label.toLowerCase()}</div>
    </Link>
  );
}

function EmptyList({
  view,
  refined,
  hasAny,
  onClear,
  search,
}: {
  view: InboxView;
  refined: boolean;
  hasAny: boolean;
  onClear: () => void;
  /** What they typed in the box above, so "search everything" can carry it. */
  search: string;
}) {
  const title = refined
    ? "Nothing matches"
    : !hasAny
      ? "No messages yet"
      : view === "inbox"
        ? "All caught up"
        : "Nothing done yet";
  const body = refined
    ? "Nothing on this page matches your search."
    : !hasAny
      ? "When someone fills in your contact form or emails you, the conversation appears here."
      : view === "inbox"
        ? "Nobody is waiting on a reply."
        : "Conversations you mark as done move here.";
  return (
    <div className="pbm-empty">
      <span className="pbm-empty-mark" aria-hidden>
        <Icon name={view === "closed" && !refined ? "check" : "mail"} size={26} />
      </span>
      <h2 className="pbm-empty-title">{title}</h2>
      <p className="pbm-empty-body">{body}</p>
      {refined ? (
        <div className="pbm-empty-actions">
          <Button variant="secondary" onClick={onClear}>
            Clear
          </Button>
          {/* The box filters THIS PAGE only; /search reads every message in
              the workspace. Offered at the point the page runs out. */}
          {search.trim() && (
            <ButtonLink
              variant="secondary"
              href={`/search?q=${encodeURIComponent(search.trim())}`}
            >
              Search everything
            </ButtonLink>
          )}
        </div>
      ) : (
        !hasAny && (
          <div className="pbm-empty-actions">
            <ButtonLink href="/settings/install">Connect your form</ButtonLink>
          </div>
        )
      )}
    </div>
  );
}
