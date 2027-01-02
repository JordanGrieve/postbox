import type {
  CampaignProduct,
  LogoGround,
  SubscriberStatus,
  SuppressionReason,
} from "@/db/schema";

export type { CampaignProduct };
import {
  AAA_CONTRAST,
  darkenToContrast,
  parseHex,
  toHex,
} from "./email-colour";
import { LOGO_PAPER, type EmailLogos } from "./brand-logo";
import { looksLikeEmail } from "./email-address";
import { parseId } from "./ids";
import {
  UNKNOWN_FIRST_NAME,
  firstNameFrom,
  renderTemplate,
  type MergeValues,
} from "./merge-tags";

/**
 * Newsletter engine — the PURE half.
 *
 * Nothing in this file touches the database, the network, or `process.env`.
 * That is deliberate and load-bearing in three ways:
 *
 *  1. The campaign composer's live preview must run the *same* renderer the
 *     send path runs. A preview that lies about what 40,000 people will
 *     receive is worse than no preview at all.
 *  2. The tests import it with no DATABASE_URL. `db/index.ts` throws at import
 *     time when DATABASE_URL is unset, so anything that reaches it is
 *     untestable in CI.
 *  3. It must stay importable from a client component. It therefore imports
 *     NOTHING from `lib/config` — not directly and not transitively. Config
 *     reads non-NEXT_PUBLIC_ env vars, which do not exist in the browser; the
 *     one time that import crossed the boundary it threw on every authed page.
 *     Server-only values (the app URL, the unsubscribe mailto address) are
 *     PASSED IN as arguments here, never read.
 *
 * (3) is also why `renderTemplate` below is a near-duplicate of the one in
 * lib/auto-reply.ts rather than an import: that module pulls in lib/config,
 * lib/tickets and lib/rate-limit. The duplication is the cheaper of the two
 * mistakes. Behaviour is intentionally identical; if one changes, change both.
 *
 * The IO half — audience materialisation and the send loop — is in
 * lib/campaign-send.ts.
 */

// ── Field limits ─────────────────────────────────────────────────

export const CAMPAIGN_NAME_MAX = 80;
/**
 * Long subjects are truncated by every major client somewhere around 70
 * characters, but truncation is a display choice and 150 is where providers
 * start rejecting. We cap at the storage limit, not the aesthetic one, and let
 * the composer warn about the aesthetic one.
 */
export const CAMPAIGN_SUBJECT_MAX = 150;
export const CAMPAIGN_PREHEADER_MAX = 150;
export const CAMPAIGN_BODY_MAX = 50_000;
/** Said when a picture has no description, by a newsletter and the welcome email. */
export const HERO_ALT_REQUIRED =
  "Describe the image in a few words. Most people have images turned off, and that description is what they see instead.";
/**
 * The welcome email's message. One home, because three places hold it to
 * this: the box's maxLength, the merge-field chips beside it (which write
 * the message in code, where maxLength does not reach) and app/api/welcome.
 */
export const WELCOME_BODY_MAX = 5000;

/**
 * Layout keys. `campaigns.templateKey` stores one of these, never rendered
 * HTML: a stored blob freezes a campaign against every future fix to the
 * layout, and makes "why does this render wrong in Outlook" unanswerable.
 */
/*
  ── FIVE LOOKS, EACH BUILT AROUND A PICTURE, FROM 2 DEC 2026 ──
  Jordan, looking at the welcome screen's Look picker: "feature is the only
  good newsletter example here". Plain and Branded were a page of text on
  white with or without a name over it, and nothing about them showed what a
  newsletter with a photograph looks like. They are gone — removed, not
  hidden (Jordan's call) — and every row that named them was moved to
  DEFAULT_TEMPLATE_KEY by migration 0038.

  Feature keeps its key, "editorial", for the same reason it always did: the
  key is stored, the name is only shown. Order is the order of the picker.
*/
export const TEMPLATE_KEYS = [
  "editorial",
  "journal",
  "spotlight",
  "poster",
  "postcard",
] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export function isTemplateKey(value: unknown): value is TemplateKey {
  return (TEMPLATE_KEYS as readonly string[]).includes(value as string);
}

/**
 * The look anything without a usable one gets: a new campaign, a new welcome
 * email, an imported newsletter, and a stored row whose key is not in the list
 * — which after migration 0038 means a row somebody wrote by hand.
 *
 * Journal, because it is the quiet one: a light page, the words set like a
 * letter. The rows 0038 moved here were Plain and Branded, both light and both
 * text-first, and the closest thing to either in the new set is this.
 * db/schema.ts repeats it as the welcome column's default; the looks test
 * holds the two together.
 */
export const DEFAULT_TEMPLATE_KEY: TemplateKey = "journal";

/**
 * What each layout is called on a screen, in one place.
 *
 * Both screens that offer the choice had their own copy of this. The
 * composer's was a Record, so it would not compile without the new key; the
 * welcome form's was `key === "branded" ? "Branded" : "Plain"`, which would
 * have labelled a third layout "Plain" and told nobody. A ternary is a
 * two-value assumption wearing a conditional, and this is the second time in
 * this repo one has outlived the set it was written for.
 */
export const TEMPLATE_LABELS: Record<
  TemplateKey,
  { name: string; description: string }
> = {
  // Short, from Jordan's mockup (19 Nov 2026): each is the caption on a
  // picture of the layout, so it says what it is like rather than how it is
  // built. The key stays "editorial"; only the name a client reads changed.
  editorial: {
    name: "Feature",
    description: "Big picture and headline",
  },
  journal: {
    name: "Journal",
    description: "Photo on cream, set like a magazine",
  },
  spotlight: {
    name: "Spotlight",
    description: "Photo beside the headline",
  },
  poster: {
    name: "Poster",
    description: "Headline in your colour, then the photo",
  },
  postcard: {
    name: "Postcard",
    description: "Framed photo and a short note",
  },
};

// ── Merge tokens ─────────────────────────────────────────────────

export type NewsletterTokenName =
  | "first_name"
  | "name"
  | "email"
  | "company"
  | "unsubscribe_url";

export const NEWSLETTER_MERGE_TOKENS: {
  name: NewsletterTokenName;
  token: string;
  label: string;
  hint: string;
}[] = [
  {
    name: "first_name",
    token: "{first_name}",
    label: "First name",
    hint: "Becomes “there” when we don’t know a name",
  },
  {
    name: "name",
    token: "{name}",
    label: "Full name",
    hint: "The whole name as we hold it, or “there”",
  },
  {
    name: "email",
    token: "{email}",
    label: "Email",
    hint: "The address this copy is going to",
  },
  {
    name: "company",
    token: "{company}",
    label: "Company",
    hint: "Your workspace name",
  },
  {
    name: "unsubscribe_url",
    token: "{unsubscribe_url}",
    label: "Unsubscribe link",
    hint: "Per-recipient. A footer link is added even if you omit this",
  },
];

/*
 * The neutral placeholder, firstNameFrom, MergeValues and renderTemplate are
 * shared with the auto-reply engine from lib/merge-tags.ts (one copy since
 * 21 Nov 2026) and re-exported here for this module's callers.
 */
export { UNKNOWN_FIRST_NAME, firstNameFrom, renderTemplate };
export type { MergeValues };

/** Whole name, cleaned. Falls back to the same placeholder as first_name. */
export function fullNameFrom(
  name: string | null | undefined,
  email?: string | null,
): string {
  const raw = (name ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return UNKNOWN_FIRST_NAME;
  if (raw.includes("@")) return UNKNOWN_FIRST_NAME;
  if (email && raw.toLowerCase() === email.trim().toLowerCase()) {
    return UNKNOWN_FIRST_NAME;
  }
  return raw;
}

export function buildCampaignMergeValues(input: {
  name: string | null | undefined;
  email: string;
  workspaceName: string;
  /** Absolute URL. Built by the caller — this module never knows APP_URL. */
  unsubscribeUrl: string;
}): MergeValues {
  return {
    first_name: firstNameFrom(input.name, input.email),
    name: fullNameFrom(input.name, input.email),
    email: input.email.trim(),
    company: input.workspaceName.trim() || "our team",
    unsubscribe_url: input.unsubscribeUrl,
  };
}


// ── Addresses ────────────────────────────────────────────────────

/**
 * Canonical form for comparing two addresses.
 *
 * Lower-cased and trimmed, and NOTHING else. In particular we do not strip
 * `+tags` or dots from the local part: RFC 5321 makes the local part the
 * receiving server's business, and "helpfully" folding a+news@x.com into
 * a@x.com would collapse two distinct mailboxes — which in a suppression check
 * means silently mailing someone who asked us not to, and in a dedup check
 * means dropping a subscriber who did ask us to.
 *
 * The domain half is genuinely case-insensitive, the local half is not, but
 * every mainstream provider treats it as such and preserving case here would
 * make suppressions miss on a capitalised re-import. Folding the whole address
 * is the choice that fails safe.
 */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Light sanity check. Lives in lib/email-address.ts; re-exported for callers here. */
export { looksLikeEmail };

// ── Audience selection ───────────────────────────────────────────

/**
 * One row as it comes out of the list/segment join, before any filtering.
 *
 * `consentAt` is REQUIRED here, not optional, even though the column is
 * nullable. A caller that forgets to select it would otherwise compile, and
 * `undefined` would be read as "no consent" — which fails safe (nobody is
 * mailed) but fails silently, and a composer reporting 0 recipients with no
 * explanation is a bug that takes an afternoon to find. Making the field
 * mandatory moves that afternoon to a build error.
 */
export type AudienceCandidate = {
  subscriberId: number;
  email: string;
  name: string | null;
  status: SubscriberStatus;
  /**
   * When marketing consent was captured, or null when we have no record.
   * Null is not "probably fine" — see hasMarketingConsent below.
   */
  consentAt: Date | null;
};

/** Someone we will actually create a campaign_recipients row for. */
export type AudienceMember = {
  subscriberId: number;
  /** Normalised. Frozen onto the recipient row at materialisation time. */
  email: string;
  name: string | null;
};

export type AudienceSkipReason =
  | "invalid_email"
  | "duplicate"
  | "no_consent"
  | "suppressed"
  | "unsubscribed"
  | "bounced"
  | "complained";

/** Evaluation order, and therefore display order. See selectAudience. */
export const AUDIENCE_SKIP_REASONS: AudienceSkipReason[] = [
  "invalid_email",
  "duplicate",
  "no_consent",
  "suppressed",
  "unsubscribed",
  "bounced",
  "complained",
];

export type AudienceSelection = {
  members: AudienceMember[];
  /** Every reason, always present, so the UI never has to guess a zero. */
  skipped: Record<AudienceSkipReason, number>;
  skippedTotal: number;
  candidateCount: number;
};

function emptySkips(): Record<AudienceSkipReason, number> {
  return {
    invalid_email: 0,
    duplicate: 0,
    no_consent: 0,
    suppressed: 0,
    unsubscribed: 0,
    bounced: 0,
    complained: 0,
  };
}

/**
 * ── THE CONSENT RULE, IN ONE PLACE ──
 *
 * A subscriber may be mailed only if we hold a consent timestamp. No timestamp,
 * no send — and emphatically not "no timestamp, but the row says 'subscribed'".
 *
 * `status = 'subscribed'` is a statement about our list, not about permission.
 * It is set by default on every INSERT (see db/schema.ts), so an import that
 * arrived as a bare column of addresses — a scraped list, a bought list, a
 * spreadsheet someone found — lands as 'subscribed' with no provenance at all
 * and is indistinguishable from a double opt-in signup by status alone. The
 * consent columns are the only thing that tells them apart, which is why the
 * schema forbids backfilling them.
 *
 * Null therefore means "we cannot show a regulator anything", and that is a
 * refusal, not a default. Under GDPR/PECR the controller must be able to
 * demonstrate consent; an address we cannot demonstrate consent for is one we
 * have no lawful basis to mail, and "the client said it was fine" is a defence
 * only where it was contractually warranted and recorded.
 *
 * Deliberately does NOT look at consentMethod or consentSource. Those describe
 * the consent; this asks whether there is one. A row with a method and no
 * timestamp is a half-written record, and treating it as consent would let a
 * partial import through the only gate that exists.
 */
export function hasMarketingConsent(
  consentAt: Date | null | undefined,
): boolean {
  return consentAt instanceof Date && !Number.isNaN(consentAt.getTime());
}

/**
 * ── THE SUPPRESSION RULE, IN ONE PLACE ──
 *
 * `suppressions` is AUTHORITATIVE. It outranks `subscribers.status` in every
 * direction, and this function is the only place that decision is expressed:
 * everything else — the audience preview, materialisation, the send loop, the
 * status reconciliation sweep — either calls this or mirrors it in SQL.
 *
 * Why it has to outrank status rather than merely agree with it: the two are
 * written by different events and drift. A bounce webhook writes a suppression
 * row AND sets `status = 'bounced'`; a re-imported CSV overwrites the status
 * back to 'subscribed' and cannot touch the suppression, because suppressions
 * are keyed by EMAIL and survive the subscriber row being deleted and
 * re-created. So whenever the two disagree, the subscriber row is the stale
 * one, by construction.
 *
 * Failing the other way — believing a 'subscribed' row over a suppression —
 * means mailing an address that hard-bounced or reported us for spam. On a
 * shared sending domain that is charged to every other tenant's transactional
 * support mail.
 *
 * Pure and total, so the precedence can be proved in tests/suppression*.test.ts
 * without a database.
 */
export type Sendability =
  | { sendable: true }
  | { sendable: false; reason: AudienceSkipReason };

export function sendability(
  status: SubscriberStatus,
  suppressed: boolean,
): Sendability {
  // Checked FIRST, and not as an else-branch of the status test: a suppressed
  // address is blocked whatever the subscriber row claims about itself.
  if (suppressed) return { sendable: false, reason: "suppressed" };

  if (status === "subscribed") return { sendable: true };

  // Each non-subscribed status keeps its own reason. They mean different things
  // to whoever reads the report: `unsubscribed` is the client's own doing,
  // `bounced`/`complained` is deliverability damage they need to see.
  switch (status) {
    case "unsubscribed":
      return { sendable: false, reason: "unsubscribed" };
    case "bounced":
      return { sendable: false, reason: "bounced" };
    case "complained":
      return { sendable: false, reason: "complained" };
    default: {
      // Exhaustive: adding a SubscriberStatus fails the build here rather than
      // silently becoming a send.
      const exhaustive: never = status;
      throw new Error(`Unhandled subscriber status: ${String(exhaustive)}`);
    }
  }
}

/**
 * The subscriber status a suppression implies.
 *
 * Used by the reconciliation sweep that drags `subscribers.status` back into
 * line with `suppressions` after the two have disagreed. It only ever moves a
 * subscriber from 'subscribed' to a blocked status — never the reverse, and
 * never between two blocked statuses, because a 'complained' row is evidence
 * and downgrading it to 'unsubscribed' destroys the record of why the address
 * is blocked.
 */
export function statusForSuppressionReason(
  reason: SuppressionReason,
): SubscriberStatus {
  switch (reason) {
    case "hard_bounce":
      return "bounced";
    case "complaint":
      return "complained";
    case "manual":
      return "unsubscribed";
    default: {
      const exhaustive: never = reason;
      throw new Error(`Unhandled suppression reason: ${String(exhaustive)}`);
    }
  }
}

/**
 * Cheap shape check on an unsubscribe token, before it reaches the database.
 *
 * Deliberately LENIENT — the database lookup is the real authority and the
 * token space (128 bits from generateUnsubscribeToken) is not something a
 * regex is defending. This exists only to keep obvious junk and path noise out
 * of a query, and to bound the length of an attacker-supplied string. Making
 * it strict would risk rejecting a token already sitting in somebody's inbox,
 * and an unsubscribe that rejects a real token is a legal breach, not a bug.
 */
export function looksLikeUnsubscribeToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{8,128}$/.test(token);
}

