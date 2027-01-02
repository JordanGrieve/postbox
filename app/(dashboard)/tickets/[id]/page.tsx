import { Suspense } from "react";
import { redirect } from "next/navigation";
import HeldMessageList from "@/components/mail/HeldMessageList";
import MessageList from "@/components/mail/MessageList";
import { parseId } from "@/lib/ids";
import { resolveViewer } from "@/lib/viewer";
import { TICKETS_PAGE_SIZE } from "@/lib/data";
import { conversationTitle } from "@/lib/page-metadata";
import {
  listMailPage,
  mailCounts,
  parseInboxView,
  ticketForView,
  toMailRow,
} from "../../queries";
// For the cards MessageList draws while a tab is switching, and the list
// skeleton HeldMessageList draws when it has nothing to hold.
import "../../../skeleton.css";

/*
  The subject and the person, not "Conversation" (2.4.2; 28 Nov 2026).
  ticketForView and resolveViewer are request-cached, so the thread slot's
  own read of this ticket is the same query. Metadata streams in Next 16
  (generate-metadata.md, "Streaming metadata"), so this does not hold up
  the list pane's synchronous shell (rule 2 below).
*/
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const id = parseId((await params).id);
  if (id === null) return { title: "Conversation" };
  const viewer = await resolveViewer();
  if (!viewer.workspace) return { title: "Conversation" };
  return { title: conversationTitle(await ticketForView(viewer.workspace.id, id)) };
}

/**
 * The `children` slot of /tickets/[id]: the 336px list pane, nothing else.
 *
 * The list lives here rather than in layout.tsx because it needs `folder`,
 * `page` and `label` from searchParams, and layouts do not receive them — they
 * are not re-rendered on navigation, so the values would go stale (see
 * node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/layout.md,
 * "Query params").
 *
 * THREE RULES THIS FILE MUST KEEP, or the list starts flashing again:
 *
 *  1. There is no `loading.tsx` in this folder. Adding one would make it the
 *     list's Suspense fallback, which is precisely the bug that was fixed.
 *
 *  2. The default export must NOT be `async` and must not `await` anything.
 *     The segment has to be able to emit a shell synchronously; the awaits
 *     happen inside <ListPane>, below, reached through a promise child. If
 *     this component awaits, the whole segment suspends with nothing to show,
 *     Next walks up to (dashboard)/loading.tsx, and every pane skeletons —
 *     measured, not assumed.
 *
 *  3. The promise child stays inside the Suspense below (14 Dec 2026). Rule 2
 *     alone was enough while links prefetched; once they stopped, the promise
 *     child itself suspended on every first click from /inbox and, with no
 *     boundary inside the new segment, fell through to (dashboard)/loading.tsx
 *     — the "wrong skeleton" Jordan saw. Reproduced in a scratch Next 16.4.6
 *     app with this route shape. The fallback is HeldMessageList: the list
 *     already on screen, with the clicked row selected.
 */
export default function TicketListPane({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ folder?: string; page?: string }>;
}) {
  // Unwrapped with .then() rather than awaited so ListPane takes a plain
  // number and this component stays synchronous. See rule 2 above.
  return (
    <Suspense fallback={<HeldMessageList hideOnMobile />}>
      {params.then((p) => <ListPane idParam={p.id} searchParams={searchParams} />)}
    </Suspense>
  );
}

async function ListPane({
  idParam,
  searchParams,
}: {
  idParam: string;
  searchParams: Promise<{ folder?: string; page?: string }>;
}) {
  // A non-integer id is a 404, but that is the thread slot's call to make —
  // it is the half that actually loads the ticket. Here it just means no row
  // is highlighted.
  const selectedId = parseId(idParam) ?? undefined;

  const { folder: folderParam, page: pageParam } = await searchParams;
  // To reply or Done; nothing else is offered (18 Nov 2026).
  const view = parseInboxView(folderParam);
  const page = Math.max(1, Number(pageParam) || 1);

  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const workspaceId = viewer.workspace.id;

  const counts = await mailCounts(workspaceId);
  const total = counts[view];
  const pageCount = Math.max(1, Math.ceil(total / TICKETS_PAGE_SIZE));
  // Clamped before the rows are read; see the same line in inbox/page.tsx.
  const shownPage = Math.min(page, pageCount);
  const rows = await listMailPage(workspaceId, view, shownPage);
  const now = new Date();

  return (
    <MessageList
      rows={rows.map((r) => toMailRow(r, now))}
      view={view}
      counts={{ toReply: counts.inbox, done: counts.closed }}
      page={shownPage}
      pageCount={pageCount}
      total={total}
      selectedId={selectedId}
      hideOnMobile
    />
  );
}
