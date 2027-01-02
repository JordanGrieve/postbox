import { Suspense } from "react";
import HeldMessageList from "@/components/mail/HeldMessageList";
import MailListSkeleton from "@/components/skeletons/MailListSkeleton";
import "../../skeleton.css";

/**
 * /inbox — the two-pane mail skeleton.
 *
 * This used to be (dashboard)/loading.tsx, doubling as the generic dashboard
 * fallback. It moved down here when the thread route was split into slots: the
 * only route left leaning on the parent fallback is /tickets/[id], whose cold
 * load wants a THREE-pane skeleton and wants the list hidden on mobile —
 * neither of which is right for /inbox. See ../loading.tsx.
 *
 * This renders where the page's children render: inside `<main class="pb-main
 * pbm-main">`, which mail.css lays out as a flex ROW. So the skeleton is a
 * fragment of sibling panes, exactly like inbox/page.tsx — a wrapper div would
 * collapse the two panes into one column and shift the whole screen.
 *
 * The list is HeldMessageList: coming back from a conversation, the title, the
 * tabs and the search are already on screen and stay there, and only the cards
 * load (2 Jan 2027). With nothing to hold it is MailListSkeleton. It reads the
 * URL on the client, hence the Suspense, as in newsletters/loading.tsx.
 *
 * The right-hand pane is deliberately EMPTY. On /inbox it is either a static
 * "No thread open" message or, while setup is unfinished, the onboarding
 * checklist (inbox/page.tsx). Which one is not known until the page runs, so
 * a shimmering fake of either would be a guess that is wrong half the time;
 * an empty pane is right for both.
 */
export default function InboxLoading() {
  return (
    <>
      <Suspense fallback={<MailListSkeleton />}>
        <HeldMessageList />
      </Suspense>
      <section
        className="pbm-thread pbm-thread--empty pb-scroll"
        data-hide-mobile
        aria-hidden
      />
    </>
  );
}
