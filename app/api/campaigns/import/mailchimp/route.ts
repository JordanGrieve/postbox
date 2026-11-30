import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { resolveViewer } from "@/lib/viewer";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { recordOperatorAction } from "@/lib/operator-actions";
import { importIssueBatch } from "@/lib/newsletter-import-store";
import { readMailchimpPage } from "@/lib/mailchimp-import";
import type { IssueBatchResult } from "@/lib/newsletter-import";

/**
 * POST /api/campaigns/import/mailchimp  (authed, JSON)
 *
 *   { apiKey, offset }
 *
 * One page of the client's sent Mailchimp campaigns, read and imported. The
 * browser asks again with `nextOffset` until it is null. The key is used for
 * this request's calls to Mailchimp and is neither stored nor logged
 * (lib/mailchimp-import.ts).
 *
 * Returns IssueBatchResult plus { total, nextOffset }, or { error }.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A page is up to eleven calls to Mailchimp.
export const maxDuration = 60;

export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const viewer = await resolveViewer();
  const workspace = viewer.workspace;
  if (!workspace) return json({ error: "Select a client workspace first." }, { status: 400 });

  const limit = await rateLimitDurable(`newsletter-import-mailchimp:${workspace.id}`, {
    max: 120,
    windowMs: 10 * 60_000,
  });
  if (!limit.ok) return json({ error: "Too many requests. Try again in a few minutes." }, { status: 429 });

  let body: { apiKey?: unknown; offset?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return json({ error: "We could not read that request. Try again." }, { status: 400 });
  }
  const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
  const offset = Number(body.offset ?? 0);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) {
    return json({ error: "We could not read that request. Try again." }, { status: 400 });
  }

  const page = await readMailchimpPage(apiKey, offset);
  if (!page.ok) return json({ error: page.error, field: "apiKey" }, { status: page.status });

  if (page.verdicts.length === 0) {
    return json({ imported: 0, alreadyHere: 0, empty: 0, invalid: 0, total: page.total, nextOffset: null });
  }

  const unrecorded = await recordOperatorAction(
    "operator_newsletters_imported",
    `Past newsletters imported from Mailchimp: a batch of ${page.verdicts.length}`,
  );
  if (unrecorded) return json({ error: unrecorded }, { status: 503 });

  const outcome = await importIssueBatch(workspace.id, "mailchimp", page.verdicts);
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
  return json({ ...result, total: page.total, nextOffset: page.nextOffset });
}
