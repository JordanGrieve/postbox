import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { resolveViewer } from "@/lib/viewer";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { recordOperatorAction } from "@/lib/operator-actions";
import { importIssueBatch } from "@/lib/newsletter-import-store";
import {
  ISSUES_PER_BATCH,
  NEWSLETTER_IMPORT_SOURCE_LABEL,
  normaliseIssue,
  type IssueBatchResult,
} from "@/lib/newsletter-import";

/**
 * POST /api/campaigns/import  (authed, JSON)
 *
 *   { source: "substack" | "html", issues: IssueInput[] }
 *
 * One batch of past newsletters, already taken out of the export by the
 * browser (a Substack ZIP is often over the request size limit, so the
 * browser opens it and sends only the posts). Everything the browser sends
 * is re-checked here: the HTML is converted on the server, every field is
 * validated, and the batch is counted before and after it is written
 * (lib/newsletter-import-store.ts). Mailchimp has its own route, because the
 * server reads it.
 *
 * Returns IssueBatchResult, or { error } with the batch left unwritten.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The JSON body: a full batch of the largest issues, and some framing. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const viewer = await resolveViewer();
  const workspace = viewer.workspace;
  if (!workspace) return json({ error: "Select a client workspace first." }, { status: 400 });

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return json({ error: "That batch is too large. Try again with fewer issues at a time." }, { status: 413 });
  }

  const limit = await rateLimitDurable(`newsletter-import:${workspace.id}`, { max: 120, windowMs: 10 * 60_000 });
  if (!limit.ok) return json({ error: "Too many uploads. Try again in a few minutes." }, { status: 429 });

  let body: { source?: unknown; issues?: unknown };
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return json({ error: "That batch is too large. Try again with fewer issues at a time." }, { status: 413 });
    }
    body = JSON.parse(text) as typeof body;
  } catch {
    return json({ error: "We could not read that upload. Try again." }, { status: 400 });
  }

  const source = body.source;
  if (source !== "substack" && source !== "html") {
    return json({ error: "Choose where these newsletters come from." }, { status: 400 });
  }
  if (!Array.isArray(body.issues) || body.issues.length === 0 || body.issues.length > ISSUES_PER_BATCH) {
    return json({ error: `Send between 1 and ${ISSUES_PER_BATCH} newsletters at a time.` }, { status: 400 });
  }
  // Each issue's HTML is capped at ISSUE_HTML_MAX inside normaliseIssue.
  const verdicts = body.issues.map((i) => normaliseIssue(i));

  const unrecorded = await recordOperatorAction(
    "operator_newsletters_imported",
    `Past newsletters imported from ${NEWSLETTER_IMPORT_SOURCE_LABEL[source]}: a batch of ${verdicts.length}`,
  );
  if (unrecorded) return json({ error: unrecorded }, { status: 503 });

  const outcome = await importIssueBatch(workspace.id, source, verdicts);
  if (!outcome.ok) {
    return json(
      { error: "We counted these newsletters before keeping them and the numbers did not match, so none of this batch was added. Try again." },
      { status: 500 },
    );
  }
  const result: IssueBatchResult = {
    imported: outcome.imported,
    alreadyHere: outcome.alreadyHere,
    empty: outcome.empty,
    invalid: outcome.invalid,
  };
  return json(result);
}
