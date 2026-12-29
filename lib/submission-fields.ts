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
  return innerName(raw).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** The innermost part of a namespaced name, as it was written. */
function innerName(raw: string): string {
  // Cut before the search: a name that is nothing but opening brackets makes it
  // take time by the square of its length, and anyone can post one.
  const name = raw.slice(0, MAX_NAME);
  const brackets = name.match(/\[([^\]]*)\]/g);
  const inner = brackets ? brackets[brackets.length - 1].slice(1, -1) : name;
  // An empty final segment means an array field like `tags[]`; fall back to
  // the part before the brackets so `contact[]` does not normalise to "".
  return inner.trim() === "" ? name.split("[")[0] : inner;
}

const MAX_NAME = 200;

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

const ALIASES = new Set([
  ...EMAIL_ALIASES, ...NAME_ALIASES, ...MESSAGE_ALIASES, ...SUBJECT_ALIASES,
  ...FIRST_ALIASES, ...LAST_ALIASES,
]);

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
  "id", "action", "submit", "tags",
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

/** `used` collects what was read, so the rest can be told apart. */
function pick(
  map: Map<string, string>,
  aliases: string[],
  used?: Set<string>,
): string {
  for (const alias of aliases) {
    const v = map.get(alias);
    if (typeof v === "string" && v.trim() !== "") {
      used?.add(oneLine(v));
      return v;
    }
  }
  return "";
}

// ── The fields we have no column for ─────────────────────────────

/** One answer from the client's form that is not the name, email or message. */
export type ExtraField = { label: string; value: string };

/** Every answer posted under one name, for the names posted more than once. */
export type RepeatedFields = ReadonlyMap<string, readonly string[]>;

/** Caps, because the form's address is public and anyone can post to it. */
const MAX_EXTRAS = 20;
const MAX_LABEL = 60;
const MAX_VALUE = 500;

/**
 * Answers that must never be shown in an inbox or an email.
 *
 * The pasted snippet posts EVERY field the form has, so a password or a card
 * number on the same form arrives here. The field is still listed, without its
 * value: a guess that is wrong ("Secret Santa budget") then costs the client a
 * question to the customer, not an answer nobody knew was missing.
 */
const LEFT_OUT = "left out, as it looked private";

/** Unmistakable wherever they appear in the name. */
const PRIVATE_ANYWHERE = [
  "password", "passwd", "passcode", "passphrase", "pwd", "creditcard",
  "debitcard", "cardnumber", "securitycode", "accountnumber", "passwort",
  "kennwort", "motdepasse", "contraseña", "wachtwoord",
];

/**
 * Only as whole words, one or several together, so "Card notes", "Postcard
 * design" and "Shipping" are not taken for a card number and a PIN.
 */
const PRIVATE_WORDS = new Set([
  "cardno", "cardnum", "cardexp", "cardexpiry", "cardholder", "cardcvc",
  "cardcode", "ccnumber", "ccnum", "ccno", "ccexp", "cccsc", "cvv", "cvv2",
  "cvc", "cvn", "csc", "ccv", "cardcvv", "cardccv", "cvvcode", "cvccode",
  "cardpin", "pinnumber", "expirydate", "expirymonth", "expiryyear",
  "expirationdate", "expmonth", "expyear", "expdate", "iban", "sortcode",
  "routingnumber", "ssn", "socialsecurity", "nationalinsurance", "secret",
  "otp", "token", "apikey", "authkey", "sessionid",
  "securityanswer",
  // `current_pin` and `user[pass][confirm]`, but not "PIN code" or "Day pass".
  ...["pin", "pass", "pw"].flatMap((word) => [
    ...["current", "old", "new", "confirm", "repeat", "retype", "user", "login", "account"].map(
      (before) => before + word,
    ),
    ...["confirm", "confirmation", "repeat", "again"].map((after) => word + after),
  ]),
]);

/** Only as the whole name: "PIN code" is a postcode, and a pass can be a day's. */
const PRIVATE_NAMES = new Set([
  "pass", "pass1", "pass2", "userpass", "pw", "pw1", "pw2", "userpw", "clave",
  "pin", "authorization", "accesskey",
]);

