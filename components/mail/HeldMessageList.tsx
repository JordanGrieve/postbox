"use client";

import { useParams, useSearchParams } from "next/navigation";
import MailListSkeleton from "@/components/skeletons/MailListSkeleton";
import { parseId } from "@/lib/ids";
import MessageList from "./MessageList";
import { heldList } from "./held-list";
import { parseInboxView } from "./types";

/**
 * The list pane's Suspense fallback on /inbox and /tickets/[id] (14 Dec 2026):
 * the list that is already on screen, redrawn for the URL being loaded.
 *
 *  · same tab and page (a row click, or moving between conversations): the
 *    same rows, with the new one selected — nothing changes but the highlight;
 *  · another tab or page: the real title, tabs and search, the thumb sliding
 *    to the new tab, and skeleton cards where its rows will be;
 *  · nothing on screen to hold (a cold load, or arriving from Settings): the
 *    ordinary list skeleton.
 *
 * held-list.ts says why this exists rather than a skeleton.
 */
export default function HeldMessageList({
  hideOnMobile = false,
}: {
  /** True on a thread route, where the phone shows the thread instead. */
  hideOnMobile?: boolean;
}) {
  const params = useParams<{ id?: string }>();
  const search = useSearchParams();
  const held = heldList();

  if (!held) return <MailListSkeleton hideOnMobile={hideOnMobile} />;

  const view = parseInboxView(search.get("folder"));
  const page = Math.max(1, Number(search.get("page")) || 1);
  const selectedId = parseId(params.id) ?? undefined;
  // A page past the end is clamped by the server, so a held page that is
  // the last one still counts as the same page.
  const samePage = page === held.page || (page > held.pageCount && held.page === held.pageCount);
  const pending = view !== held.view || !samePage;

  return (
    <MessageList
      {...held}
      view={view}
      // The phone's setup card belongs to /inbox, and only while it holds
      // the list it was drawn with.
      intro={hideOnMobile ? undefined : held.intro}
      selectedId={selectedId}
      hideOnMobile={hideOnMobile}
      held
      pending={pending}
    />
  );
}