/**
 * Turn raw list membership into the people we may lawfully and safely mail.
 *
 * ── Order of operations, and why ──
 *
 * DEDUPLICATION HAPPENS FIRST. A campaign may draw from several overlapping
 * lists ("All customers" ∪ "Newsletter" ∪ "Beta testers"), and the same human
 * can appear in all three — twice by subscriber id, and again under a second
 * subscriber row carrying the same address in different case. If filtering ran
 * first, one person suppressed and present three times would be counted as
 * three suppressions, and the composer would tell the client they were about
 * to skip 300 people when the real figure is 100. Dedup first means every
 * count below is a count of PEOPLE.
 *
 * Dedup is by subscriber id AND by normalised email. The id alone is not
 * enough: `subscribers` is unique on (workspace_id, email), which is
 * case-sensitive at the index level, so "Bob@x.com" and "bob@x.com" are two
 * legitimate rows pointing at one mailbox. Sending both is a duplicate send to
 * a real person, which is the single most reliable way to earn a complaint.
 *
 * CONSENT IS CHECKED BEFORE EVERYTHING EXCEPT DEDUP, AND OUTRANKS SUPPRESSION.
 * Someone can easily be both unconsented and suppressed, and only one reason
 * gets reported. It is `no_consent`, for a reason that is about backstops
 * rather than about which sin is graver:
 *
 *   Suppression is enforced three more times in SQL after this function runs —
 *   the materialising INSERT's LEFT JOIN, the retirement sweep, and the claim
 *   UPDATE's NOT EXISTS (see lib/campaign-send.ts). Mis-attributing a
 *   suppressed person to another bucket here costs a number on a report and
 *   changes who is mailed by exactly nobody.
 *
 *   Consent has NO backstop anywhere. There is no column on
 *   campaign_recipients, no predicate in the INSERT, no sweep. This function is
 *   the only place in the codebase where a missing consent record stops a send,
 *   so its count is the only signal the operator will ever get.
 *
 * Bury an unconsented address inside the `suppressed` tally and the composer
 * shows `no_consent: 0` — which reads as "this list is fully consented", the
 * single most dangerous false statement this screen can make. The reverse
 * mistake merely under-reports deliverability damage that three SQL predicates
 * are still enforcing.
 *
 * It runs AFTER dedup for the same reason everything else does: so the number
 * is a count of people, not of list memberships.
 *
 * SUPPRESSION BEATS STATUS. `suppressions` is keyed by email, not subscriber
 * id, precisely so it still bites for an address that was deleted and re-added
 * or that never had a subscribers row at all. A row here is a hard block —
 * hard bounce, spam complaint, or a human decision — and it wins over anything
 * the subscriber record claims about itself, including `status = 'subscribed'`
 * set by a fresh import. Re-importing a CSV must not resurrect someone who
 * reported us for spam.
 *
 * The remaining statuses are separated rather than lumped into "not
 * subscribed" because they mean different things to whoever reads the report:
 * `unsubscribed` is the client's own doing, `bounced`/`complained` is
 * deliverability damage they need to see.
 *
 * @param candidates raw join output; may contain duplicates in any order
 * @param suppressedEmails every suppression for THIS workspace. The caller is
 *   responsible for scoping it — passing another tenant's set here would block
 *   the wrong people, and passing an unscoped set would leak the existence of
 *   another tenant's suppressions through the skip counts.
 */
export function selectAudience(
  candidates: readonly AudienceCandidate[],
  suppressedEmails: Iterable<string>,
): AudienceSelection {
  const suppressed = new Set<string>();
  for (const e of suppressedEmails) suppressed.add(normaliseEmail(e));

  const skipped = emptySkips();
  const members: AudienceMember[] = [];

  const seenIds = new Set<number>();
  const seenEmails = new Set<string>();

  for (const c of candidates) {
    const email = normaliseEmail(c.email ?? "");

    // Malformed addresses are dropped before dedup: they are not a person, so
    // counting a second copy of the same junk as a "duplicate" would be a lie.
    if (!email || !looksLikeEmail(email)) {
      skipped.invalid_email += 1;
      continue;
    }

    if (seenIds.has(c.subscriberId) || seenEmails.has(email)) {
      skipped.duplicate += 1;
      continue;
    }
    seenIds.add(c.subscriberId);
    seenEmails.add(email);

    // Before any question about deliverability: may we lawfully mail this
    // person at all? Checked ahead of `sendability` because this is the only
    // consent gate that exists, while suppression has three more in SQL — the
    // full argument is in the header above.
    if (!hasMarketingConsent(c.consentAt)) {
      skipped.no_consent += 1;
      continue;
    }

    // Suppression-beats-status is not decided here: `sendability` owns that
    // rule so the preview, the write path and the send loop cannot drift apart
    // by each re-implementing it.
    const verdict = sendability(c.status, suppressed.has(email));
    if (!verdict.sendable) {
      skipped[verdict.reason] += 1;
      continue;
    }

    members.push({
      subscriberId: c.subscriberId,
      email,
      name: c.name,
    });
  }

  const skippedTotal = AUDIENCE_SKIP_REASONS.reduce(
    (sum, r) => sum + skipped[r],
    0,
  );

  return {
    members,
    skipped,
    skippedTotal,
    candidateCount: candidates.length,
  };
}

// ── Unsubscribe ──────────────────────────────────────────────────

/**
 * The public unsubscribe URL for one recipient row.
 *
 * `appUrl` is passed in, not read from lib/config — see the file header. The
 * token is the per-recipient secret from campaign_recipients; it is the ONLY
 * thing standing between a stranger and unsubscribing anybody, so it must come
 * from generateUnsubscribeToken() and never be derived from an id or address.
 *
 * ── PER-MESSAGE, NOT PER-SUBSCRIBER, AND THAT IS DELIBERATE ──
 * Reviewed 23 August 2026 against a proposal to add a stable
 * subscribers.unsubscribeToken and use it for List-Unsubscribe instead. That
 * proposal was declined, and the reasoning is recorded here because it looks
 * like an obvious tidy-up and is not:
 *
 *  - Nothing requires a stable URL. RFC 2369 and RFC 8058 say nothing about it
 *    and neither do the bulk-sender rules Gmail and Yahoo introduced in 2024;
 *    per-message tokens are what the large senders actually use.
 *  - A per-message token is what makes ATTRIBUTION possible. unsubscribeByToken
 *    resolves through campaign_recipients to the campaign, and writes "(campaign
 *    #N)" into the suppression note. A subscriber-level token cannot say which
 *    message somebody was reading when they left, and since one-click accounts
 *    for most unsubscribes, switching would blind us to nearly all of it. The
 *    evidence trail is the product here.
 *  - It costs no storage. The token is a column on a campaign_recipients row
 *    that has to exist anyway to record status, delivery and bounces — it is
 *    not a table of its own that grows.
 *
 * A stable token would be worth adding for ONE thing this product does not
 * have: a preferences page somebody can reach without a campaign email in
 * front of them. If that is ever built, add it alongside — not instead of.
 */
export function unsubscribeUrl(appUrl: string, token: string): string {
  return `${appUrl.replace(/\/$/, "")}/u/${encodeURIComponent(token)}`;
}

/**
 * List-Unsubscribe / List-Unsubscribe-Post headers.
 *
 * Gmail and Yahoo require one-click unsubscribe (RFC 8058) from bulk senders.
 * The rules that make it *work* rather than merely be present:
 *
 *  - `List-Unsubscribe-Post: List-Unsubscribe=One-Click` is what makes the
 *    HTTPS entry one-click. Without it the header is just a hint and mail
 *    clients keep showing the complaint button as the easier option.
 *  - The URL it names MUST accept an unauthenticated POST and act on it
 *    immediately. Mail providers POST it themselves; a page that requires a
 *    confirmation click is a non-compliant unsubscribe, and the provider's
 *    fallback for "unsubscribe didn't work" is the spam button.
 *  - The mailto entry is listed first for the benefit of older clients that
 *    take the first entry only, but it is the HTTPS one that satisfies RFC
 *    8058. Omit the mailto entirely if no address is monitored: a
 *    List-Unsubscribe pointing at an unread mailbox is worse than none.
 */
