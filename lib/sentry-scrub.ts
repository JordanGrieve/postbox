/**
 * Strip secrets out of URLs before anything reaches Sentry.
 *
 * ── WHY ──
 * Several URLs in this product ARE the credential, or carry personal data:
 *
 *   /u/<token>             a subscriber's unsubscribe token (lib/newsletter.ts
 *                          unsubscribeUrl); anyone holding it can unsubscribe
 *                          them, and /u/<token>/confirm and /done carry it too
 *   /s/confirm?t=<token>   the double opt-in token (lib/subscribe.ts confirmUrl)
 *   /s/check?e=<email>     the address somebody just signed up with
 *   /s/<key>, /api/subscribe/<key>, /api/tickets/<key>
 *                          a workspace's ingestion key, in the path
 *   ?q=                    whatever was typed into search
 *   Clerk's __clerk_* query params, and OAuth code/state
 *
 * Sentry records request URLs on errors, page and request URLs as
 * transaction names and span descriptions, and fetch/navigation URLs as
 * breadcrumbs. Any of those would copy a token into a third-party store that
 * keeps it for months. This was an open item in AUDIT-REPORT.md until
 * 21 Nov 2026.
 *
 * ── HOW ──
 * scrubUrl rewrites the secret parts of any string in place and leaves the
 * rest, so "GET https://postbox.help/u/abc123?x=1" stays readable as
 * "GET https://postbox.help/u/[token]?x=1". The route templates Sentry often
 * uses already ("/u/[token]") are left alone, as are the fixed pages under
 * /s/ (check, confirm, done).
 *
 * scrubEvent applies it to the parts of an event that carry URLs: the
 * request, the transaction name, breadcrumbs, spans, contexts, tags, extra
 * and exception messages. NOT stack frames, whose file paths
 * (app/u/[token]/route.ts) are code, not data. That holds because every
 * exception's frames, logged or thrown, are read from a copy without its
 * message, whose lines the SDK's parser would otherwise take for frames
 * (lib/sentry-stacks.ts, 3 Dec 2026). Every one of those strings also loses
 * its email addresses and a failed query's values (scrubText, below).
 *
 * Pure, with no Sentry import, so it runs in the browser, Node and edge
 * configs alike and is unit-tested in tests/sentry-scrub.test.ts.
 */

const FILTERED = "[Filtered]";

