import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { activeWorkspace } from "@/lib/viewer";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { recordOperatorAction } from "@/lib/operator-actions";
import { subscriberExportCsv } from "@/lib/subscriber-export";

/**
 * GET /api/subscribers/export  (authed)
 *
 * The People tab's "Export subscribers": every subscriber and every blocked
 * address in the caller's active workspace, as CSV (lib/subscriber-export.ts).
 *
 * Scoped like /api/workspace/export: the workspace is the caller's own, or
 * the client an operator is inside, never an id from the request. An operator
 * doing this is recorded first and refused if the record cannot be written,
 * the same rule that route follows; a client taking their own list is
 * portability and is not logged.
 */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }

  const limit = await rateLimitDurable(`subscriber-export:${workspace.id}`, { max: 5 });
  if (!limit.ok) {
    return json({ error: "Too many exports. Try again in a minute." }, { status: 429 });
  }

  const unrecorded = await recordOperatorAction(
    "operator_subscribers_exported",
    "Subscriber list (CSV)",
  );
  if (unrecorded) return json({ error: unrecorded }, { status: 503 });

  const csv = await subscriberExportCsv(workspace.id);

  // Slugged so the filename cannot carry quotes or newlines into the header.
  const slug =
    workspace.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "workspace";
  const date = new Date().toISOString().slice(0, 10);

  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="postbox-${slug}-subscribers-${date}.csv"`,
      // Customer PII: never let a shared cache keep it.
      "cache-control": "no-store, private",
    },
  });
}