export function listUnsubscribeHeaders(input: {
  url: string;
  mailto?: string | null;
}): Record<string, string> {
  const entries: string[] = [];
  if (input.mailto) entries.push(`<mailto:${input.mailto}>`);
  entries.push(`<${input.url}>`);
  return {
    "List-Unsubscribe": entries.join(", "),
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

// ── Rendering ────────────────────────────────────────────────────

/**
 * The inks and grounds one layout paints with.
 *
 * ── WHY THIS EXISTS AS A TYPE ──
 * Every colour in this renderer used to be a literal in the string that used
 * it, which was fine while both shells were light: `#3c372f` body text was
 * correct on white and correct on the cream card. The editorial layout is
 * black, and on black every one of those literals is invisible — so the first
 * dark template would have shipped as a beautiful photograph above text
 * nobody can read, in a medium where a fix cannot be applied after the fact.
 *
 * So the ink travels with the ground. Adding a layout means adding a palette,
 * tests/email-looks.test.ts measures each one's ink against the ground it is
 * painted on at the AAA bar, and a missing entry does not compile.
 *
 * `accentOn` is the ground the client's brand colour is resolved against —
 * darkenToContrast handles both directions, so a pale brand yellow is
 * darkened on white and lightened on black rather than turning to tar.
 */
export type EmailPalette = {
  /** The page behind everything. */
  canvas: string;
  /** Where the body text actually sits — the card, or the canvas itself. */
  surface: string;
  /** Body copy. */
  ink: string;
  /** Headlines, product names, the workspace name. */
  inkStrong: string;
  /** The small print — unsubscribe prompt and postal block — which still has
   *  to be readable. */
  inkMuted: string;
  /** A product's price. Its own entry because it is a FACT, not small print:
   *  a shade stronger than inkMuted in every palette. */
  priceInk: string;
  /** Hairlines: card borders, Feature's rule, Spotlight's divider. */
  rule: string;
  /** The ground a product card is drawn on. */
  productBg: string;
  /** Which of the two logos suits it: see logoRow. */
  ground: LogoGround;
  /** The ground the accent must be legible against. */
  accentOn: string;
  /**
   * How legible. 7:1 (AAA) in every layout since 28 Nov 2026. Editorial
   * asked it first, because the rest of its ink does — measured in the
   * browser on 27 Sep 2026, where a default accent resolved to exactly 4.80:1
   * was the one thing on an otherwise 9:1-and-up page that looked dim. The
   * light layouts asked AA until the product's AAA bar reached its emails.
   */
  accentMin: number;
  /** Centred like a poster, or ranged left like a letter. */
  centred: boolean;
  /** Whether the body's opening block is set as the headline; where it goes
   *  is the shell's business. Separate from `centred` on purpose: a layout
   *  can be centred without reinterpreting the author's first paragraph, and
   *  that reinterpretation is the part that needs saying out loud on the
   *  screen. */
  headlineFirstBlock: boolean;
  /** The `font` shorthand for the body's paragraphs and the sign-off. The
   *  small print keeps its own 12px sans in every look. */
  bodyFont: string;
};

/** The body type of Feature, Spotlight and Poster — the size every layout
 *  used before Journal and Postcard brought a serif. */
const SANS_BODY = "400 14.5px/1.65 Arial,sans-serif";
/** Journal and Postcard set the words like a letter. Georgia is on every
 *  desktop and phone a mail client runs on; Times is its stand-in where not.
 *  A size up from the sans, because a serif at 14.5px reads small. */
const SERIF_BODY = "400 16px/1.7 Georgia,Times,serif";

/**
 * The inks the four light looks share. They differ in their grounds and
 * their shells, not in their ink, so the ink is written once.
 *
 * These are the inks the retired Plain and Branded layouts used, kept on
 * purpose: they were measured to AAA on 28 Nov 2026, and every ground below
 * was chosen so they still clear 7:1 on it. tests/email-looks.test.ts
 * measures each one against the ground it is actually painted on.
 */
const LIGHT_INKS = {
  ink: "#3c372f",
  inkStrong: "#26221d",
  /*
    AAA since 28 Nov 2026 (1.4.6). The small print was #746d61, 5.12:1 at
    12px: AA, and the one ink in the message under the product's bar. It is
    now the old price ink, #57503f (8.00:1 on white, 7.55:1 on Journal's
    paper), and the price steps up again to stay a shade stronger.
  */
  inkMuted: "#57503f",
  priceInk: "#48423a",
} as const;

/**
 * Journal: a warm paper column on a slightly deeper cream, the photograph
 * across the top of it, a serif headline ranged left with a short bar of the
 * brand colour under it.
 *
 * The accent is resolved against the PAPER, not white: links in the body sit
 * on the paper, and it is the darker of the two grounds (products are on
 * white cards), so it is the harder one.
 */
const JOURNAL_PALETTE: EmailPalette = {
  canvas: "#f1ebdf",
  surface: "#fbf8f2",
  ...LIGHT_INKS,
  rule: "#e4dccd",
  productBg: "#ffffff",
  ground: "light",
  accentOn: "#fbf8f2",
  accentMin: AAA_CONTRAST,
  centred: false,
  headlineFirstBlock: true,
  bodyFont: SERIF_BODY,
};

/**
 * Spotlight: a white card on a light grey ground, the photograph beside the
 * headline and the opening sentence. One thing, said once.
 */
const SPOTLIGHT_PALETTE: EmailPalette = {
  canvas: "#efefec",
  surface: "#ffffff",
  ...LIGHT_INKS,
  rule: "#e7e4dd",
  productBg: "#ffffff",
  ground: "light",
  accentOn: "#ffffff",
  accentMin: AAA_CONTRAST,
  centred: false,
  headlineFirstBlock: true,
  bodyFont: SANS_BODY,
};

/**
 * Poster: the brand colour as a block across the top with the headline in it,
 * then the photograph, then the words on white.
 *
 * The block is the ACCENT, resolved against white like every link in the
 * message, so white type on it clears 7:1 by the same arithmetic — contrast
 * is symmetric. A pale brand yellow is darkened to an ochre that white can sit
 * on, rather than painted as authored under type nobody can read.
 */
const POSTER_PALETTE: EmailPalette = {
  canvas: "#eeeeeb",
  surface: "#ffffff",
  ...LIGHT_INKS,
  rule: "#e7e4dd",
  productBg: "#ffffff",
  ground: "light",
  accentOn: "#ffffff",
  accentMin: AAA_CONTRAST,
  centred: false,
  headlineFirstBlock: true,
  bodyFont: SANS_BODY,
};

/**
 * Postcard: a white card with a framed photograph on a sand ground, and the
 * message under it like the back of a card. No headline: a postcard opens
 * with a greeting, so the first paragraph stays a paragraph.
 *
 * Every word sits on the white card, the small print included, so the sand is
 * free to be as soft as it likes.
 */
const POSTCARD_PALETTE: EmailPalette = {
  canvas: "#ebe2d4",
  surface: "#ffffff",
  ...LIGHT_INKS,
  rule: "#e2d8c8",
  productBg: "#ffffff",
  ground: "light",
  accentOn: "#ffffff",
  accentMin: AAA_CONTRAST,
  centred: false,
  headlineFirstBlock: false,
  bodyFont: SERIF_BODY,
};

/**
 * Editorial: near-black, with ink chosen for the ground rather than borrowed
 * from the light one.
 *
 * #0b0b0b rather than #000000. Several clients — Outlook.com above all —
 * invert or "helpfully" adjust pure black in their own dark mode; a value a
 * shade off is left alone, and no reader can tell the difference.
 *
 * The greys are NOT the ones the email this was modelled on used. That one
 * painted its headline and its launch details in a mid-grey that measures
 * around 2.5:1 on black — the launch time was very nearly invisible, which is
 * the one fact the message existed to deliver. These are 7:1 or better.
 */
const EDITORIAL_PALETTE: EmailPalette = {
  canvas: "#0b0b0b",
  surface: "#0b0b0b",
  ink: "#e8e8e8",
  inkStrong: "#ffffff",
  inkMuted: "#b4b4b4",
  priceInk: "#d2d2d2",
  rule: "#3d3d3d",
  productBg: "#151515",
  ground: "dark",
  /*
    The PRODUCT CARD, not the canvas — the lighter of the two grounds the
    accent is painted on, and therefore the harder one. A linked product name
    sits on #151515; resolving against #0b0b0b gave a colour that measured
    7.01:1 on the canvas and 6.51:1 where it actually appeared. Measured in a
    browser on 27 Sep 2026; the difference is invisible to the eye and exactly
    the kind of thing a token sheet gets wrong.
  */
  accentOn: "#151515",
  accentMin: AAA_CONTRAST,
  centred: true,
  headlineFirstBlock: true,
  bodyFont: SANS_BODY,
};

export const PALETTES: Record<TemplateKey, EmailPalette> = {
  editorial: EDITORIAL_PALETTE,
  journal: JOURNAL_PALETTE,
  spotlight: SPOTLIGHT_PALETTE,
  poster: POSTER_PALETTE,
  postcard: POSTCARD_PALETTE,
};

/**
 * The key a stored value renders as: itself when it is one, the default when
 * it is not. One function, so the palette and the shell can never be chosen
 * from two different answers — a "plain" row painted in the default's inks
 * inside some other look's shell is a page nobody measured.
 */
export function lookFor(templateKey: string): TemplateKey {
  return isTemplateKey(templateKey) ? templateKey : DEFAULT_TEMPLATE_KEY;
}

export function paletteFor(templateKey: string): EmailPalette {
  // Not a bare index: an unknown key in an old row must render as something
  // legible rather than as undefined.ink.
  return PALETTES[lookFor(templateKey)];
}

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c]!,
  );
}

/** The campaign fields the renderer needs. A subset of the `campaigns` row. */
export type RenderableCampaign = {
  subject: string;
  preheader: string | null;
  templateKey: string;
  body: string;
};

export type RenderedEmail = {
  subject: string;
  text: string;
  html: string;
};

/**
 * Who the law says this message is from.
 *
 * `workspaceName` is always known. The other two come from the `workspaces`
 * row and are nullable on purpose (db/schema.ts): a fake postal address in a
 * real marketing email is worse than not sending at all, because it is an
 * affirmative falsehood in the one field the statute is about. So the schema
 * refuses to guess, and the send refuses to proceed.
 */
export type SenderIdentity = {
  workspaceName: string;
  /** Registered or trading name. Falls back to workspaceName for display. */
  legalName: string | null;
  /** Physical postal address. Null means this workspace cannot send. */
  postalAddress: string | null;
};

/**
 * The look of the message, as the client chose it.
 *
 * Separate from SenderIdentity because the two answer different questions and
 * have opposite failure modes. Identity is a legal requirement whose absence
 * must STOP a send; brand is decoration whose absence must not. Nothing here
 * can ever refuse to render.
 */
export type Brand = {
  /** Picked hex, or null for the Postbox default. Never trusted as authored. */
  accentHex: string | null;
  /** e.g. "— Emma, Open Door Bakery". Null to append nothing. */
  signOff: string | null;
  /** From emailLogos in lib/brand-logo.ts. Null shows the business name. */
  logo: EmailLogos | null;
};

/** No brand chosen. A workspace that has never opened the setting sends this. */
export const NO_BRAND: Brand = { accentHex: null, signOff: null, logo: null };