/**
 * Card numbers by their first digits and length: sixteen for most, fifteen for
 * American Express, fourteen for Diners Club, nineteen for some UnionPay. The
 * ones that start with a 2 start at 22, so "2019 2020 2021 2022" is years.
 */
const CARD_SHAPE =
  /^(?:2[2-7]\d{14}|[3-6]\d{15}|3[47]\d{13}|3(?:0[0-5]|[68]\d)\d{11}|62\d{17})$/;
const LONGEST_CARD = 19;

/**
 * 2027-01-15 and 15.01.2027. Two in a row have a card's sixteen digits. The
 * year has to look like one and no digits may lead up to it, or the end of a
 * card number beside its expiry date would be taken for a date.
 */
const DATE =
  /(?<!\d|\d[ .-])(?:(?:19|20)\d\d([.-])\d{1,2}\1\d{1,2}|\d{1,2}([.-])\d{1,2}\2(?:19|20)\d\d)(?!\d)/g;

function isCardNumber(digits: string): boolean {
  if (!CARD_SHAPE.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const digit = Number(digits[digits.length - 1 - i]);
    const doubled = i % 2 === 1 ? digit * 2 : digit;
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

/**
 * Something in the text has the shape and the check digit of a card number.
 *
 * Groups of digits are joined one at a time from each starting group, so an
 * expiry date or security code after the number does not hide it.
 *
 * Only what will be shown is read, and enough past it to finish a number the
 * cut would fall inside: a field can be megabytes long.
 */
function holdsCardNumber(value: string): boolean {
  const text = value.slice(0, MAX_VALUE + 100).replace(DATE, "/");
  for (const run of text.match(/\d+(?:[ .-]{1,3}\d+)*/g) ?? []) {
    const groups = run.match(/\d+/g) ?? [];
    for (let from = 0; from < groups.length; from += 1) {
      let digits = "";
      for (let i = from; i < groups.length && digits.length < LONGEST_CARD; i += 1) {
        digits += groups[i];
        if (isCardNumber(digits)) return true;
      }
    }
  }
  return false;
}

/** `card[number]`, `cardNumber` and `card_number` → ["card", "number"]. */
function wordsOf(raw: string): string[] {
  return raw
    .slice(0, MAX_NAME)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

/** True when any one, two or three words in a row are in the set. */
function hasWords(words: readonly string[], set: ReadonlySet<string>): boolean {
  return words.some((_, i) =>
    [1, 2, 3].some((n) => i + n <= words.length && set.has(words.slice(i, i + n).join(""))),
  );
}

/**
 * The whole name is read, not only the last part: `card[number]` ends in
 * "number", and `password[first]` in "first".
 */
function looksPrivate(words: readonly string[], key: string, value: string): boolean {
  const whole = words.join("");
  return (
    PRIVATE_ANYWHERE.some((word) => whole.includes(word)) ||
    hasWords(words, PRIVATE_WORDS) ||
    PRIVATE_NAMES.has(whole) ||
    PRIVATE_NAMES.has(key) ||
    holdsCardNumber(value)
  );
}

/**
 * Form plumbing, on top of IGNORED: ids and routing no customer typed. Compared
 * with the whole name, so `shipping[method]` and `order[id]` are answers.
 */
const PLUMBING = new Set([
  "postid", "formid", "queriedid", "referertitle", "returnto", "redirect", "redirectto", "next", "sectionid", "formname",
  "method", "locale", "gclid", "fbclid", "msclkid", "mceid", "botfield",
  "hscontext", "hubspotutk", "formbuildid", "op", "commit", "altcha",
  "sections", "sectionsurl", "ip", "remoteip", "useragent", "pageurl",
  "phpsessid", "token",
]);

/** How a site recognises its own form, wherever it appears. Never an answer. */
const FORM_CHECKS = ["csrf", "xsrf", "nonce", "captcha", "turnstile", "honeypot"];

/**
 * Starts of names that belong to a platform. WordPress and most frameworks
 * start their own with an underscore; Gravity Forms has the next three, Akismet
 * and Shopify one each; pb_hp_ is ours (CONTACT_HONEYPOT_FIELDS in
 * lib/subscribe.ts).
 */
const PLATFORM_NAME = /^(?:_|gform_|is_submit_\d|state_\d|ak_js|contact\[tags\]|pb_hp_)/;

function isPlumbing(raw: string, words: readonly string[], value: string): boolean {
  const whole = words.join("");
  return (
    PLATFORM_NAME.test(raw) ||
    IGNORED.has(whole) ||
    PLUMBING.has(whole) ||
    whole.startsWith("utm") ||
    FORM_CHECKS.some((word) => whole.includes(word)) ||
    // The page somebody came from. Anything else in it is who sent them.
    ((whole === "referrer" || whole === "referer") && /^(?:https?:|\/)/i.test(value)) ||
    // Shopify's own button. With anything else in it, it is a leaving date.
    (whole === "checkout" && normaliseFieldName(value) === "checkout")
  );
}

/** Cut first: a field can be megabytes long, and no message kept is longer. */
const oneLine = (text: string) => text.slice(0, 20_000).replace(/\s+/g, " ").trim();

/**
 * `order_number` and `contact[Order Number]` → "Order number", and
 * `contact[services][]` → "Services".
 */
function labelFor(raw: string): string {
  const words = innerName(raw.slice(0, MAX_NAME).replace(/\[\]$/, ""))
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase()
    .slice(0, MAX_LABEL);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Everything else the customer filled in: a phone number, an order number, a
 * date. Until 28 Dec 2026 these were read off the form and dropped, and
 * neither the client nor the customer was told.
 *
 * `shown` is what the ticket already says. A name, email, message or subject
 * under another spelling is a second copy only when it says the same thing:
 * `contact[name]` beside `name` does, `pet[name]` does not.
 */
function extraFields(
  fields: Record<string, string>,
  repeats: RepeatedFields,
  shown: ReadonlySet<string>,
): ExtraField[] {
  const out: ExtraField[] = [];
  const seen = new Set<string>();
  let over = 0;
  for (const [raw, given] of Object.entries(fields)) {
    if (typeof given !== "string") continue;
    const ticked = repeats.get(raw) ?? [given];
    // One line each, so a value cannot pass itself off as another field.
    const value = oneLine(ticked.join(", "));
    const label = labelFor(raw);
    if (!value || !label) continue;
    const key = normaliseFieldName(raw);
    const words = wordsOf(raw);
    if (isPlumbing(raw, words, value)) continue;
    // A card number typed into four boxes is read as one. Sizes and quantities
    // are shorter, and enough of them would look like a card.
    const inBoxes = ticked.length > 1 && ticked.every((v) => /^\s*\d{3,6}\s*$/.test(v));
    const secret = looksPrivate(words, key, inBoxes ? oneLine(ticked.join(" ")) : value);
    if (ALIASES.has(key) && ticked.every((v) => shown.has(oneLine(v)))) continue;
    // Never half an emoji, which is not valid text.
    const cut =
      value.length > MAX_VALUE
        ? `${value.slice(0, MAX_VALUE - 1).replace(/[\uD800-\uDBFF]$/, "")}…`
        : value;
    const answer = secret ? LEFT_OUT : cut;
    const line = `${label}: ${answer}`;
    if (seen.has(line)) continue;
    seen.add(line);
    if (out.length < MAX_EXTRAS) out.push({ label, value: answer });
    else over += 1;
  }
  if (over > 0) out.push({ label: "More answers not shown", value: String(over) });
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
 *
 * `repeats` is every answer to a question that was answered more than once. Only
 * the extra lines read it: two email addresses joined are not an address.
 */
export function readContactSubmission(
  fields: Record<string, string>,
  repeats: RepeatedFields = new Map(),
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

  return { name, email, message, subject, extras: extraFields(fields, repeats, used) };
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
