/**
 * Reading a contact form we did not write.
 *
 * Pure: no database, no environment, no request. The ingestion routes call it
 * and nothing else does.
 *
 * ── WHY THIS EXISTS ──
 *
 * Both public ingestion endpoints read `fields.name`, `fields.email` and
 * `fields.message` by their exact spellings, and almost nobody's form uses
 * them. The two biggest platforms a small business is actually on do not:
 *
 *   Shopify   {% form 'contact' %}  →  contact[name], contact[email], contact[body]
 *   WordPress Contact Form 7        →  your-name,     your-email,     your-message
 *   Elementor forms                 →  form_fields[name], form_fields[email], …
 *
 * So "point your form's action at this URL" — the simplest mode we offer, the
 * one a non-technical client picks — posted three empty strings from a Shopify
 * or WordPress site and got back "Missing required field(s)". Found on
 * 14 Sep 2026 while preparing a walkthrough on a client's Shopify store,
 * before a single enquiry had been sent.
 *
 * The fix belongs HERE, at the boundary, and not in the JavaScript snippet.
 * Fixing the snippet would have left the native-form mode broken, left every
 * hand-rolled integration broken, and left anything an AI assistant wires up
 * broken whenever it guessed the mapping wrong. Be liberal in what you accept,
 * once, where every caller passes.
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ──
 *
 * It does not guess from numbered fields. WPForms posts
 * `wpforms[fields][0]` and Gravity Forms posts `input_1`; the digits carry no
 * meaning and any mapping would be a coin toss on somebody's real enquiry.
 * Those need the JavaScript snippet or the AI prompt, and saying so is better
 * than a plausible-looking guess that files a phone number as a name.
 */

/** The four things a ticket is built from, and whatever else was asked. */
export type ContactSubmission = {
  name: string;
  email: string;
  message: string;
  subject: string;
  /** Already trimmed, capped and cleared of passwords and form plumbing. */
  extras: ExtraField[];
};

/**
 * Reduce a field name to the word inside it.
 *
 * `contact[name]` → `name`, `your-email` → `youremail`,
 * `form_fields[message]` → `message`, `Full Name` → `fullname`.
 *
 * The innermost bracket segment wins, because every platform that namespaces
 * its fields puts the meaningful word last: `contact[name]`,
 * `form_fields[email]`, `fields[body]`. Everything else is lower-cased and
 * stripped of punctuation so that `your-name`, `your_name` and `YourName` are
 * one key rather than three.
 */
export function normaliseFieldName(raw: string): string {
  const brackets = raw.match(/\[([^\]]*)\]/g);
  const inner = brackets
    ? brackets[brackets.length - 1].slice(1, -1)
    : raw;
  // An empty final segment means an array field like `tags[]`; fall back to
  // the part before the brackets so `contact[]` does not normalise to "".
  const chosen = inner.trim() === "" ? raw.split("[")[0] : inner;
  return chosen.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/*
 * Aliases, most specific first. Order is the whole contract: the first alias
 * present and non-empty wins, so the exact documented name always beats a
 * guess, and a form carrying both `email` and `contact[email]` resolves to the
 * one the API asks for.
 */
const EMAIL_ALIASES = [
  "email", "youremail", "emailaddress", "contactemail", "customeremail",
  "senderemail", "fromemail", "replyto", "emailaddr", "mail", "usermail",
];

const NAME_ALIASES = [
  "name", "yourname", "fullname", "contactname", "customername", "sendername",
  "fromname", "username", "authorname", "displayname",
];

const MESSAGE_ALIASES = [
  "message", "yourmessage", "body", "comments", "comment", "enquiry",
  "inquiry", "question", "details", "description", "content", "notes",
  "howcanwehelp",
];

const SUBJECT_ALIASES = [
  "subject", "yoursubject", "topic", "reason", "regarding", "title",
];

/** First name + last name, for the forms that split them. */
const FIRST_ALIASES = ["firstname", "fname", "givenname", "forename", "yourfirstname"];
const LAST_ALIASES = ["lastname", "lname", "surname", "familyname", "yourlastname"];

/**
 * Platform machinery that must never be mistaken for a person's words.
 *
 * `form_type` and `utf8` are Shopify's; `_wpnonce` and `_wp_http_referer` are
 * WordPress's. Be straight about what this does today: NONE of them matches an
 * alias above, so removing this set changes no current behaviour and no test
 * goes red. It is not a guard that fires — it is a fence for the next person
 * to widen an alias list, which is the change that would make one of these
 * suddenly readable as a name or a message. Kept for that, and described
 * honestly rather than dressed up as protection it is not providing.
 *
 * The assertion that DOES bite is in tests/submission-fields.test.ts: a
 * password and a CSRF token must never come out as content. That one fails the
 * moment somebody adds a loose alias, whether or not this set exists.
 */
const IGNORED = new Set([
  "formtype", "utf8", "wpnonce", "wphttpreferer", "grecaptcharesponse",
  "hcaptcharesponse", "cfturnstileresponse", "csrftoken", "authenticitytoken",
  "id", "action", "submit", "password", "tags", "checkout",
]);

/** Every field, keyed by its normalised name. Earlier keys win a collision. */
function index(fields: Record<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [raw, value] of Object.entries(fields)) {
    if (typeof value !== "string") continue;
    const key = normaliseFieldName(raw);
    if (!key || IGNORED.has(key)) continue;
    // An exact match is worth more than a namespaced one, and Object.entries
    // gives insertion order, so only fill a key once.
    if (!out.has(key) || out.get(key)!.trim() === "") out.set(key, value);
  }
  return out;
}