/**
 * The accent Postbox uses when a client has not picked one: the light theme's
 * --accent, Postbox's own green (tests/newsletter-brand.test.ts keeps the two
 * in step). It was the retired terracotta #c14a22 until 22 Nov 2026. About
 * 10:1 on white, well past the bar every client colour is held to.
 */
export const DEFAULT_EMAIL_ACCENT = "#174a33";

export const SIGN_OFF_MAX = 120;

/**
 * A sign-off as it is stored: one line, trimmed, capped. Null for empty.
 *
 * Single line because a newline here would become a line break in every
 * campaign footer, and a sign-off is a sign-off, not a second body.
 *
 * Lives here, beside SIGN_OFF_MAX, rather than inline in the route so it can be
 * tested: the inline version lost its backslash and became a regex that
 * deleted every letter "s", so "Best wishes" was saved as "Be t wi he " and
 * sent that way in every campaign. See AGENTS.md on backslashes.
 */
export function normalizeSignOff(raw: string): string | null {
  const line = raw.replace(/\s+/g, " ").trim().slice(0, SIGN_OFF_MAX);
  return line || null;
}

/**
 * The hex actually written into the message.
 *
 * ── NOTHING TRUSTS THE STORED VALUE ──
 * Three separate reasons, and only the first is about legibility:
 *
 *  1. A brand colour is picked to look good on a shopfront, not to be legible
 *     as 14px link text. darkenToContrast fixes the ones that are not, and
 *     leaves the ones that are exactly as authored.
 *  2. This string is interpolated into a `style` attribute. Re-parsing it and
 *     re-emitting a canonical `#rrggbb` means nothing else can survive the
 *     round trip — a stored value of `red;x:url(y)` becomes the default, not
 *     an injection.
 *  3. The column is nullable and the rows predate the setting, so null is the
 *     common case rather than the edge one.
 */
export function emailAccent(
  accentHex: string | null,
  backgroundHex: string,
  // AAA by default (28 Nov 2026), so the Settings preview of a brand colour
  // (BusinessDetails ColourEditor) shows the shade a light email really uses.
  minimum = AAA_CONTRAST,
): string {
  const picked = parseHex(accentHex) ?? parseHex(DEFAULT_EMAIL_ACCENT)!;
  const ground = parseHex(backgroundHex) ?? parseHex("#ffffff")!;
  return toHex(darkenToContrast(picked, ground, minimum));
}

/**
 * The gate. Returns the identity when it is lawful to send, or null.
 *
 * Callers must check this BEFORE claiming recipient rows — claim-before-send
 * means a row claimed and then abandoned is an email nobody receives and
 * nobody retries. Refusing the whole batch up front costs nothing and loses
 * no one.
 */
/**
 * The From header: the client's name over the shared sending address.
 *
 * ── WHY THIS EXISTS ──
 * `CAMPAIGN_FROM_ADDRESS` is ONE address for the whole platform, on the
 * verified marketing subdomain, and it was passed to the deliverer verbatim.
 * So WILLOW's first campaign arrived from "newsletter@news.postbox.help" and
 * Gmail showed the sender as "newsletter" — while that same client's ticket
 * replies and welcome emails arrive from "WILLOW", because those go through
 * lib/email.ts, which has composed a display name all along.
 *
 * That is worse than untidy. The From line is the first thing a subscriber
 * judges, they signed up to a shop rather than to us, and an unrecognised
 * sender is markedly likelier to be reported as spam — which on a shared
 * domain is a cost every other client pays.
 *
 * The ADDRESS is unchanged: one verified domain, one envelope, the
 * reputation-isolation argument for the marketing subdomain intact. Only the
 * display name varies, per workspace. Since 1 Jan 2027 a workspace can have an
 * address of its own as well. senderFor (lib/sender.ts) puts the name on that
 * with this too, and decides which of the two an email is from.
 *
 * ── QUOTING ──
 * A display name containing a comma, a quote or any other RFC 5322 "special"
 * has to be a quoted-string, or the header parses as two addresses and the
 * message is rejected or mangled. "Smith, Baker & Co" is an ordinary business
 * name, so this is a real case and not a theoretical one.
 */
