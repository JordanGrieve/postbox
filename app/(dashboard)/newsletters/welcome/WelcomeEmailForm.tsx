"use client";

import Link from "next/link";
import { Button, ButtonLink } from "@/components/Button";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { CampaignProduct } from "@/db/schema";
import {
  HERO_ALT_REQUIRED,
  TEMPLATE_KEYS,
  TEMPLATE_LABELS,
  WELCOME_BODY_MAX,
  type TemplateKey,
} from "@/lib/newsletter";
import type { EmailLogos } from "@/lib/brand-logo";
import { unusableLink } from "@/lib/unusable-link";
import { toShownTokens, toStoredTokens, WELCOME_TOKENS } from "@/lib/welcome-tokens";
import ProductsHeroEditor, {
  blankDraftProduct,
  draftProductFrom,
  productFieldId,
  type DraftProduct,
  type HeroAndProducts,
} from "@/components/newsletter/ProductsHeroEditor";
import LinkInput from "@/components/newsletter/LinkInput";
import LiveRegion from "@/components/LiveRegion";
import WelcomePreview from "./WelcomePreview";

/** The subscriber the "With a name" preview is addressed to. */
const SAMPLE_NAME = "Lesley";

/**
 * The welcome email — what a new subscriber gets the moment they sign up.
 *
 * The whole screen, from Jordan's mockup (19 Nov 2026): a header with the
 * on/off switch, the email on the left, what the subscriber gets on the
 * right, and a bar along the bottom that says whether it is saved.
 *
 * ── ON BY DEFAULT, SINCE 14 SEP 2026 ──
 * It was off, with the note that "shipping a default that starts mailing a
 * client's customers is not a feature". That was right when signups were
 * double opt-in: the subscriber had just clicked a link and been told they
 * were on the list. Under single opt-in this email is the only acknowledgement
 * they get, and the only unsubscribe route for somebody a stranger typed into
 * a public form — so off by default meant three real people subscribing to a
 * client's list and hearing nothing at all. See db/schema.ts.
 *
 * ── IT IS A NEWSLETTER, NOT A NOTE ──
 * Layout, a photograph and products, the same pieces a campaign has and
 * validated by the same functions. Jordan, 14 Sep 2026: it should be "one that
 * whoever they sign up to has customised, so it's personal and nothing to do
 * with Postbox".
 *
 * ── THE TOKENS ──
 * The boxes show [First name] and [Business name]; what is saved, rendered
 * and sent is {first_name} and {company}. lib/welcome-tokens.ts translates at
 * load, at save and on the way into the preview, and nowhere else.
 *
 * No lib/config import, direct or transitive — client component. The page
 * reads the from-address and passes it down as a string.
 */
