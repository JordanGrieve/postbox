"use client";

import { useMemo } from "react";
import type { CampaignProduct } from "@/db/schema";
import type { EmailLogos } from "@/lib/brand-logo";
import { PREVIEW_SAMPLE_HERO, PREVIEW_SAMPLE_PRODUCTS } from "@/lib/campaign-templates";
import {
  renderCampaign,
  safeImageUrl,
  sanitiseStoredProducts,
  type TemplateKey,
} from "@/lib/newsletter";

/**
 * What the welcome email will actually look like.
 *
 * ── WHY IT RUNS THE REAL RENDERER ──
 * Exactly the reasoning in the campaign composer's header, and it applies
 * harder here: a welcome sends UNATTENDED. Nobody proof-reads it before it
 * reaches the first subscriber, so this preview is the only chance anyone has
 * to see it. A preview that approximated the send would be worse than none,
 * because it would be believed.
 *
 * So `renderCampaign` is imported and its bytes go straight into `srcDoc` —
 * the same function, with the same inputs, that lib/welcome.ts calls. Nothing
 * here re-implements a shell, a paragraph splitter or a merge substitution.
 *
 * ── THE ADDRESS PLACEHOLDER ──
 * renderCampaign THROWS without a postal address, by design. A preview must
 * not be the thing that makes that legal requirement look optional, so the
 * placeholder is visibly a placeholder — the client reads it as the gap it is,
 * and the screen says so in words beside this.
 *
 * ── THE SAMPLE PHOTOGRAPH AND PRODUCTS ──
 * The two places this preview shows something the email will not carry, and
 * on the same terms as the address: said in words, right above it. Every look
 * is built around a picture (Jordan, 2 Dec 2026: placeholder images "so they
 * get a better understanding of what it looks like"), and a look previewed
 * without its picture is a different look. So until the client adds a photo
 * the preview borrows PREVIEW_SAMPLE_HERO, and the line above the email says
 * it is a sample and that the email goes without a picture until they add
 * one. The renderer is still the real one; only its `hero` input is borrowed.
 *
 * Products the same way, from 3 Dec 2026 (Jordan: "add sample products to the
 * preview too"): until the client has a product the email would carry, the
 * preview borrows PREVIEW_SAMPLE_PRODUCTS, and the same line says so. A row
 * with no name is not one: parseProducts skips it on save, exactly as an
 * unusable photo link counts as no photo below.
 */

const PREVIEW_ADDRESS_PLACEHOLDER =
  "[your postal address — add one under Sender identity]";