export function campaignFromHeader(
  workspaceName: string,
  address: string,
): string {
  /*
    An address already carrying a display name keeps it.

    CAMPAIGN_FROM_ADDRESS may be set to `Postbox <news@…>` by whoever
    configured the environment, and wrapping that again produces
    `"WILLOW" <Postbox <news@…>>`, which is not an address at all. Take what is
    inside the angle brackets and use that.
  */
  const angled = /<([^>]+)>/.exec(address);
  const bare = (angled ? angled[1] : address).trim();

  // Resend refuses the whole email over an angle bracket in the name, quoted or
  // not (tried 1 Jan 2027), and a line break has no business in a header.
  const name = workspaceName.replace(/[<>\p{Cc}]+/gu, " ").replace(/ {2,}/g, " ").trim();
  if (!name) return bare;

  // Quote only when it is needed, so the common case stays readable in a
  // header a person may have to debug.
  const needsQuoting = /[(),.:;@[\]\\"]/.test(name);
  if (!needsQuoting) return `${name} <${bare}>`;

  const escaped = name.replace(/([\\"])/g, "\\$1");
  return `"${escaped}" <${bare}>`;
}

export function mailableSender(
  sender: SenderIdentity,
): SenderIdentity | null {
  return (sender.postalAddress ?? "").trim() ? sender : null;
}

/**
 * Footer appended to EVERY campaign, in both parts, regardless of what the
 * author wrote.
 *
 * A visible unsubscribe link is not optional — CAN-SPAM requires it, GDPR
 * requires the withdrawal to be as easy as the consent, and Gmail's bulk
 * sender rules expect it alongside the header. Making it a template the client
 * can edit means one client eventually deletes it and the deliverability
 * damage lands on every other tenant sharing the sending domain. So it is
 * appended by the renderer and there is no setting to turn it off.
 *
 * If the author *also* used {unsubscribe_url} in the body, they get two links.
 * That is the correct trade: a duplicated link is untidy, a missing one is
 * unlawful.
 */
/**
 * The client's sign-off, between their words and the legal footer.
 *
 * Deliberately NOT part of the body. Somebody writing a newsletter should not
 * have to remember to sign it, and a sign-off typed into the body once is a
 * sign-off missing from every campaign after the first. It also sits ABOVE the
 * unsubscribe block, so the message ends with a person rather than with a
 * compliance paragraph.
 */
function signOffText(brand: Brand): string {
  const line = (brand.signOff ?? "").trim();
  return line ? `

${line}` : "";
}

function signOffHtml(brand: Brand, palette: EmailPalette): string {
  const line = (brand.signOff ?? "").trim();
  if (!line) return "";
  // Escaped like everything else: this is client-authored text reaching a
  // stranger's mail client.
  const safe = escapeHtml(line).replace(/\n/g, "<br />");
  return `<p style="margin:22px 0 0;font:${palette.bodyFont};color:${palette.ink};${align(palette)}">${safe}</p>`;
}

/** `text-align:center;` where the layout is centred, nothing where it is not.
 *  Nothing, rather than `left`: left is the default, and an extra declaration
 *  in every paragraph is bytes for no reason. */
function align(palette: EmailPalette): string {
  return palette.centred ? "text-align:center;" : "";
}

function unsubscribeFooterText(url: string, sender: SenderIdentity): string {
  return `\n\n—\nDon't want these emails? Unsubscribe: ${url}\n\n${senderBlockText(
    sender,
  )}`;
}

function unsubscribeFooterHtml(
  url: string,
  sender: SenderIdentity,
  accent: string,
  palette: EmailPalette,
): string {
  const safe = escapeHtml(url);
  const identity = escapeHtml(senderBlockText(sender)).replace(/\n/g, "<br />");
  /*
    ── THE FOOTER GREY WAS 2.78:1 ──
    #a49a89 on the white card measured 2.78:1, and 2.62:1 against the #faf8f4
    page behind it, at 12px. Under AA by a wide margin, on the two lines that
    are least optional in the whole message: the unsubscribe prompt, and the
    postal identification CAN-SPAM and PECR require in every commercial email.

    "Clear and conspicuous" is the standard those rules actually use, and a
    grey a third of the way to the background is a poor answer to it — quite
    apart from the reader who simply cannot make it out. Darkened along the
    same hue to 5.10:1 on the card and 4.81:1 on the page, and on 28 Nov 2026
    to AAA: 8.00:1 on the card, 7.54:1 on the page (EmailPalette inkMuted).

    It is muted ON PURPOSE and stays muted: this is the small print, and the
    point is that small print still has to be readable.
  */
  return `<p style="margin:28px 0 0;font:400 12px/1.6 Arial,sans-serif;color:${palette.inkMuted};${align(palette)}">Don&rsquo;t want these emails? <a href="${safe}" style="color:${accent};text-decoration:underline;">Unsubscribe</a>.</p>
<p style="margin:10px 0 0;font:400 12px/1.6 Arial,sans-serif;color:${palette.inkMuted};${align(palette)}">${identity}</p>`;
}

/**
 * Who sent this, and from where — the CAN-SPAM identification block.
 *
 * The statute wants a valid PHYSICAL postal address in every commercial
 * message. `mailableSender()` is what guarantees there is one; this function
 * only formats it, and throws rather than emitting a footer without one,
 * because a footer that silently omits the address is the exact failure the
 * gate exists to prevent.
 *
 * The name falls back to the workspace name when no legal name is recorded.
 * That is a presentation fallback, not an invention: the workspace name is
 * what the client typed for themselves, and it is already the From name on
 * this message.
 */
function senderBlockText(sender: SenderIdentity): string {
  const address = (sender.postalAddress ?? "").trim();
  if (!address) {
    throw new Error(
      "renderCampaign: no postal address. A commercial message may not be " +
        "built without one — gate the send with mailableSender() first.",
    );
  }
  const name = (sender.legalName ?? "").trim() || sender.workspaceName.trim();
  /*
    Single-line: a multi-line address pasted by the client is normalised to
    comma separation so it reads as an address rather than as body copy.

    The trailing separator strip is not tidiness. People write addresses with
    a comma at the end of each line — it is how an address is written — and
    this joiner then adds its own, so WILLOW's first real campaign carried
    "WILLOW, 12 Mill Lane,, Stroud,, GL5 1AB" in the footer on
    14 Sep 2026. That block is the CAN-SPAM identification, the one part of a
    marketing email the law is specific about, and it went out looking like a
    string-handling bug because it was one.

    Only a trailing comma or semicolon goes, and only at the end of a line:
    the punctuation a person typed INSIDE a line is theirs.
  */
  const oneLine = address
    .split(/\n+/)
    .map((line) => line.trim().replace(/[,;]+$/, "").trim())
    .filter(Boolean)
    .join(", ");
  return name ? `${name}, ${oneLine}` : oneLine;
}

/**
 * Turn authored plain text into HTML paragraphs.
 *
 * The body is authored as text, not HTML, so the escape here is total: a
 * subscriber name containing `<script>` or a client pasting raw markup cannot
 * inject anything into what other people receive. Bare URLs are linkified
 * AFTER escaping, so the href can only ever contain characters that survived
 * the escape.
 */
function paragraphsHtml(
  blocks: string[],
  accent: string,
  palette: EmailPalette,
): string {
  return blocks
    .map((block) => {
      const linked = textHtml(block).replace(
        /(https?:\/\/[^\s<]+)/g,
        (url) => `<a href="${url}" style="color:${accent};">${url}</a>`,
      );
      return `<p style="margin:0 0 16px;font:${palette.bodyFont};color:${palette.ink};${align(palette)}">${linked}</p>`;
    })
    .join("\n");
}

/** Authored text as HTML: escaped completely, its single line breaks kept. */
function textHtml(block: string): string {
  return escapeHtml(block).replace(/\n/g, "<br />");
}

/**
 * The body's blocks. A blank line between two runs of text makes two; a
 * single newline stays inside its block, which is how a date, a time and a
 * place stay one stack.
 */
function bodyBlocks(text: string): string[] {
  return text.split(/\n{2,}/);
}

/*
  ── THE OPENING LINE IS THE HEADLINE ──
  In every look but Postcard (`headlineFirstBlock`), and it is the one
  convention in this file that a reader of the body text alone would not
  predict. Three things make it discoverable rather than surprising: the
  composer says so under the body box while such a look is selected, the
  live preview beside the box shows it happening as you type, and the
  starter templates written for these looks open with a headline rather than
  a greeting. It costs no schema — the alternative was a `headline` column,
  a field every write path has to remember for the benefit of some layouts.

  WHERE it goes is the shell's business: centred over a rule in Feature,
  set in serif in Journal, beside the photograph in Spotlight, inside the
  colour block in Poster. renderCampaign splits it off and hands it over.
*/

/**
 * Feature's headline: letter-spaced and centred, over a hairline.
 *
 * text-transform is not relied on: Outlook's Word renderer ignores it, so a
 * client who wants capitals types capitals. What it always gets is the size,
 * the letter-spacing and the rule under it.
 */
function editorialHeadlineHtml(block: string, palette: EmailPalette): string {
  return `<p style="margin:0 0 14px;font:400 17px/1.45 Arial,sans-serif;letter-spacing:2px;text-transform:uppercase;color:${palette.inkStrong};text-align:center;">${textHtml(block)}</p>
${hairline(palette)}`;
}

/**
 * The rule under the headline.
 *
 * A table cell with a background, not a border-top and not an <hr>: borders
 * on empty elements collapse in Outlook and an <hr> is styled differently by
 * every client. accentBar below is the same trick, in the brand colour.
 */
function hairline(palette: EmailPalette): string {
  return `<table role="presentation" align="center" cellpadding="0" cellspacing="0" style="margin:0 auto 22px;"><tr><td width="200" height="1" style="width:200px;height:1px;line-height:1px;font-size:0;background:${palette.rule};">&nbsp;</td></tr></table>`;
}

/**
 * A short bar of the brand colour under a headline that is ranged left.
 * Decoration, so it carries no meaning a reader could miss: the headline above
 * it is the content.
 */
function accentBar(accent: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px;"><tr><td width="48" height="3" style="width:48px;height:3px;line-height:3px;font-size:0;background:${accent};">&nbsp;</td></tr></table>`;
}

/**
 * A headline as a real heading, for the looks that have one.
 *
 * <h1>, not a styled <p>: a screen reader in a mail client lists the headings
 * of a message the same way it does a web page's (1.3.1), and an email has
 * exactly one headline. `style` must state margin, font and colour — the
 * properties a client's own h1 styles touch, margin above all, which Outlook
 * otherwise sets to a full line. Feature keeps the <p> it shipped with;
 * tests/campaign-editorial.test.ts pins that markup, and changing it is a
 * separate decision.
 */
function headingHtml(block: string, style: string): string {
  return `<h1 style="${style}">${textHtml(block)}</h1>`;
}

// ── Images ───────────────────────────────────────────────────────

export type HeroImage = {
  /** Absolute https URL. Validated by safeImageUrl before it is rendered. */
  url: string;
  /** What a reader with images off sees. Required — see below. */
  alt: string;
};

/**
 * Is this a URL we are willing to put in an <img src> in somebody's email?
 *
 * ── WHY A WHITELIST AND NOT AN ESCAPE ──
 * Escaping would be enough to stop the attribute being broken out of, and it
 * is applied anyway. This is the other half: a `javascript:` or `data:` URL
 * is perfectly well-formed and perfectly escapable, and neither belongs in
 * mail we send on a client's behalf. Only https survives — not even http,
 * because a mixed-content image in an email is both blocked by some clients
 * and a downgrade of the client's own site.
 *
 * Nothing here fetches the URL. The recipient's mail client does, which is
 * also why an unreachable one degrades to the alt text rather than to an
 * error we could have caught.
 */
export function safeImageUrl(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value || value.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  // Credentials in a URL are a phishing shape (https://trusted.com@evil.io)
  // and no image host needs them.
  if (u.username || u.password) return null;
  return u.toString();
}

/**
 * The hero image, as a table row above the body.
 *
 * ── EVERY DECISION HERE IS ABOUT IMAGES BEING OFF ──
 * Gmail and Outlook block remote images by default for a sender you have not
 * corresponded with, which is most recipients of a first newsletter. So:
 *
 *  - `alt` is required by the type, not optional. A blocked image with no alt
 *    is a blank gap where the client thought their photo was.
 *  - The image is never the only place a fact lives. That is a rule for the
 *    composer to enforce on the author, and it is written on the screen.
 *  - An explicit `width` attribute AND a max-width style: Outlook ignores the
 *    style and will render a 3000px photo at 3000px without the attribute.
 *  - `display:block` kills the baseline gap under the image, which otherwise
 *    shows as a stripe of card colour that looks like a rendering fault.
 *
 * No link around it by default. A picture that navigates somewhere the reader
 * did not ask to go is a dark pattern, and the body can carry a link.
 */
function heroImageHtml(hero: HeroImage, width: number, extraStyle = ""): string {
  /*
    The width is the look's: 600 where the photograph runs to the edges of
    the message (Feature, Journal, Poster), the column's width where it sits
    inside something (Spotlight's left column, Postcard's frame). The `width`
    attribute and the max-width always agree, for Outlook, as above.
  */
  return `<img src="${escapeHtml(hero.url)}" alt="${escapeHtml(hero.alt)}" width="${width}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;${extraStyle}" />`;
}

// ── Products ─────────────────────────────────────────────────────

/**
 * How many products one campaign may carry.
 *
 * Twelve is not a technical limit. It is the point past which a newsletter is
 * a catalogue, every image is another remote fetch on somebody's phone, and
 * the message clips in Gmail — which truncates at around 102KB and hides the
 * unsubscribe footer behind a "View entire message" link when it does.
 */
export const MAX_PRODUCTS = 12;

const PRODUCT_NAME_MAX = 120;
const PRODUCT_PRICE_MAX = 40;

export type ProductsResult =
  | { ok: true; value: CampaignProduct[] }
  | { ok: false; error: string };

/**
 * Validate the products a client submitted.
 *
 * Refuses rather than silently dropping, for the same reason the hero image
 * does: a row that vanishes on save teaches nothing, and "it needs to start
 * with https" is one sentence.
 */
export function parseProducts(raw: unknown): ProductsResult {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "Products must be a list." };
  if (raw.length > MAX_PRODUCTS) {
    return { ok: false, error: `A campaign can carry up to ${MAX_PRODUCTS} products.` };
  }

  const value: CampaignProduct[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      return { ok: false, error: "Products must be a list." };
    }
    const row = entry as Record<string, unknown>;

    const name = normaliseLine(row.name, PRODUCT_NAME_MAX);
    // A nameless row is how an empty form field reaches here. Skipped rather
    // than refused: the composer keeps a blank row on screen for the next
    // entry, and refusing to save because of it would be maddening.
    if (!name) continue;

    let imageUrl: string | null = null;
    if (row.imageUrl !== undefined && row.imageUrl !== null && String(row.imageUrl).trim()) {
      imageUrl = safeImageUrl(String(row.imageUrl));
      if (!imageUrl) {
        return {
          ok: false,
          error: `The image link for "${name}" can't be used. It needs to start with https://`,
        };
      }
    }

    let url: string | null = null;
    if (row.url !== undefined && row.url !== null && String(row.url).trim()) {
      url = safeImageUrl(String(row.url));
      if (!url) {
        return {
          ok: false,
          error: `The link for "${name}" can't be used. It needs to start with https://`,
        };
      }
    }

    value.push({
      name,
      imageUrl,
      price: normaliseLine(row.price, PRODUCT_PRICE_MAX),
      url,
    });
  }

  return { ok: true, value };
}

/**
 * Re-check a stored products list at the point of sending.
 *
 * parseProducts REFUSES a bad link, because the client typed it and wants to
 * know. This does the opposite and DROPS one, because by now the campaign is
 * already in flight and the client is not at a screen: an unusable URL is a
 * product without a link, not five hundred emails that never went. Same shape
 * as the hero image's re-validation in sendCampaignBatch, and the same reason
 * — this is the last point before a stored string becomes an href in somebody
 * else's mail.
 */
export function sanitiseStoredProducts(raw: unknown): CampaignProduct[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_PRODUCTS)
    .flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const row = entry as Record<string, unknown>;
      const name = normaliseLine(row.name, PRODUCT_NAME_MAX);
      if (!name) return [];
      return [
        {
          name,
          imageUrl: typeof row.imageUrl === "string" ? safeImageUrl(row.imageUrl) : null,
          price: normaliseLine(row.price, PRODUCT_PRICE_MAX),
          url: typeof row.url === "string" ? safeImageUrl(row.url) : null,
        },
      ];
    });
}

/**
 * The products, as text.
 *
 * ── WHY THIS EXISTS WHEN THE HERO IMAGE HAS NO TEXT PART ──
 * A hero image is decoration: there is no text representation of a
 * photograph, and its alt in the plain part would read as a stray caption.
 * A product is CONTENT. The name, the price and the link are facts the
 * message is about, and a reader on a text-only client — or a screen reader
 * working through the plain part — must get them. Leaving these out of the
 * text would make the HTML the only complete version of the email.
 */
function productsText(products: CampaignProduct[]): string {
  if (products.length === 0) return "";
  const lines = products.map((p) => {
    const head = p.price ? `${p.name} — ${p.price}` : p.name;
    return p.url ? `${head}\n${p.url}` : head;
  });
  return `\n\n${lines.join("\n\n")}`;
}

/**
 * The products, as a two-across grid.
 *
 * ── WHY A TABLE AND NOT FLEX OR GRID ──
 * Outlook on Windows renders through Word, which supports neither. A table
 * with two cells per row is the only layout that is the same everywhere, and
 * it is why every commercial email in your inbox is built from them.
 *
 * ── WHY TWO ACROSS, AND WHAT HAPPENS ON A PHONE ──
 * The shell is 560px, so two cells is about 236px each — enough for a
 * readable photo and a price. A phone keeps them side by side and loses the
 * box instead, so the photos have the room its border and padding took
 * (Jordan, 1 Jan 2027). Until then the cards stacked there. See emailHead for
 * the rules, and for what happens where a client strips them.
 *
 * A product with nobody beside it, the last of an odd count or the only one,
 * sits in the middle of its row at the size of the others: stretched across
 * the row it reads as a mistake, and on the left it left half the email empty
 * (Jordan, 2 Jan 2027). The only product of an email fills a phone's width.
 */