export default function WelcomeEmailForm({
  initial,
  hasPostalAddress,
  workspaceName,
  legalName,
  postalAddress,
  brandAccentHex,
  brandSignOff,
  brandLogo,
  viewerEmail,
  fromAddress,
}: {
  initial: {
    enabled: boolean;
    subject: string;
    body: string;
    templateKey: TemplateKey;
    heroImageUrl: string | null;
    heroImageAlt: string | null;
    products: CampaignProduct[];
  };
  /** Everything below is for the preview, which runs the real renderer. */
  workspaceName: string;
  legalName: string | null;
  postalAddress: string | null;
  brandAccentHex: string | null;
  brandSignOff: string | null;
  brandLogo: EmailLogos | null;
  viewerEmail: string;
  /** The address it goes out from, as lib/welcome-store sends it. */
  fromAddress: string;
  /**
   * Whether Sender identity has an address. Without one the email cannot be
   * rendered at all (it is marketing mail and must carry one), so the screen
   * says that rather than letting somebody turn on a feature that will
   * silently refuse every time.
   */
  hasPostalAddress: boolean;
}) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [subject, setSubject] = useState(() => toShownTokens(initial.subject));
  const [body, setBody] = useState(() => toShownTokens(initial.body));
  const [templateKey, setTemplateKey] = useState<TemplateKey>(initial.templateKey);
  // Held as strings, empty for "none". The server turns empty into null; a
  // null in the input would render the word "null" in the box.
  const [heroUrl, setHeroUrl] = useState(initial.heroImageUrl ?? "");
  const [heroAlt, setHeroAlt] = useState(initial.heroImageAlt ?? "");
  // Row ids are minted here, not from a module counter: the initial rows are
  // server-rendered, and their ids are in the DOM (label `for`), so they must
  // come out the same on the server and in the browser. 1..n does.
  const [products, setProducts] = useState<DraftProduct[]>(() =>
    initial.products.map((p, i) => draftProductFrom(p, i + 1)),
  );
  const nextProductId = useRef(initial.products.length + 1);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [withName, setWithName] = useState(true);

  /**
   * Back to the saved shape, id dropped. An empty field is null, nothing is
   * trimmed, a nameless row is left for parseProducts to skip.
   */
  const productList = useMemo<CampaignProduct[]>(
    () =>
      products.map((p) => ({
        name: p.name,
        price: p.price || null,
        imageUrl: p.imageUrl || null,
        url: p.url || null,
      })),
    [products],
  );

  const storedSubject = toStoredTokens(subject);
  const storedBody = toStoredTokens(body);
  /** Everything Save sends except `enabled`, which the switch saves itself. */
  const content = JSON.stringify({
    subject: storedSubject,
    body: storedBody,
    templateKey,
    heroImageUrl: heroUrl,
    heroImageAlt: heroAlt,
    products: productList,
  });
  // What the server last accepted. "Everything is saved" is a comparison
  // with it, so undoing an edit by hand counts as saved again.
  const [savedContent, setSavedContent] = useState(content);
  const dirty = content !== savedContent;

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  /** What the last test send did. The reason is shown, not swallowed. */
  const [test, setTest] = useState<string | null>(null);
  const errorRef = useRef<HTMLElement>(null);
  /**
   * A save was stopped over an empty subject or message, and they say so
   * until the next edit. Not until they are filled: emptying the box again
   * while typing would bring the alert back over the keystrokes.
   */
  const [tried, setTried] = useState(false);
  /**
   * How many merge fields in a row were refused for want of room, so each
   * refusal is a new message even when it reads the same as the last. 0 for
   * none; the next edit clears it.
   */
  const [noRoom, setNoRoom] = useState(0);

  function touch() {
    setError(null);
    setTest(null);
    setTried(false);
    setNoRoom(0);
  }

  /**
   * A refusal from the server, or no answer at all. The message takes focus
   * (STYLE-GUIDE, "Results and errors"): it is not about a field, since
   * those are caught by fieldProblem before asking, and the button that was
   * pressed may be busy, so focus left there would sit on a control that
   * cannot act.
   */
  function refuse(message: string) {
    setError(message);
    requestAnimationFrame(() => errorRef.current?.focus());
  }

  /*
    ── A REFUSAL ABOUT ONE FIELD GOES TO THAT FIELD (4 Dec 2026) ──
    app/api/welcome/route.ts refuses an empty subject, an empty message, an
    unusable picture link, a picture with no description (28 Dec 2026, as the
    newsletter does) and a named product's unusable link, each in one
    sentence and with no field named. The message used to land in the bar
    at the bottom, and someone using a keyboard then tabbed back up past the
    looks, the picture and the products to find what it meant. Each of these
    is knowable here, so the save stops before asking: the field is marked
    invalid, says why under itself, and takes focus, which reads the reason
    out with it. The server still checks; what reaches the bar is what
    could not be seen from here.
  */
  function fieldProblem(): string | null {
    if (!subject.trim()) return "nw-subject";
    if (!body.trim()) return "nw-body";
    if (unusableLink(heroUrl)) return "nw-hero-url";
    if (heroUrl.trim() && !heroAlt.trim()) return "nw-hero-alt";
    // Only a row with a name is sent; parseProducts skips the rest.
    for (const p of products.filter((q) => q.name.trim())) {
      if (unusableLink(p.imageUrl)) return productFieldId(p.id, "imageUrl");
      if (unusableLink(p.url)) return productFieldId(p.id, "url");
    }
    return null;
  }

  function patchMedia(next: Partial<HeroAndProducts>): boolean {
    if (next.heroImageUrl !== undefined) setHeroUrl(next.heroImageUrl);
    if (next.heroImageAlt !== undefined) setHeroAlt(next.heroImageAlt);
    if (next.products !== undefined) setProducts(next.products);
    touch();
    return true;
  }

  /*
    ── A MERGE FIELD THAT WOULD NOT FIT (5 Dec 2026) ──
    The box's maxLength stops typing and pasting at WELCOME_BODY_MAX, but a
    chip writes the message in code, which maxLength does not see. A message
    near the limit plus a merge field went to the server, and its refusal
    landed in the bar at the bottom, away from the field (review of #77).
    So a chip that would take the message past the limit inserts nothing,
    and the message says why under itself, as an alert tied to it, with the
    focus in it: the same as a save stopped over an empty message. The box
    counts the words shown ([First name]), never shorter than what is saved
    ({first_name}), so a message that fits here fits on the server.
  */
  /** Put a token where the cursor is in the message, and leave it after it. */
  function insertToken(shown: string) {
    const el = bodyRef.current;
    const start = el ? el.selectionStart : body.length;
    const end = el ? el.selectionEnd : body.length;
    const next = body.slice(0, start) + shown + body.slice(end);
    if (next.length > WELCOME_BODY_MAX) {
      setNoRoom((n) => n + 1);
      requestAnimationFrame(() => el?.focus());
      return;
    }
    setBody(next);
    touch();
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start + shown.length, start + shown.length);
    });
  }

  /** True when the server accepted it. */
  async function patch(change: string): Promise<boolean> {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/welcome", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: change,
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        refuse(payload.error ?? "Couldn’t save that.");
        return false;
      }
      return true;
    } catch {
      refuse("Couldn’t reach the server. Check your connection and try again.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  /*
    ── THE SWITCH SAYS ONLY ON OR OFF (28 Dec 2026) ──
    It used to send the whole form with it, so turning the email on also
    published whatever was half written, to real subscribers, and turning it
    off was refused while a field had a problem. Unsaved edits now stay
    unsaved, and the bar keeps saying so.
  */
  async function switchTo(on: boolean) {
    if (saving) return;
    if (await patch(JSON.stringify({ enabled: on }))) setEnabled(on);
  }

  /** Save what is written. True when the server accepted it. */
  async function save(): Promise<boolean> {
    if (saving) return false;
    const field = fieldProblem();
    if (field) {
      setTried(true);
      setError(null);
      requestAnimationFrame(() => document.getElementById(field)?.focus());
      return false;
    }
    setTried(false);
    const sent = content;
    if (!(await patch(sent))) return false;
    setSavedContent(sent);
    return true;
  }

  /**
   * Send it to yourself. The test sends what is SAVED, so unsaved edits are
   * saved first: a test of the previous version would be believed.
   *
   * The response carries the refusal REASON, unlike every other send in the
   * product — safe here because it goes to the caller's own address and the
   * person reading it is the only one who can fix it.
   */
  async function sendTest() {
    if (testing || saving) return;
    if (dirty && !(await save())) return;
    setTesting(true);
    setTest(null);
    setError(null);
    try {
      const res = await fetch("/api/welcome/test", { method: "POST" });
      const p = (await res.json()) as {
        sent?: boolean;
        to?: string;
        message?: string;
        detail?: string;
        error?: string;
      };
      // Only a test that went is a result; every other answer is a refusal,
      // and is said as one.
      if (!res.ok) refuse(p.error ?? "Couldn’t send a test.");
      else if (p.sent) setTest(`Test sent to ${p.to}.`);
      else refuse([p.message, p.detail].filter(Boolean).join(" — ") || "Couldn’t send a test.");
    } catch {
      refuse("Couldn’t reach the server.");
    } finally {
      setTesting(false);
    }
  }

  const status = saving
    ? "Saving…"
    : testing
      ? "Sending a test…"
      : (test ?? (dirty ? "You have changes that aren’t saved." : "Everything is saved."));

  const subjectMissing = tried && !subject.trim();
  const bodyMissing = tried && !body.trim();
  const bodyProblem = bodyMissing || noRoom > 0;
  const heroAltMissing = tried && !!heroUrl.trim() && !heroAlt.trim();
  // aria-disabled rather than disabled on everything that can be busy: a
  // disabled button drops the focus that pressed it to the top of the page,
  // which is where a keyboard user found themselves after every save.
  const switchBlocked = saving || !hasPostalAddress;
  const saveBlocked = saving || !dirty;
  const testBlocked = testing || saving;

  return (
    <div className="nw">
      <header className="nw-head">
        {/* Named "Newsletter", the word on it: a hidden "Back to" in front
            made the spoken name start with words nobody can see, and someone
            using speech input says what they see (2.5.3). The arrow is a
            drawing, not a word, so it is not read. */}
        <ButtonLink variant="secondary" href="/newsletters">
          <span aria-hidden="true">←</span>
          Newsletter
        </ButtonLink>
        <div className="nw-head-row">
          <div className="nw-head-text">
            <h1 className="nw-title">Welcome email</h1>
            <p className="nw-sub">Goes out by itself the moment someone signs up.</p>
          </div>
          {/* The whole pill is the switch, so its words are its name and the
              target is the pill rather than the 48px track. Saves at once:
              on or off is not a draft. Unavailable rather than disabled
              without an address, so it can still be found, and it says why. */}
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            className="nw-onoff"
            data-on={enabled}
            aria-disabled={switchBlocked || undefined}
            aria-describedby={hasPostalAddress ? undefined : "nw-no-address"}
            onClick={() => {
              if (!switchBlocked) void switchTo(!enabled);
            }}
          >
            <span>{enabled ? "On — sending automatically" : "Off — not sending"}</span>
            <span className="st-switch" data-on={enabled} aria-hidden>
              <span className="st-switch-knob" />
            </span>
          </button>
        </div>
        {!hasPostalAddress && (
          <p className="stg-identity-warn nw-warn" id="nw-no-address">
            <b>Postal address missing.</b> It can&rsquo;t send until you add
            one in <Link prefetch={false} href="/settings">Settings</Link>.
          </p>
        )}
      </header>

      <div className="nw-body">
        <div className="nw-form">
          <div className="nw-field">
            <label className="nw-label" htmlFor="nw-subject">
              Subject
            </label>
            <input
              id="nw-subject"
              className="stg-input"
              type="text"
              value={subject}
              maxLength={200}
              disabled={saving}
              aria-invalid={subjectMissing || undefined}
              aria-describedby={subjectMissing ? "nw-subject-error" : undefined}
              onChange={(e) => {
                setSubject(e.target.value);
                touch();
              }}
            />
            <LiveRegion kind="alert" id="nw-subject-error" className="nl-warn">
              {subjectMissing && "Give the email a subject line."}
            </LiveRegion>
          </div>

          <div className="nw-field">
            <label className="nw-label" htmlFor="nw-body">
              Message
            </label>
            <textarea
              id="nw-body"
              ref={bodyRef}
              className="stg-input stg-textarea"
              value={body}
              rows={10}
              maxLength={WELCOME_BODY_MAX}
              disabled={saving}
              aria-invalid={bodyProblem || undefined}
              aria-describedby={bodyProblem ? "nw-body-error" : undefined}
              onChange={(e) => {
                setBody(e.target.value);
                touch();
              }}
            />
            <LiveRegion kind="alert" id="nw-body-error" className="nl-warn">
              {bodyMissing && "Write something to send."}
              {/* Keyed by the count, so a second refusal that reads the
                  same is a new node, and is said again. */}
              {!bodyMissing && noRoom > 0 && (
                <span key={noRoom}>
                  There&rsquo;s no room for that. The message can be{" "}
                  {WELCOME_BODY_MAX.toLocaleString("en-GB")} characters at most.
                </span>
              )}
            </LiveRegion>
            {/* Named as a group, so a screen reader moving into the chips
                hears what they do before it hears "+ Their first name". */}
            <div className="nw-insert" role="group" aria-label="Insert into the message">
              <span className="nw-insert-label" aria-hidden="true">Insert:</span>
              {WELCOME_TOKENS.map((t) => (
                <button
                  key={t.stored}
                  type="button"
                  className="nw-chip"
                  disabled={saving}
                  onClick={() => insertToken(t.shown)}
                >
                  + {t.insertLabel}
                </button>
              ))}
            </div>
          </div>

          {/*
            One choice of five, so a radio group, as the theme picker is: one
            tab stop into the group, arrow keys between the looks, and "2 of
            5, checked" read out instead of five unrelated toggle buttons.
            The radio's name is the look's name alone; its line of
            description is read after it, not run into it.
          */}
          <fieldset className="nw-field nw-fieldset" disabled={saving}>
            <legend className="nw-label">Look</legend>
            <div className="nw-looks">
              {TEMPLATE_KEYS.map((key) => (
                <label key={key} className="nw-look" data-look={key}>
                  <input
                    className="nw-look-input"
                    type="radio"
                    name="nw-look"
                    value={key}
                    checked={templateKey === key}
                    aria-labelledby={`nw-look-name-${key}`}
                    aria-describedby={`nw-look-desc-${key}`}
                    onChange={() => {
                      setTemplateKey(key);
                      touch();
                    }}
                  />
                  <LookPicture look={key} />
                  <span className="nw-look-name" id={`nw-look-name-${key}`}>
                    {TEMPLATE_LABELS[key].name}
                  </span>
                  <span className="nw-look-desc" id={`nw-look-desc-${key}`}>
                    {TEMPLATE_LABELS[key].description}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* A link, not an upload: newsletter pictures are not hosted yet (Jordan,
              19 Nov 2026: "paste a link for now"). The box is drawn as the
              mockup's drop area so an upload can replace the input inside it
              without moving anything. */}
          <div className="nw-field">
            <label className="nw-label" htmlFor="nw-hero-url">
              Picture <span className="nw-optional">· optional</span>
            </label>
            <div className="nw-photo">
              <span className="nw-photo-icon" aria-hidden>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                  <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" strokeWidth="1.8" />
                  <circle cx="9" cy="10" r="1.8" fill="currentColor" />
                  <path d="M4 17l5-5 4 4 3-3 4 4" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
                </svg>
              </span>
              <div className="nw-photo-text">
                <p className="nw-photo-title">Add a photo</p>
                <p className="nw-photo-help" id="nw-hero-help">
                  Paste a link to one on your website. Your shop front or a
                  fresh bake works well.
                </p>
                {/* Polite while typed, an alert once a save is stopped over
                    it: LinkInput says why. */}
                <LinkInput
                  id="nw-hero-url"
                  className="stg-input"
                  placeholder="https://yourshop.com/photo.jpg"
                  value={heroUrl}
                  disabled={saving}
                  describedBy="nw-hero-help"
                  refused={tried}
                  onChange={(value) => patchMedia({ heroImageUrl: value })}
                />
                {heroUrl.trim() && (
                  <>
                    <label className="nw-sublabel" htmlFor="nw-hero-alt">
                      Describe the photo
                    </label>
                    <input
                      id="nw-hero-alt"
                      className="stg-input"
                      type="text"
                      placeholder="A tray of sourdough, just out of the oven"
                      value={heroAlt}
                      maxLength={200}
                      disabled={saving}
                      aria-required="true"
                      aria-invalid={heroAltMissing || undefined}
                      aria-describedby={heroAltMissing ? "nw-hero-alt-error" : undefined}
                      onChange={(e) => patchMedia({ heroImageAlt: e.target.value })}
                    />
                  </>
                )}
                <LiveRegion kind="alert" id="nw-hero-alt-error" className="nl-warn">
                  {heroAltMissing && HERO_ALT_REQUIRED}
                </LiveRegion>
              </div>
            </div>
          </div>

          {/* The composer's product editor, so the two cannot drift. Its own
              image field is off: the picture box above is this screen's. */}
          <div className="nw-products">
            <ProductsHeroEditor
              heroImageUrl={heroUrl}
              heroImageAlt={heroAlt}
              products={products}
              disabled={saving}
              onChange={patchMedia}
              newProduct={() => blankDraftProduct(nextProductId.current++)}
              showHero={false}
              refused={tried}
            />
          </div>
        </div>

        <aside className="nw-preview" aria-label="What they’ll get">
          <div className="nw-preview-head">
            <h2 className="nw-preview-title">What they&rsquo;ll get</h2>
            {/* A choice of two, so radios too, for the same reason as Look,
                and in a fieldset with a legend like Look (ENGINEERING §5;
                it was a div with role="radiogroup" until 5 Dec 2026). The
                legend is hidden: the two segments sit under the heading
                "What they'll get", and a visible "Preview the subscriber"
                beside it would say the same twice. The segments are drawn
                by the div inside, because a fieldset as a grid container
                is not laid out alike in every browser. */}
            <fieldset className="nw-fieldset">
              <legend className="stg-sr-only">Preview the subscriber</legend>
              <div className="nw-seg">
                <label className="nw-seg-btn">
                  <input
                    className="nw-seg-input"
                    type="radio"
                    name="nw-preview-name"
                    checked={withName}
                    onChange={() => setWithName(true)}
                  />
                  With a name
                </label>
                <label className="nw-seg-btn">
                  <input
                    className="nw-seg-input"
                    type="radio"
                    name="nw-preview-name"
                    checked={!withName}
                    onChange={() => setWithName(false)}
                  />
                  Without
                </label>
              </div>
            </fieldset>
          </div>
          <WelcomePreview
            subject={storedSubject}
            body={storedBody}
            templateKey={templateKey}
            heroImageUrl={heroUrl}
            heroImageAlt={heroAlt}
            products={productList}
            workspaceName={workspaceName}
            legalName={legalName}
            postalAddress={postalAddress}
            brandAccentHex={brandAccentHex}
            brandSignOff={brandSignOff}
            brandLogo={brandLogo}
            viewerEmail={viewerEmail}
            recipientName={withName ? SAMPLE_NAME : null}
            fromAddress={fromAddress}
          />
        </aside>
      </div>

      <footer className="nw-bar">
        {/* Both regions are always in the page (components/LiveRegion.tsx):
            the error used to replace the status with a new element that
            arrived already holding its text, which screen readers often do
            not read. Only one shows at a time. */}
        <LiveRegion kind="alert" className="nw-bar-status nw-bar-status--bad" ref={errorRef} focusable>
          {error}
        </LiveRegion>
        <LiveRegion className="nw-bar-status">{error ? null : status}</LiveRegion>
        <div className="nw-bar-actions">
          <Button
            variant="secondary"
            aria-disabled={testBlocked || undefined}
            onClick={() => {
              if (!testBlocked) void sendTest();
            }}
          >
            Send me a test
          </Button>
          <Button
            aria-disabled={saveBlocked || undefined}
            onClick={() => {
              if (!saveBlocked) void save();
            }}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </footer>
    </div>
  );
}

/**
 * A small drawing of what each look actually sends, so the cards differ the
 * way the emails do (Jordan, 19 Nov 2026: "make them look more like it"), with
 * a real photograph where the client's will go (2 Dec 2026: "placeholder
 * images so they get a better understanding of what it looks like"):
 *
 *   Feature   — dark: the photo edge to edge, a centred headline, the text.
 *   Journal   — cream paper: the name, the photo across, a headline ranged
 *               left with a short bar of colour, the text.
 *   Spotlight — a white card: the photo on the left, the headline on the
 *               right, the rest underneath.
 *   Poster    — a block of colour with the headline in it, the photo, then
 *               the text.
 *   Postcard  — a white card on sand: the photo in a frame, a note under it.
 *
 * The photograph is the same one the preview shows until the client adds
 * theirs (PREVIEW_SAMPLE_HERO), drawn by the stylesheet. Decorative: the
 * card's name and description are what a screen reader hears.
 *
 * Every look also ends in a pair of products (Jordan, 3 Dec 2026: "add fake
 * products to them as well to show the variety of what they can do"), because
 * every look can carry them: the products grid follows the message in all
 * five, two across, a photo over a name and a price. Same two in every card,
 * for the same reason as the one photograph: what changes between cards is
 * the shape, not the pictures.
 */
function LookPicture({ look }: { look: TemplateKey }) {
  const photo = <span className="nw-look-photo" />;
  const text = (
    <span className="nw-look-text">
      <span className="nw-look-line" />
      <span className="nw-look-line nw-look-line--short" />
    </span>
  );
  const product = (n: 1 | 2) => (
    <span className="nw-look-product">
      <span className={`nw-look-product-photo nw-look-product-photo--${n}`} />
      <span className="nw-look-product-name" />
      <span className="nw-look-product-price" />
    </span>
  );
  const products = (
    <span className="nw-look-products">
      {product(1)}
      {product(2)}
    </span>
  );
  const picture = (children: ReactNode) => (
    <span className="nw-look-pic" data-look={look} aria-hidden>
      {children}
    </span>
  );
  switch (look) {
    case "editorial":
      return picture(
        <>
          {photo}
          <span className="nw-look-text">
            <span className="nw-look-headline" />
            <span className="nw-look-line" />
            <span className="nw-look-line nw-look-line--short" />
          </span>
          {products}
        </>,
      );
    case "journal":
      return picture(
        <>
          <span className="nw-look-masthead" />
          {photo}
          <span className="nw-look-text">
            <span className="nw-look-headline" />
            <span className="nw-look-bar" />
            <span className="nw-look-line" />
          </span>
          {products}
        </>,
      );
    case "spotlight":
      return picture(
        <span className="nw-look-card">
          <span className="nw-look-row">
            {photo}
            <span className="nw-look-text">
              <span className="nw-look-masthead" />
              <span className="nw-look-headline" />
              <span className="nw-look-line" />
              <span className="nw-look-line nw-look-line--short" />
            </span>
          </span>
          {text}
          {products}
        </span>,
      );
    case "poster":
      return picture(
        <>
          <span className="nw-look-band">
            <span className="nw-look-masthead" />
            <span className="nw-look-headline" />
          </span>
          {photo}
          {text}
          {products}
        </>,
      );
    case "postcard":
      return picture(
        <span className="nw-look-card">
          {photo}
          {text}
          {products}
        </span>,
      );
  }
}