export default function WelcomePreview({
  subject,
  body,
  templateKey,
  heroImageUrl,
  heroImageAlt,
  products,
  workspaceName,
  legalName,
  postalAddress,
  brandAccentHex,
  brandSignOff,
  brandLogo,
  viewerEmail,
  recipientName,
  fromAddress,
}: {
  subject: string;
  body: string;
  templateKey: TemplateKey;
  heroImageUrl: string;
  heroImageAlt: string;
  products: CampaignProduct[];
  workspaceName: string;
  legalName: string | null;
  postalAddress: string | null;
  brandAccentHex: string | null;
  brandSignOff: string | null;
  brandLogo: EmailLogos | null;
  /** Shown as the recipient, so the merge tags resolve to somebody real. */
  viewerEmail: string;
  /**
   * The name the preview's subscriber gave, or null for one who gave none.
   * The "With a name / Without" switch above the preview sets it: both are
   * real subscribers, and {first_name} reads differently for each.
   */
  recipientName: string | null;
  /** The address it is sent from, for the line a mail client shows. */
  fromAddress: string;
}) {
  /*
    The whole rendered email, not just its HTML.

    The header below showed the subject straight from the textarea, which meant
    it read "Thanks for subscribing to {company}" while the email itself said
    "Thanks for subscribing to Open Door Bakery". A preview that shows a merge
    tag the recipient never sees is a small lie in the one place whose entire
    job is to show what will be sent.
  */
  // A link that cannot be used counts as none: the form already says why
  // under the box, and the email would go without it.
  const ownHero = safeImageUrl(heroImageUrl);
  // The same for products, through the send path's own re-check
  // (sanitiseStoredProducts): a row with no name is skipped, so it is not
  // drawn, and until one has a name the email goes without products; an
  // unusable photo or buy link is drawn as none, and names and prices are
  // trimmed and capped as they are sent. It handed the renderer the rows as
  // typed until 5 Dec 2026, so a javascript: buy link or an http photo that
  // no send could carry was drawn here (review of #77).
  const named = useMemo(() => sanitiseStoredProducts(products), [products]);
  const sampleProducts = named.length === 0;
  const rendered = useMemo(() => {
    try {
      return renderCampaign({
        campaign: { subject, body, preheader: null, templateKey },
        // The person looking at it, with the sample name or none. With none,
        // {first_name} has nothing to resolve from an address alone, which is
        // itself worth seeing: it is what a subscriber who gave no name gets.
        recipient: { email: viewerEmail, name: recipientName },
        workspaceName,
        // Inert. A live token here would be a working unsubscribe link sitting
        // in a preview, one stray click from removing the client from their
        // own list.
        unsubscribeUrl: "#preview",
        sender: {
          workspaceName,
          legalName,
          postalAddress: postalAddress ?? PREVIEW_ADDRESS_PLACEHOLDER,
        },
        brand: { accentHex: brandAccentHex, signOff: brandSignOff, logo: brandLogo },
        hero: ownHero ? { url: ownHero, alt: heroImageAlt } : PREVIEW_SAMPLE_HERO,
        // Written long-hand rather than as shorthand, and deliberately:
        // tests/render-campaign-callers.test.ts requires every call site to
        // NAME what it carries, spelled `products:`. Two call sites have
        // already shipped having quietly dropped a client's image and
        // products, so the guard is strict and this bends to it rather than
        // the other way round.
        products: sampleProducts ? PREVIEW_SAMPLE_PRODUCTS : named,
      });
    } catch (err) {
      // Never a blank panel. The renderer refuses for stateable reasons and the
      // client is the only person who can act on them. The subject falls back
      // to what they typed, unrendered, because there is nothing better.
      return {
        subject,
        html: `<p style="font:14px system-ui;padding:16px;color:#611">This can't be previewed yet: ${
          err instanceof Error ? err.message : "unknown error"
        }</p>`,
        text: "",
      };
    }
  }, [
    subject,
    body,
    templateKey,
    ownHero,
    heroImageAlt,
    named,
    sampleProducts,
    workspaceName,
    legalName,
    postalAddress,
    brandAccentHex,
    brandSignOff,
    brandLogo,
    viewerEmail,
    recipientName,
  ]);

  return (
    <div className="nw-mail">
      {/* What a mail client shows above the message: who it is from, and the
          RENDERED subject with its merge tags filled in, not the text in the
          box beside it. */}
      <div className="nw-mail-head">
        <p className="nw-mail-from">
          <b>{workspaceName}</b> · {fromAddress}
        </p>
        <p className="nw-mail-subject" title={rendered.subject}>
          {rendered.subject || "No subject yet"}
        </p>
      </div>
      {!ownHero && sampleProducts ? (
        <p className="nw-mail-sample">
          <b>Sample photo and products.</b> They show where yours go. Until
          you add your own under Picture and Products, the email goes without
          a picture or products.
        </p>
      ) : !ownHero ? (
        <p className="nw-mail-sample">
          <b>Sample photo.</b> It shows where yours goes. Until you add one
          under Picture, the email goes without a picture.
        </p>
      ) : sampleProducts ? (
        <p className="nw-mail-sample">
          <b>Sample products.</b> They show where yours go. Until you add
          some under Products, the email goes without products.
        </p>
      ) : null}
      {/*
        Sandboxed with no allow-* flags, so the email's own HTML cannot run a
        script, navigate the page or reach the app's storage. The bytes are the
        product and they are quarantined; see the composer's note on why email
        HTML is allowed to carry its own colours at all.
      */}
      <iframe
        className="nw-mail-frame"
        title="Welcome email preview"
        sandbox=""
        srcDoc={rendered.html}
      />
    </div>
  );
}