function productsHtml(
  products: CampaignProduct[],
  accent: string,
  palette: EmailPalette,
): string {
  if (products.length === 0) return "";

  /*
    ── THE GUTTER IS PADDING, NOT A SPACER COLUMN ──
    It was a third <td> of width 16 between the two cells, and on the live
    site the two photos touched: two cells asking for 50% plus a 16px column
    is 116% of the row, and what a browser gives back is the spacer squeezed
    to nothing. The images, being width:100% of their own cells, then met in
    the middle.

    Padding inside the cell cannot be squeezed away like that, and Outlook's
    Word renderer honours it. 10px each side of the seam is the 20px gap;
    the outer edges take none, so the grid still lines up with the body text
    above it.
  */
  const gutter = (side: "left" | "right") =>
    side === "left" ? "padding:0 10px 18px 0;" : "padding:0 0 18px 10px;";

  // The cells centre the photo, for Outlook; a name and a price go the way
  // the rest of the look does.
  const words = palette.centred ? "" : "text-align:left;";

  const card = (p: CampaignProduct): string => {
    // The photo fills its card (Jordan, 2 Jan 2027: "always center or taking
    // up more space"). It was capped at 216 from 11 Sep 2026, when it had no
    // card, and sat to the left of one with a gap beside it. Outlook ignores
    // the style and lays out to the attribute, which is narrower than every
    // look's card, so its cell centres it there. Not a div round the photo:
    // Outlook is unsure of a link round a block, and the photo is most of what
    // people press.
    //
    // alt="" because the name is printed right under it, inside the same
    // link (WCAG technique H2). With the name as alt as well, a screen
    // reader read every product twice, "Sourdough loaf, Sourdough loaf,
    // £4.20, link", and with images blocked the name showed twice too.
    const img = p.imageUrl
      ? `<img src="${escapeHtml(p.imageUrl)}" alt="" width="200" style="display:block;width:100%;height:auto;border:0;border-radius:10px;margin:0 0 8px;" />`
      : "";
    /*
      Always a line, even with no price — a non-breaking space rather than
      nothing. With `valign="bottom"` above it, every cell's text block is the
      same two lines high, so the names in a pair sit on the same line as each
      other and the prices under them do too.
    */
    const price = `<div style="font:400 13px/1.4 Arial,sans-serif;color:${palette.priceInk};margin:2px 0 0;${words}">${
      p.price ? escapeHtml(p.price) : "&nbsp;"
    }</div>`;
    /*
      The name is still drawn as the link — accent, underlined — but the
      anchor is the whole card below, not this text. Nested anchors are
      invalid HTML and clients resolve them unpredictably, so there is
      exactly one per product.

      Its colour is stated here rather than inherited: an <a> with no colour
      on its children paints every line inside it link-blue in several
      clients, price included.
    */
    const nameInk = p.url
      ? `color:${accent};text-decoration:underline;`
      : `color:${palette.inkStrong};`;
    const name = `<div style="font:700 14px/1.4 Arial,sans-serif;${nameInk}${words}">${escapeHtml(p.name)}</div>`;
    /*
      ── WHY BOTTOM, NOT TOP ──
      Top-aligned, a product with no photo had its name at the top of the cell
      while its neighbour's sat below a 180px image — seen on the live site on
      11 Sep 2026, and it reads as a mistake rather than as a layout. Bottom
      anchors the text of both cells to the same baseline, so whatever the
      photos do above them (different heights, or none at all) the names line
      up. Jordan's call: align them.

      On a phone a column is about 130px, so one name often wraps and its
      neighbour's does not, and from the bottom that pushes one photo higher
      than the other. A pair that both have a photo, or both have none, is
      lined up from the top there instead (pb-top, set below). Two photos of
      different shapes then leave the names at different heights, as the
      wider layout does not.

      The alternative — images in their own table row, text in the next —
      aligns perfectly and would cut each product's one link in two.
    */
    /*
      ── THE WHOLE CARD IS THE TARGET ──
      Jordan, 11 Sep 2026: "make it so the image, and price are like in a box
      so its all clickable". The photo, the name and the price sit inside one
      anchor, so a thumb landing anywhere on the card opens the product —
      rather than only on a line of text roughly 90px wide, which is what a
      name-only link gives you on a phone.

      It is a <div> with identical styling when there is no URL, so a product
      without a link is the same box and not a smaller one. The anchor carries
      text-decoration:none; the underline lives on the name, which is what
      still says "this goes somewhere".

      Outlook ignores border-radius and draws square corners. That is the only
      difference there, and a square card is a card.
    */
    const boxStyle = `display:block;padding:10px;border:1px solid ${palette.rule};border-radius:12px;background:${palette.productBg};`;
    return p.url
      ? `<a class="pb-box" href="${escapeHtml(p.url)}" style="${boxStyle}text-decoration:none;">${img}${name}${price}</a>`
      : `<div class="pb-box" style="${boxStyle}">${img}${name}${price}</div>`;
  };

  const cell = (p: CampaignProduct, side: "left" | "right", className: string): string =>
    `<td${className} width="50%" valign="bottom" style="${gutter(side)}text-align:center;">${card(p)}</td>`;

  // Half the row less the 10px a paired card gives to its gutter, so the two
  // are one width. A table, because Outlook centres those and not a div.
  const alone = (p: CampaignProduct, className: string): string =>
    `<td colspan="2" style="padding:0 0 18px;"><table role="presentation"${className} width="50%" align="center" cellpadding="0" cellspacing="0" style="margin:0 auto;"><tbody><tr><td style="padding:0 5px;text-align:center;">${card(p)}</td></tr></tbody></table></td>`;

  const rows: string[] = [];
  for (let i = 0; i < products.length; i += 2) {
    const left = products[i]!;
    const right = products[i + 1];
    if (!right) {
      rows.push(`<tr>${alone(left, products.length === 1 ? ' class="pb-one"' : "")}</tr>`);
      continue;
    }
    const className = !left.imageUrl === !right.imageUrl ? ' class="pb-top"' : "";
    rows.push(`<tr>${cell(left, "left", className)}${cell(right, "right", className)}</tr>`);
  }

  return `<table role="presentation" class="pb-grid" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 12px;"><tbody>${rows.join("")}</tbody></table>\n`;
}

/**
 * Render one campaign for one recipient.
 *
 * Pure: the same inputs always give the same bytes, which is what lets the
 * composer preview and the (future) send loop agree.
 *
 * The preheader is emitted as a hidden div at the top of the HTML — the inbox
 * preview line after the subject. Without one, clients scrape the first
 * visible text, which is usually the greeting, so every campaign in the list
 * previews as "Hi there,".
 */
