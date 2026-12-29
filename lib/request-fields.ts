/**
 * Reading a public form POST: JSON or form-encoded, never a 500.
 *
 * Shared by the two ingest endpoints a client's own website posts to,
 * app/api/tickets/[id] (the contact form) and app/api/subscribe/[key] (the
 * newsletter sign-up). Each had its own identical copy of these until
 * 21 Nov 2026.
 *
 * app/api/subscribe-confirm keeps a form-only reader of its own on purpose:
 * only Postbox's own confirm page posts to it, as a plain HTML form.
 */
import type { RepeatedFields } from "./submission-fields";

export function isJsonRequest(req: Request): boolean {
  return (req.headers.get("content-type") ?? "").includes("application/json");
}

/**
 * A browser's own form submission, which wants a page back rather than JSON:
 * not a JSON body, and an Accept header that asks for HTML.
 */
export function wantsHtml(req: Request): boolean {
  return (
    !isJsonRequest(req) &&
    (req.headers.get("accept") ?? "").includes("text/html")
  );
}

/** JSON or form-encoded fields, as strings. An unparseable body gives {}. */
export async function readFields(req: Request): Promise<Record<string, string>> {
  return (await readFieldsAndRepeats(req)).fields;
}

/** More than fit in one line of a ticket, so a longer list ends in "…". */
const MAX_REPEATS = 250;

const UNTICKED = /^\s*(?:0|no|false|off)\s*$/i;

/**
 * The same, and every answer to a question that was answered more than once.
 *
 * A group of tick boxes posts one entry for each box ticked, all under one
 * name. `fields` holds the last of them, so until 29 Dec 2026 somebody who
 * ticked three services was read as wanting one. It still does: names, emails
 * and the spam trap are read from it, and joining those would refuse a real
 * person who typed their address twice.
 */
export async function readFieldsAndRepeats(
  req: Request,
): Promise<{ fields: Record<string, string>; repeats: RepeatedFields }> {
  const repeats = new Map<string, string[]>();
  const fields = await parseFields(req, repeats);
  for (const [name, given] of repeats) {
    // Many forms put a hidden "0" or "no" beside a single tick box, for when it
    // is not ticked. Beside a tick it is not an answer: "no, yes" is not consent.
    const single = given.length === 2 && !name.endsWith("[]");
    const ticked = single ? given.filter((v) => !UNTICKED.test(v)) : given;
    if (given.length === 1) repeats.delete(name);
    else repeats.set(name, (ticked.length > 0 ? ticked : given).filter((v) => v.trim() !== ""));
  }
  return { fields, repeats };
}

async function parseFields(
  req: Request,
  repeats: Map<string, string[]>,
): Promise<Record<string, string>> {
  if (isJsonRequest(req)) {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(body)) {
        if (v != null) out[k] = String(v);
      }
      return out;
    } catch {
      return {};
    }
  }
  // formData() THROWS on a body it cannot parse — text/plain, application/xml,
  // or no content-type at all — and these are public endpoints whose key is
  // embedded in the client's own page source. Unguarded, anyone who views
  // source could turn a malformed POST into a 500. Fall through to the same
  // empty result the JSON branch gives, and let the caller's validation
  // produce the honest 400.
  try {
    const form = await req.formData();
    const out: Record<string, string> = {};
    for (const [k, v] of form.entries()) {
      if (typeof v !== "string") continue;
      out[k] = v;
      const given = repeats.get(k);
      if (!given) repeats.set(k, [v]);
      else if (given.length < MAX_REPEATS) given.push(v);
    }
    return out;
  } catch {
    return {};
  }
}