/** `used` collects the key that was read, so the rest can be told apart. */
function pick(
  map: Map<string, string>,
  aliases: string[],
  used?: Set<string>,
): string {
  for (const alias of aliases) {
    const v = map.get(alias);
    if (typeof v === "string" && v.trim() !== "") {
      used?.add(alias);
      return v;
    }
  }
  return "";
}

// ── The fields we have no column for ─────────────────────────────

/** One answer from the client's form that is not the name, email or message. */
export type ExtraField = { label: string; value: string };

/** Caps, because the form's address is public and anyone can post to it. */
const MAX_EXTRAS = 20;
const MAX_LABEL = 60;
const MAX_VALUE = 500;

/**
 * Names that must never be shown in an inbox or an email.
 *
 * The pasted snippet posts EVERY field the form has, so a password or a card
 * number on the same form arrives here. Matched anywhere in the name:
 * `account_password` and `cardNumber` are the ordinary spellings. Not a bare
 * "card", which would drop "Postcard design" from a printer's enquiry form.
 */
const PRIVATE = [
  "password", "passwd", "passcode", "pwd", "token", "nonce", "csrf", "xsrf",
  "captcha", "turnstile", "secret", "cardnumber", "cardno", "cardexp",
  "cardholder", "creditcard", "debitcard", "ccnumber", "ccexp", "cvv", "cvc",
  "iban", "sortcode", "accountnumber", "apikey", "honeypot",
];

/** Form plumbing, on top of IGNORED: ids and routing no customer typed. */
const PLUMBING = new Set([
  "postid", "formid", "queriedid", "referertitle", "referrer", "referer",
  "returnto", "redirect", "redirectto", "next", "sectionid", "formname",
  "method", "locale", "gclid", "fbclid", "botfield",
]);

/** `order_number` and `contact[Order Number]` → "Order number". */
function labelFor(raw: string): string {
  const brackets = raw.match(/\[([^\]]*)\]/g);
  const inner = brackets ? brackets[brackets.length - 1].slice(1, -1) : raw;
  const words = (inner.trim() === "" ? raw.split("[")[0] : inner)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase()
    .slice(0, MAX_LABEL);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Everything else the customer filled in: a phone number, an order number, a
 * date. Until 28 Dec 2026 these were read off the form and dropped, and
 * neither the client nor the customer was told.
 */
function extraFields(
  fields: Record<string, string>,
  used: ReadonlySet<string>,
): ExtraField[] {
  const out: ExtraField[] = [];
  const seen = new Set(used);
  for (const [raw, given] of Object.entries(fields)) {
    if (out.length >= MAX_EXTRAS) break;
    // WordPress and most frameworks start their own fields with an underscore;
    // pb_hp_ is ours (CONTACT_HONEYPOT_FIELDS in lib/subscribe.ts).
    if (raw.startsWith("_") || raw.startsWith("pb_hp_")) continue;
    const key = normaliseFieldName(raw);
    if (!key || seen.has(key) || IGNORED.has(key) || PLUMBING.has(key)) continue;
    if (key.startsWith("utm") || PRIVATE.some((word) => key.includes(word))) continue;
    if (typeof given !== "string") continue;
    // One line each, so a value cannot pass itself off as another field.
    const value = given.replace(/\s+/g, " ").trim().slice(0, MAX_VALUE);
    const label = labelFor(raw);
    if (!value || !label) continue;
    seen.add(key);
    out.push({ label, value });
  }
  return out;
}

/**
 * The message as the client reads it: the customer's words, then a line for
 * each extra answer.
 */
export function messageWithExtras(
  message: string,
  extras: readonly ExtraField[],
): string {
  if (extras.length === 0) return message;
  return `${message}\n\n${extras.map((e) => `${e.label}: ${e.value}`).join("\n")}`;
}

/**
 * Read a submission from whatever the form happened to call its fields.
 *
 * Returns raw strings — trimming, length caps and validation stay with the
 * caller, which already does all three and is where the honest 400 comes from.
 */
export function readContactSubmission(
  fields: Record<string, string>,
): ContactSubmission {
  const map = index(fields);
  const used = new Set<string>();

  let name = pick(map, NAME_ALIASES, used);
  if (!name) {
    // Split-name forms. Either half alone is still a usable name.
    const first = pick(map, FIRST_ALIASES, used);
    const last = pick(map, LAST_ALIASES, used);
    name = [first, last].filter((p) => p.trim() !== "").join(" ");
  }
  const email = pick(map, EMAIL_ALIASES, used);
  const message = pick(map, MESSAGE_ALIASES, used);
  const subject = pick(map, SUBJECT_ALIASES, used);

  return { name, email, message, subject, extras: extraFields(fields, used) };
}

/** The newsletter signup asks for less, and reads it the same way. */
export function readSignupSubmission(
  fields: Record<string, string>,
): { email: string; name: string } {
  const map = index(fields);
  let name = pick(map, NAME_ALIASES);
  if (!name) {
    const first = pick(map, FIRST_ALIASES);
    const last = pick(map, LAST_ALIASES);
    name = [first, last].filter((p) => p.trim() !== "").join(" ");
  }
  return { email: pick(map, EMAIL_ALIASES), name };
}
