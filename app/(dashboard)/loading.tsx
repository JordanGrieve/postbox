import ConversationSkeleton from "@/components/skeletons/ConversationSkeleton";
import MailListSkeleton from "@/components/skeletons/MailListSkeleton";
import "../skeleton.css";

/**
 * The (dashboard) fallback, which in practice means one thing: the COLD load
 * of /tickets/[id].
 *
 * Every other route under (dashboard) ships its own closer loading.tsx —
 * /inbox, /search, /newsletters, /subscribers and every settings page — so
 * this file is reached only when someone opens a ticket URL directly, or
 * refreshes on one.
 *
 * It sits INSIDE the (dashboard) layout, so it only shows once that layout has
 * resolved the viewer and the mail counts. Before then the boundary is the
 * layout's own (app/(dashboard)/layout.tsx, AppGround).
 *
 * WHY IT IS NOT REACHED ON NAVIGATION
 *
 * /tickets/[id] deliberately has no loading.tsx of its own; its conversation
 * pane is a parallel-route slot with its own boundary (see
 * tickets/[id]/layout.tsx). On a client-side navigation the segment can emit a
 * shell immediately, so Next never falls back this far — measured on 16.2.10,
 * both /inbox → /tickets/1 and /tickets/1 → /tickets/2. If you ever see the
 * whole screen skeleton on a row click again, something has started awaiting
 * at the top of tickets/[id]/page.tsx and this file is what you are looking at.
 *
 * WHY IT MIRRORS THE THREAD ROUTE AND NOT THE INBOX
 *
 * On a cold /tickets/5, once the layout is in, this is the boundary shown, and
 * the thread route is three columns: the list, the conversation and the rail.
 * Drawing only two of them here, or leaving the list visible on a phone (the
 * real route passes `hideOnMobile` too), would mean a jump the moment the real
 * panes land.
 *
 * This renders where the page's children render: inside `<main class=
 * "pb-main pbm-main">`, which mail.css lays out as a flex ROW. So it is a
 * fragment of sibling panes — a wrapper div would collapse them into one
 * column and shift the whole screen.
 */
export default function DashboardLoading() {
  return (
    <>
      <MailListSkeleton hideOnMobile />
      <ConversationSkeleton />
    </>
  );
}
