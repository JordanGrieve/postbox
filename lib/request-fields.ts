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
import { isTicketField } from "./submission-fields";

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
    const answers = new Map<string, string[]>();
    for (const [k, v] of form.entries()) {
      if (typeof v !== "string") continue;
      const given = answers.get(k);
      if (!given || !mayRepeat(k)) answers.set(k, [v]);
      else if (given.length < MAX_TICKS && !given.includes(v)) given.push(v);
    }
    const out: Record<string, string> = {};
    for (const [k, given] of answers) out[k] = joinTicks(given);
    return out;
  } catch {
    return {};
  }
}

const MAX_TICKS = 50;

/**
 * A group of tick boxes posts one entry for each box ticked, all under one
 * name. Until 29 Dec 2026 only the last was kept, so somebody who ticked three
 * services was read as wanting one. A repeated name or email is not a group:
 * two addresses joined together are not an address, so the last still wins.
 */
function mayRepeat(name: string): boolean {
  return name.endsWith("[]") || !isTicketField(name);
}

/** Many forms put a hidden "0" before a tick box, for when it is not ticked. */
function joinTicks(given: string[]): string {
  if (given.length === 1) return given[0];
  return given.filter((v) => v.trim() !== "" && v !== "0").join(", ");
}
