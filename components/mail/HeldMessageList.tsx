"use client";

import { useParams, useSearchParams } from "next/navigation";
import MailListSkeleton from "@/components/skeletons/MailListSkeleton";
import { parseId } from "@/lib/ids";
import { useMediaQuery } from "@/lib/use-media-query";
import MessageList from "./MessageList";
import { heldList } from "./held-list";
import { parseInboxView } from "./types";

/**
 * The list pane while its route loads: the Suspense fallback on
 * /tickets/[id] (14 Dec 2026), and /inbox's loading.tsx (2 Jan 2027, for "Done"
 * tapped beside an open conversation). It is the list that is already on
 * screen, redrawn for the URL being loaded.
 *
 *  · same tab and page (a row click, or moving between conversations): the
 *    same rows, with the new one selected — nothing changes but the highlight;
 *  · another tab or page: the real title, tabs and search, the thumb sliding
 *    to the new tab, and skeleton cards where its rows will be;
 *  · nothing on screen to hold (a cold load, or arriving from Settings): the
 *    ordinary list skeleton.
 *
 * hideOnMobile on a thread route, where a phone shows the thread instead.
 * held-list.ts says why this exists rather than a skeleton.
 */
export default function HeldMessageList({ hideOnMobile = false }: { hideOnMobile?: boolean }) {
  const params = useParams<{ id?: string }>();
  const search = useSearchParams();
  const held = heldList();
  const phone = useMediaQuery("(max-width: 768px)");

  const view = parseInboxView(search.get("folder"));
  if (!held) return <MailListSkeleton view={view} hideOnMobile={hideOnMobile} />;

  const page = Math.max(1, Number(search.get("page")) || 1);
  const selectedId = parseId(params.id) ?? undefined;
  // A page past the end is clamped by the server, so a held page that is
  // the last one still counts as the same page.
  const samePage = page === held.page || (page > held.pageCount && held.page === held.pageCount);
  // On a phone the setup strip goes above the cards. Until it is known
  // whether there is one, cards would move under the thumb as it arrived.
  const unsettled = phone && !hideOnMobile && held.intro === undefined;
  const pending = view !== held.view || !samePage || unsettled;

  return (
    <MessageList
      {...held}
      view={view}
      selectedId={selectedId}
      hideOnMobile={hideOnMobile}
      held
      pending={pending}
    />
  );
}