export function renderCampaign(input: {
  campaign: RenderableCampaign;
  recipient: { email: string; name: string | null };
  workspaceName: string;
  unsubscribeUrl: string;
  /**
   * Required. Throws when it carries no postal address — see senderBlockText.
   * Callers gate with mailableSender() before claiming any recipient row.
   */
  sender: SenderIdentity;
  /**
   * Required, not optional-with-a-default. Every call site has to say what
   * branding it is rendering with — the composer preview above all, because a
   * preview that quietly used the default while the send used the client's
   * colour is precisely the lie this file's purity note exists to prevent.
   * Pass NO_BRAND to mean "none chosen".
   */
  brand: Brand;
  /**
   * An image above the body, or null. Already validated — pass the result of
   * safeImageUrl, not a raw field, so an unusable URL fails at the edge that
   * can tell somebody about it rather than silently here.
   */
  hero?: HeroImage | null;
  /**
   * Products to show under the body, or none. Already validated — pass the
   * result of parseProducts, for the same reason as `hero`.
   */
  products?: CampaignProduct[];
}): RenderedEmail {
  const values = buildCampaignMergeValues({
    name: input.recipient.name,
    email: input.recipient.email,
    workspaceName: input.workspaceName,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  const subject = renderTemplate(input.campaign.subject, values);
  const bodyText = renderTemplate(input.campaign.body, values);
  const preheader = input.campaign.preheader
    ? renderTemplate(input.campaign.preheader, values)
    : "";

  const sender: SenderIdentity = {
    ...input.sender,
    workspaceName: input.workspaceName,
  };

  const text =
    bodyText +
    // Content, not decoration — unlike the hero image, which has no text
    // representation. See productsText.
    productsText(input.products ?? []) +
    signOffText(input.brand) +
    unsubscribeFooterText(input.unsubscribeUrl, sender);

  // One answer for both the palette and the shell. See lookFor.
  const look = lookFor(input.campaign.templateKey);
  const palette = PALETTES[look];

  /*
    Resolved against the ground the accent is READ on, which is the palette's
    job to know: the paper in Journal, white in the other light looks, and the
    product card in Feature, where darkenToContrast lightens rather than
    darkens — which is the whole reason that function handles both
    directions. Poster paints its colour block with this same value; see
    POSTER_PALETTE for why that is safe for the white type on it.
  */
  const accent = emailAccent(
    input.brand.accentHex,
    palette.accentOn,
    palette.accentMin,
  );

  const hiddenPreheader = preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preheader)}</div>\n`
    : "";

  /*
    The message in parts rather than as one string, because the looks put
    them in different places: the photograph runs edge to edge in three of
    them and sits in a column or a frame in the other two, and the headline
    goes over a rule, into a colour block or beside the photograph. A single
    `inner` string cannot be taken apart again once it is built.
  */
  const blocks = bodyBlocks(bodyText);
  const parts: MessageParts = {
    title: subject,
    preheader: hiddenPreheader,
    hero: input.hero ?? null,
    headline: palette.headlineFirstBlock ? (blocks[0] ?? "") : null,
    blocks: palette.headlineFirstBlock ? blocks.slice(1) : blocks,
    closing:
      productsHtml(input.products ?? [], accent, palette) +
      signOffHtml(input.brand, palette) +
      unsubscribeFooterHtml(input.unsubscribeUrl, sender, accent, palette),
    accent,
    palette,
    workspaceName: input.workspaceName,
    logo: input.brand.logo,
  };

  /*
    A record rather than a chain of ternaries. A chain is how a new layout
    silently renders as the last one in it — every unknown key falls through
    to the same else — and a record typed by TemplateKey does not compile
    until the new key has a shell of its own.
  */
  const shells: Record<TemplateKey, (m: MessageParts) => string> = {
    editorial: editorialShell,
    journal: journalShell,
    spotlight: spotlightShell,
    poster: posterShell,
    postcard: postcardShell,
  };
  const html = shells[look](parts);

  return { subject, text, html };
}

/** Everything a shell is built from. Every string in it is already safe HTML
 *  except `headline` and `blocks`, which are the author's text, unescaped. */
type MessageParts = {
  /** The rendered subject, for <title>. */
  title: string;
  /** The hidden preheader div, or "". */
  preheader: string;
  hero: HeroImage | null;
  /** The body's opening block, for a look that sets one as its headline. */
  headline: string | null;
  /** The rest of the body, one entry per paragraph. */
  blocks: string[];
  /** Products, sign-off and the legal footer, in that order. */
  closing: string;
  accent: string;
  palette: EmailPalette;
  workspaceName: string;
  logo: EmailLogos | null;
};

/**
 * The client's logo, in a row of its own at the top of the message, or nothing
 * when they have not added one (1 Jan 2027). It takes the place of their name
 * in type: mastheadHtml draws nothing beside it.
 *
 * ── ONE FOR LIGHT LOOKS AND ONE FOR DARK ──
 * Feature is the dark one. A client with only the other logo still gets it.
 * Each goes on a strip of the background it was made for. LOGO_PAPER in
 * lib/brand-logo.ts says what a mail app in dark mode does to that.
 *
 * ── WITH PICTURES BLOCKED ──
 * The alt is all there is, so it is the business name, in type that reads as
 * one. Width and height are both given because Outlook sizes by them alone.
 *
 * `radius` is the look's own corners, which the strip would paint square.
 */
function logoRow(m: MessageParts, radius = ""): string {
  const own = m.palette.ground;
  const ground = m.logo?.[own] ? own : own === "light" ? "dark" : "light";
  const logo = m.logo?.[ground];
  if (!logo) return "";
  const { url, width, height } = logo;
  const ink = (ground === "light" ? SPOTLIGHT_PALETTE : EDITORIAL_PALETTE).inkStrong;
  return `          <tr><td align="center" style="padding:16px 30px;background:${LOGO_PAPER[ground]};text-align:center;${radius}">
<img src="${escapeHtml(url)}" alt="${escapeHtml(m.workspaceName.trim())}" width="${width}" height="${height}" style="display:block;width:${width}px;max-width:100%;height:auto;margin:0 auto;border:0;font:700 14px/1.4 Arial,sans-serif;color:${ink};" />
          </td></tr>\n`;
}

/** The business name as a small letter-spaced line, above a photograph or a
 *  headline. The one thing in a message the author did not write and the
 *  reader most needs: who it is from. Nothing where a logo says it. */
function mastheadHtml(m: MessageParts, color: string, margin = "0"): string {
  const safe = m.logo ? "" : escapeHtml(m.workspaceName.trim());
  if (!safe) return "";
  return `<p style="margin:${margin};font:700 12px/1.4 Arial,sans-serif;letter-spacing:2px;text-transform:uppercase;color:${color};">${safe}</p>`;
}

/**
 * The <head> every look shares.
 *
 * ── IT WAS MISSING ENTIRELY UNTIL 11 SEPTEMBER 2026 ──
 * Neither of the two shells there were then had one. PROJECT_STATUS.md listed "no charset, no viewport"
 * as the cheapest fix in the repo and it stayed open for weeks, because
 * nothing visibly broke: most clients guess UTF-8 correctly. Most is not all,
 * and the guess fails on exactly the characters a British bakery writes —
 * £, é, the curly apostrophe in "we're".
 *
 * ── THE MEDIA QUERY IS THE REASON IT EXISTS NOW ──
 * A phone needs its own layout, and a media query is the only way to say so.
 * Apple Mail, Outlook mobile and the Gmail app honour it; the Gmail app drops
 * it for an address that is not Google's. Where it is dropped the products
 * keep their boxes, two across — small, not broken, which is the correct
 * thing for a progressive enhancement to degrade to.
 *
 * !important on the overrides: several clients inject their own rules, and
 * every one of these is answering an inline style.
 *
 * ── THE PRODUCTS ON A PHONE ──
 * Written here and not beside the rules, because a comment in there is sent
 * in every email.
 *  - table-layout and overflow-wrap hold the two columns equal: a long word
 *    in one name would otherwise widen its column and push the email
 *    sideways.
 *  - pb-box is the card. Without its border, ground and side padding the
 *    photo fills the column, and the words sit on the look's own surface,
 *    which tests/email-colour.test.ts measures them against. The 5px on top
 *    is for a product with no photo: its two lines are 40px, and a link is
 *    44. Every card has it, not only the short ones (min-height), so a
 *    pair's names still line up.
 *  - pb-one is the only product of an email that has one. It takes the whole
 *    width of a phone rather than the half it has beside a mouse.
 */
/*
  ── lang AND title, FROM 28 NOV 2026 ──
  No shell said what language it was in, so a screen reader in a mail
  client picked its own (3.1.1), and the head had no <title>, which is what
  a client shows for a message opened in its own tab or window (2.4.2). The
  title is the subject line the recipient already saw in their inbox.
  en-GB, like the product: Postbox is sold to British businesses.
*/
export const EMAIL_LANG = "en-GB";

/*
  ── BLACK IN DARK MODE TOO (Jordan, 1 Jan 2027) ──
  In dark mode, Gmail on a phone swapped the black look's colours and it came
  out white. "light only" is Gmail's own way to ask for an email to be left as it
  was drawn. It does so for Google Accounts, in its phone apps:
  https://developers.google.com/workspace/gmail/design/css
  The light looks still go dark with the phone, as a reader in dark mode expects.
*/
function emailHead(m: MessageParts): string {
  const scheme = m.palette.ground === "dark" ? "light only" : "light";
  return `  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="${scheme}" />
    <title>${escapeHtml(m.title)}</title>
    <style>
      @media only screen and (max-width: 480px) {
        .pb-col { display: block !important; width: 100% !important; max-width: 100% !important; }
        .pb-grid { table-layout: fixed !important; }
        .pb-grid td { overflow-wrap: break-word !important; }
        .pb-grid td, .pb-grid td div { text-align: center !important; }
        .pb-grid .pb-top { vertical-align: top !important; }
        .pb-one { width: 100% !important; }
        .pb-one td { padding: 0 !important; }
        .pb-box { padding: 5px 0 0 !important; border: 0 !important; background: none !important; }
        /* Spotlight's photograph column. Beside the words it keeps a 24px
           gutter on its right; stacked above them the gutter moves underneath,
           and the photograph takes the whole width instead of its 250px. */
        .pb-side { padding: 0 0 20px 0 !important; }
        .pb-side img { width: 100% !important; max-width: 100% !important; height: auto !important; }
      }
    </style>
  </head>`;
}

/**
 * The document every look is drawn inside: the head, the canvas, and one
 * centred cell for the look's own table. `padding` is the canvas showing
 * around that table.
 */
function emailDocument(m: MessageParts, padding: string, content: string): string {
  return `<!doctype html>
<html lang="${EMAIL_LANG}">
${emailHead(m)}
  <body style="margin:0;padding:0;background:${m.palette.canvas};">
    ${m.preheader}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${m.palette.canvas};">
      <tr><td align="center" style="padding:${padding};">
${content}
      </td></tr>
    </table>
  </body>
</html>`;
}

/**
 * The photograph in a row of its own. Nothing at all when there is none — an
 * empty row draws a stripe of canvas in Outlook, which reads as a gap
 * somebody left.
 */
function heroRow(img: string, cellStyle = ""): string {
  const style = cellStyle ? ` style="${cellStyle}"` : "";
  return img ? `          <tr><td${style}>\n${img}\n          </td></tr>\n` : "";
}

/** The headline, or nothing when the opening block is empty. */
function hasHeadline(m: MessageParts): m is MessageParts & { headline: string } {
  return (m.headline ?? "").trim() !== "";
}

/**
 * Journal: the light twin of Feature.
 *
 * A paper column on a cream ground. The business name in small capitals at
 * the top, the photograph across the column's full width, then the headline
 * in Georgia ranged left with a short bar of the brand colour under it, and
 * the words in Georgia beneath. Reads like the first page of a magazine
 * feature; nothing in it is louder than the photograph.
 */
function journalShell(m: MessageParts): string {
  const { palette } = m;
  const masthead = mastheadHtml(m, palette.inkMuted);
  const head = hasHeadline(m)
    ? headingHtml(
        m.headline,
        `margin:0 0 14px;font:700 30px/1.2 Georgia,Times,serif;color:${palette.inkStrong};`,
      ) +
      "\n" +
      accentBar(m.accent) +
      "\n"
    : "";
  const body = paragraphsHtml(m.blocks, m.accent, palette);
  return emailDocument(
    m,
    "28px 12px 40px",
    `        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${palette.surface};">
${logoRow(m)}${masthead ? `          <tr><td style="padding:24px 36px 20px;">${masthead}</td></tr>\n` : ""}${heroRow(m.hero ? heroImageHtml(m.hero, 600) : "")}          <tr><td style="padding:32px 36px 36px;">
${head}${body}
${m.closing}
          </td></tr>
        </table>`,
  );
}

/**
 * Spotlight: one thing, said once.
 *
 * A white card on a light grey ground. Across the top, the photograph on the
 * left and the words that matter on the right — the business name in the
 * brand colour, the headline, and the paragraph after it — so the picture and
 * the point are read together. A rule, then the rest of the message.
 *
 * On a phone the two columns stack (`pb-col`, and `pb-side` for the photo's
 * gutter), photograph first. Without a photograph the right column is simply
 * the top of the message.
 */
function spotlightShell(m: MessageParts): string {
  const { palette } = m;
  const [lede, ...rest] = m.blocks;
  const lead =
    mastheadHtml(m, m.accent, "0 0 10px") +
    (hasHeadline(m)
      ? headingHtml(
          m.headline,
          `margin:0 0 12px;font:700 24px/1.25 Arial,sans-serif;color:${palette.inkStrong};`,
        )
      : "") +
    (lede === undefined ? "" : paragraphsHtml([lede], m.accent, palette));
  /*
    250 + a 24px gutter leaves the words 266px of the 540 inside the card's
    padding: enough for a headline of a few words at 24px, which is what a
    headline is.
  */
  const top = m.hero
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="pb-col pb-side" width="250" valign="top" style="width:250px;padding:0 24px 0 0;">${heroImageHtml(
        m.hero,
        250,
        "border-radius:10px;",
      )}</td><td class="pb-col" valign="middle">${lead}</td></tr></table>`
    : lead;
  const rule = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;"><tr><td height="1" style="height:1px;line-height:1px;font-size:0;background:${palette.rule};">&nbsp;</td></tr></table>`;
  const body = paragraphsHtml(rest, m.accent, palette);
  return emailDocument(
    m,
    "28px 12px 40px",
    `        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${palette.surface};border-radius:14px;">
${logoRow(m, "border-radius:14px 14px 0 0;")}          <tr><td style="padding:30px 30px 8px;">
${top}
          </td></tr>
          <tr><td style="padding:14px 30px 32px;">
${rule}
${body}
${m.closing}
          </td></tr>
        </table>`,
  );
}

/**
 * The ink on Poster's colour block. White, and safe for any brand colour: the
 * block is the accent, which emailAccent has already resolved to 7:1 against
 * white (see POSTER_PALETTE). tests/email-looks.test.ts measures it against
 * the block a pale yellow brand colour actually produces.
 */
export const POSTER_BLOCK_INK = "#ffffff";

/**
 * Poster: loud on purpose.
 *
 * The brand colour as a block across the top of the message with the business
 * name and the headline in white inside it, the photograph under it edge to
 * edge, then the words on white. For a sale, a launch, a date — the one
 * message a customer should get from across the room.
 */
function posterShell(m: MessageParts): string {
  const { palette } = m;
  const masthead = mastheadHtml(m, POSTER_BLOCK_INK);
  const head = hasHeadline(m)
    ? headingHtml(
        m.headline,
        `margin:${masthead ? "16px" : "0"} 0 0;font:700 34px/1.15 Arial,sans-serif;color:${POSTER_BLOCK_INK};text-align:center;`,
      )
    : "";
  const body = paragraphsHtml(m.blocks, m.accent, palette);
  return emailDocument(
    m,
    "28px 12px 40px",
    `        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${palette.surface};">
${logoRow(m)}          <tr><td align="center" style="padding:40px 30px 44px;background:${m.accent};text-align:center;">
${masthead}${head}
          </td></tr>
${heroRow(m.hero ? heroImageHtml(m.hero, 600) : "")}          <tr><td style="padding:32px 30px 36px;">
${body}
${m.closing}
          </td></tr>
        </table>`,
  );
}

/**
 * Postcard: a thank-you, or a note from a person.
 *
 * A white card on a sand ground, the photograph inside a white frame at the
 * top of it, and the message under the photograph in Georgia like the back of
 * a card. No headline — a postcard starts with a greeting — so the first
 * paragraph is a paragraph.
 *
 * 540 wide rather than 600, so the sand shows round it on a desktop and it
 * reads as a card rather than as a page. 506 is the photograph inside the
 * 16px frame and the card's 1px border.
 */
function postcardShell(m: MessageParts): string {
  const { palette } = m;
  const masthead = mastheadHtml(m, palette.inkMuted, "0 0 18px");
  const body = paragraphsHtml(m.blocks, m.accent, palette);
  return emailDocument(
    m,
    "36px 14px 44px",
    `        <table role="presentation" width="540" cellpadding="0" cellspacing="0" style="width:100%;max-width:540px;background:${palette.surface};border:1px solid ${palette.rule};border-radius:4px;">
${logoRow(m, "border-radius:3px 3px 0 0;")}${heroRow(m.hero ? heroImageHtml(m.hero, 506) : "", "padding:16px 16px 0;")}          <tr><td style="padding:28px 34px 34px;">
${masthead}${body}
${m.closing}
          </td></tr>
        </table>`,
  );
}