/** Query parameters whose value is never sent. */
const SECRET_PARAMS = /([?&](?:t|e|token|key|email|q|code|state|__clerk_[A-Za-z_]*)=)[^&#\s"']*/g;

/** /u/<token>, /u/<token>/confirm, /u/<token>/done. */
const UNSUBSCRIBE = /\/u\/(?!\[)[^/?#\s"']+/g;

/** /s/<key>, but not the fixed /s/check, /s/confirm, /s/done pages. */
const HOSTED_SIGNUP = /\/s\/(?!\[|check\b|confirm\b|done\b)[^/?#\s"']+/g;

/** The public ingestion endpoints, keyed by the workspace's key. */
const SUBSCRIBE_API = /\/api\/subscribe\/(?!\[)[^/?#\s"']+/g;

/**
 * /api/tickets/<key> is contact-form ingestion. /api/tickets/<number>/reply
 * and /status are signed-in routes with a ticket id, which is not secret,
 * so only a non-numeric segment is a key.
 */
const TICKETS_API = /\/api\/tickets\/(?!\[|\d+(?:[/?#\s"']|$))[^/?#\s"']+/g;

export function scrubUrl(value: string): string {
  return value
    .replace(UNSUBSCRIBE, "/u/[token]")
    .replace(HOSTED_SIGNUP, "/s/[key]")
    .replace(SUBSCRIBE_API, "/api/subscribe/[key]")
    .replace(TICKETS_API, "/api/tickets/[key]")
    .replace(SECRET_PARAMS, `$1${FILTERED}`);
}

/**
 * ── PERSONAL DATA IN TEXT (2 Dec 2026) ──
 * console.error reaches Sentry since this date (lib/sentry-console.ts), and
 * the text of a logged error is not ours to choose. A provider's refusal can
 * quote the address it refused. Drizzle's DrizzleQueryError reads
 * "Failed query: <sql>\nparams: <values>", and the values are the row: an
 * address, a name, a message body. Everything after "params: " goes, to the
 * end of the string. A body can contain anything, so no stopping point inside
 * it can be trusted: an earlier version stopped at the next stack frame line,
 * and a blank line followed by "at 3pm tomorrow" ended the filter there.
 *
 * Letters, marks and digits of any script, since 3 Dec 2026: an ASCII-only
 * pattern let "x@bücher.de" through whole, and kept "jü" of
 * "jürgen@example.de". Marks count because a decomposed "ü" is a "u" and a
 * combining mark. An apostrophe counts before the @, where the RFC allows it
 * and names have one: "o'brien@example.com" used to leave "o'" behind. So
 * does the typographic one (U+2019) a phone keyboard types in its place.
 * And, since a later review that day, the other characters RFC 5322 lets a
 * local part hold (! # $ & * = ^ ` { | } ~): an address was split at the
 * first one the pattern did not know, and what came before it was sent.
 * "jane.doe=orders@…" kept "jane.doe=", and a forwarded (SRS) address,
 * "SRS0=…=example.com=jane@relay…", kept the original domain. Except / and
 * ?, which are what a URL is made of: with them, one address in a query took
 * the whole URL, and the route, with it. An address that really holds one is
 * vanishingly rare; a URL with an address in it is not.
 *
 * An address starts only where a run of the characters before an @ starts:
 * the start of the text, or just after a character that cannot be in one,
 * which group 1 keeps for the replacement. So a long run with no @ in it is
 * scanned once, not once from every position in it (a version that could
 * start anywhere took 19 s on 200 kB, and one bounded at 64 characters before
 * the @ still took 0.2 s on letters beyond ASCII). Labels stay bounded at the
 * RFC's 63. No lookbehind: this file runs in the browser too.
 *
 * Percent-encoded too, since a later review that day: a query built with
 * URLSearchParams writes the @ as %40, and a URL carried inside another
 * one's query (a sign-in's redirect) as %2540. "?login_hint=jane%40example.com"
 * went whole, because no parameter list can name every field an address
 * travels in. So the @ may be either, and a domain may hold the encoded
 * letters beyond ASCII ("b%C3%BCcher.de", "例え.中国"). The local part already
 * could. Each encoded byte counts as one towards a label's 63, and is never
 * the start of another encoded @: a domain that could run on through the
 * next one scanned to the end of the text from every encoded @ before it,
 * which the branch's review measured at 5 s on 200 kB. The ending takes only
 * encoded bytes beyond ASCII, so "%26x%3D1" after an address is kept.
 */
const EMAIL = /(^|[^\p{L}\p{M}\p{N}.!#$%&'*+=^_`{|}~’-])[\p{L}\p{M}\p{N}.!#$%&'*+=^_`{|}~’-]+(?:@|%(?:25)?40)(?:[\p{L}\p{M}\p{N}-]|%(?!(?:25)?40)[\dA-Fa-f]{2}){1,63}(?:\.(?:[\p{L}\p{M}\p{N}-]|%(?!(?:25)?40)[\dA-Fa-f]{2}){1,63})*\.(?:[\p{L}\p{M}]|%(?:25)?[89A-Fa-f][\dA-Fa-f]){2,63}/gu;
const QUERY_PARAMS = /(Failed query: [\s\S]*?\nparams: )[\s\S]*/g;

/** scrubUrl, then a failed query's values and every email address. */
export function scrubText(value: string): string {
  return scrubUrl(value)
    .replace(QUERY_PARAMS, `$1${FILTERED}`)
    .replace(EMAIL, "$1[email]");
}

/**
 * Every string inside a value, scrubbed; objects and arrays walked. An Error
 * keeps its name and message, which are not own enumerable fields and were
 * otherwise lost (a console breadcrumb carries the raw arguments).
 */
function scrubDeep(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrubText(value);
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  const out: Record<string, unknown> =
    value instanceof Error ? { name: value.name, message: scrubText(value.message) } : {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, depth + 1);
  return out;
}

/** The shape of the parts of a Sentry event or breadcrumb this touches. */
type Scrubbable = {
  message?: unknown;
  // A parameterized message (Sentry.parameterize, the logger) arrives here
  // instead of in `message`.
  logentry?: unknown;
  // A console line's fingerprint is its own text (lib/sentry-console.ts).
  fingerprint?: unknown;
  transaction?: unknown;
  request?: unknown;
  breadcrumbs?: unknown;
  spans?: unknown;
  contexts?: unknown;
  tags?: unknown;
  extra?: unknown;
  data?: unknown;
  description?: unknown;
  // A streamed span (Sentry 11's default): its URL is in the name, and the
  // url.* and http.* attributes.
  name?: unknown;
  attributes?: unknown;
  exception?: { values?: { value?: unknown }[] } | undefined;
};

/**
 * Scrub an error event, a breadcrumb or a streamed span, in
 * place, and return it. Typed generically so each Sentry hook keeps its own
 * type: `beforeSend: (e) => scrubEvent(e)`.
 */
export function scrubEvent<T>(event: T): T {
  if (event === null || typeof event !== "object") return event;
  const e = event as Scrubbable;
  // request.query_string arrives without its "?", so the parameter pattern
  // would not see its first name. Scrub it as the query it is.
  const req = e.request as { query_string?: unknown } | undefined;
  if (req && typeof req.query_string === "string") {
    req.query_string = scrubUrl(`?${req.query_string}`).slice(1);
  }
  for (const key of [
    "message",
    "logentry",
    "fingerprint",
    "transaction",
    "request",
    "breadcrumbs",
    "spans",
    "contexts",
    "tags",
    "extra",
    "data",
    "description",
    "name",
    "attributes",
  ] as const) {
    if (e[key] !== undefined) e[key] = scrubDeep(e[key]);
  }
  for (const v of e.exception?.values ?? []) {
    if (typeof v.value === "string") v.value = scrubText(v.value);
  }
  return event;
}