/**
 * Editorial: the dark, centred, photography-first layout.
 *
 * ── WHERE IT CAME FROM ──
 * Jordan sent a fashion brand's launch email on 27 Sep 2026 — full-bleed
 * photograph on black, a letter-spaced headline with a rule under it, the
 * launch date stacked in the middle, two looks side by side — and said "this
 * would be a preset we would use". This is that shape, as a layout; the copy
 * that goes with it is the "Launch" entry in lib/campaign-templates.ts.
 *
 * ── WHAT IS DELIBERATELY NOT COPIED ──
 *  - The mid-grey ink. See EDITORIAL_PALETTE: the original's launch time was
 *    around 2.5:1 on black, and the launch time is the message.
 *  - A social icon row. Those are per-workspace URLs nothing stores yet, and
 *    a row of hardcoded icons pointing nowhere is worse than no row.
 *  - "Manage preferences". There is no preference centre; a link to one that
 *    does not exist is the thing RFC 8058 compliance is meant to prevent.
 *
 * ── SHELL NOTES ──
 * 600px, not 560: the hero runs edge to edge here and 600 is the widest a
 * message can be before Outlook's Word renderer starts clipping. The body
 * padding is on an inner cell so the picture can escape it. `color-scheme`
 * is never `dark` in emailHead — telling a client this is a dark message
 * invites it to re-darken what is already dark.
 */
function editorialShell(m: MessageParts): string {
  const { palette } = m;
  // The photograph in its own row with no padding, so it meets the edges of
  // the message — that IS the layout, and squared corners with it. A rounded
  // picture floating on black is the thing it exists not to be.
  const hero = m.hero ? heroImageHtml(m.hero, 600, "margin:0 0 26px;") : "";
  const head = editorialHeadlineHtml(m.headline ?? "", palette);
  const body = m.blocks.length
    ? `${head}\n${paragraphsHtml(m.blocks, m.accent, palette)}`
    : head;
  return emailDocument(
    m,
    "0 0 36px",
    `        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${palette.surface};">
${logoRow(m)}${heroRow(hero)}          <tr><td style="padding:34px 30px 0;">
${body}${m.closing}
          </td></tr>
        </table>`,
  );
}

// ── Input normalisation ──────────────────────────────────────────

/** Collapse whitespace, trim, cap. Null when nothing usable is left. */
function normaliseLine(raw: unknown, max: number): string | null {
  const value = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return value || null;
}

/**
 * What a brand new campaign starts with, instead of an empty box.
 *
 * ── WHY NOT A BLANK TEXTAREA ──
 * From the onboarding research: a blank field asks a time-poor non-expert to
 * do creative work at the moment they have the least context, and a default
 * turns creation into editing, which is far cheaper work. This is also the
 * only surface where the merge tokens are DEMONSTRATED rather than listed —
 * somebody who has never seen {first_name} learns what it does by watching
 * the preview beside them fill it in.
 *
 * ── THE SQUARE BRACKETS ARE THE POINT, AND THE RISK ──
 * The slots are deliberately not writable-sounding filler. They name the
 * decision the author has to make, which is the part a blank page makes hard.
 *
 * But shipping a default containing "[...]" invents a brand new way to mail
 * placeholder text to a real list, so unfilledSlots() below exists and the
 * composer surfaces it before anything can be scheduled. A default without
 * that check would be a worse screen than the blank one it replaced.
 *
 * ── IT ENDS MID-MESSAGE, AND THAT IS DELIBERATE ──
 * It used to close with "Thanks for reading, {company}". Products render
 * BETWEEN the body and the sign-off — the sign-off is meant to be the last
 * human thing before the unsubscribe block — so a closing inside the body put
 * the whole product grid underneath a goodbye. Seen on the live site on
 * 11 Sep 2026 and Jordan's call: drop it.
 *
 * The sign-off now comes from where it always should have, `brandSignOff` on
 * the workspace (Settings → Brand), which renders after the products for
 * every campaign rather than only for the ones that started from a template.
 * A workspace that has not set one ends at the unsubscribe footer, which is
 * why the brand form asks for it.
 */
export const STARTER_CAMPAIGN_BODY = [
  "Hi {first_name},",
  "",
  "[One or two sentences on what is new. The subject line got them to open it — this is where you tell them the thing.]",
  "",
  "[If there is one thing you would like them to do, say it here and put the link next to it.]",
].join("\n");

/**
 * The bracketed slots somebody has not filled in yet.
 *
 * Matches a non-greedy run inside square brackets that contains no bracket of
 * its own, so nested or stray brackets cannot make one match swallow the rest
 * of the message. Returns the slots in order, for a warning that can quote
 * them rather than saying "something is unfinished".
 *
 * Deliberately NOT a hard block. "[sic]", a citation, or a band called
 * [redacted] are all legitimate things to send, and refusing to deliver
 * somebody's finished newsletter over a square bracket is worse than the
 * mistake it prevents. The composer shows this; the author decides.
 */
export function unfilledSlots(body: string): string[] {
  return (body.match(/\[[^[\]]+\]/g) ?? []).map((s) => s.trim());
}

export type CampaignDraftInput = {
  name: string;
  subject: string;
  preheader: string | null;
  templateKey: TemplateKey;
  body: string;
  listId: number | null;
  /** Validated https URL, or null. See safeImageUrl. */
  heroImageUrl: string | null;
  heroImageAlt: string | null;
  /** Validated, in order. See parseProducts. */
  products: CampaignProduct[];
};

/**
 * The name a duplicate gets: "Saturday hours" → "Saturday hours (copy)".
 *
 * ── PURE, AND HERE RATHER THAN BESIDE THE COPY ──
 * It is string handling with three rules that are each easy to get wrong and
 * impossible to see afterwards, so it lives in the half of this feature that
 * can be run in a test rather than read as source.
 *
 *  1. An existing "(copy)" is REPLACED, not appended to. Duplicating a
 *     duplicate is the normal way to try a third subject line, and by the
 *     third attempt a naive append produces "Sale (copy) (copy) (copy)" —
 *     which eats the name it exists to identify.
 *  2. The NAME is trimmed to make room, never the suffix. A name already at
 *     CAMPAIGN_NAME_MAX would otherwise produce something the validator that
 *     accepted the original now refuses, i.e. a button that breaks the next
 *     save rather than failing honestly.
 *  3. An empty name still yields something saveable. `name` is notNull, and a
 *     row with a blank one exists (it was typed, then cleared).
 */
export function copyCampaignName(name: string): string {
  const base = name.replace(/\s*\(copy( \d+)?\)$/i, "").trim() || "Untitled";
  const suffix = " (copy)";
  const room = CAMPAIGN_NAME_MAX - suffix.length;
  return `${base.length > room ? base.slice(0, room).trimEnd() : base}${suffix}`;
}

export type CampaignInputResult =
  | { ok: true; value: CampaignDraftInput }
  | { ok: false; error: string };

/** What a request body may carry. Every field optional; all of it unknown. */
export type CampaignInputBody = {
  [K in keyof CampaignDraftInput]?: unknown;
};

/**
 * A PATCH body over the campaign that is already stored.
 *
 * ── WHY THIS IS NOT WRITTEN OUT AT THE ROUTE ──
 * It was, and it cost the same bug three times in one feature. An edit is
 * validated as a WHOLE campaign, so whatever this returns is what gets
 * written — and the route's literal listed six fields while
 * CampaignDraftInput had nine. Saving a draft therefore wiped its hero image
 * and its products every time, including when the composer had sent both:
 * the route never read them, so `parseCampaignInput` saw undefined and
 * "no image, no products" is a perfectly valid campaign.
 *
 * Nothing failed. The save succeeded, the screen redrew from the row the
 * server returned, and the work was gone — found on the live site on
 * 11 Sep 2026 by saving a draft and looking at what came back.
 *
 * `satisfies Record<keyof CampaignDraftInput, unknown>` is the guard: the
 * tenth field will not compile until this function says what happens to it.
 * `undefined` means "not supplied, keep what is stored" for every one of
 * them, which is the only rule a partial edit can safely have.
 */
export function campaignPatchBody(
  body: CampaignInputBody,
  existing: CampaignDraftInput,
): CampaignInputBody {
  const keep = <T,>(supplied: unknown, stored: T): unknown =>
    supplied === undefined ? stored : supplied;

  return {
    name: keep(body.name, existing.name),
    subject: keep(body.subject, existing.subject),
    preheader: keep(body.preheader, existing.preheader),
    templateKey: keep(body.templateKey, existing.templateKey),
    body: keep(body.body, existing.body),
    listId: keep(body.listId, existing.listId),
    heroImageUrl: keep(body.heroImageUrl, existing.heroImageUrl),
    heroImageAlt: keep(body.heroImageAlt, existing.heroImageAlt),
    products: keep(body.products, existing.products),
  } satisfies Record<keyof CampaignDraftInput, unknown>;
}

/**
 * Validate a create-campaign body. Returns a message fit to show a client
 * rather than a field path — this is a small form, not an API for machines.
 */
export function parseCampaignInput(body: {
  name?: unknown;
  subject?: unknown;
  preheader?: unknown;
  templateKey?: unknown;
  heroImageUrl?: unknown;
  heroImageAlt?: unknown;
  products?: unknown;
  body?: unknown;
  listId?: unknown;
}): CampaignInputResult {
  const name = normaliseLine(body.name, CAMPAIGN_NAME_MAX);
  if (!name) return { ok: false, error: "A campaign needs a name." };

  const subject = normaliseLine(body.subject, CAMPAIGN_SUBJECT_MAX);
  if (!subject) return { ok: false, error: "A campaign needs a subject line." };

  const preheader = normaliseLine(body.preheader, CAMPAIGN_PREHEADER_MAX);

  const templateKey =
    body.templateKey === undefined ? DEFAULT_TEMPLATE_KEY : body.templateKey;
  if (!isTemplateKey(templateKey)) {
    return { ok: false, error: "Unknown template." };
  }

  const rawBody = String(body.body ?? "").slice(0, CAMPAIGN_BODY_MAX);
  if (!rawBody.trim()) return { ok: false, error: "A campaign needs a body." };

  let listId: number | null = null;
  if (body.listId !== undefined && body.listId !== null) {
    // parseId, so an id past Postgres's int range is a clean refusal rather
    // than a 500 from the query (21 Nov 2026).
    const n = parseId(body.listId);
    if (n === null) {
      return { ok: false, error: "Invalid audience list." };
    }
    listId = n;
  }

  /*
    The hero image. Refused rather than silently dropped: a client who pastes
    an http URL and sees their photo quietly vanish has no way to learn why,
    and the answer ("it has to be https") is one sentence.

    An image with no alt text is also refused. That is not pedantry about
    accessibility — for most recipients of a first newsletter the image is
    BLOCKED, so the alt is what they actually read. Shipping the field as
    optional would produce a blank gap where the client thought their photo
    was, for the majority of their audience.
  */
  let heroImageUrl: string | null = null;
  let heroImageAlt: string | null = null;
  if (body.heroImageUrl !== undefined && body.heroImageUrl !== null && String(body.heroImageUrl).trim()) {
    heroImageUrl = safeImageUrl(String(body.heroImageUrl));
    if (!heroImageUrl) {
      return {
        ok: false,
        error: "That image link can't be used. It needs to start with https://",
      };
    }
    heroImageAlt = normaliseLine(body.heroImageAlt, 200);
    if (!heroImageAlt) {
      return {
        ok: false,
        error: HERO_ALT_REQUIRED,
      };
    }
  }

  const products = parseProducts(body.products);
  if (!products.ok) return { ok: false, error: products.error };

  return {
    ok: true,
    value: {
      name,
      subject,
      preheader,
      templateKey,
      body: rawBody,
      listId,
      heroImageUrl,
      heroImageAlt,
      products: products.value,
    },
  };
}

/**
 * Which statuses may still be edited.
 *
 * A campaign stops being editable the moment recipients exist, not the moment
 * it finishes: changing the subject of a half-sent campaign means two
 * different emails went out under one name, and the report can no longer say
 * what anybody received.
 */
export function isEditableStatus(status: string): boolean {
  return status === "draft" || status === "scheduled";
}
