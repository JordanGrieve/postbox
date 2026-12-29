import { FORM_PLATFORMS } from "@/lib/form-platforms";
import "../../../skeleton.css";

/**
 * /settings/install.
 *
 * ── WHY THIS WAS REWRITTEN ──
 * It restated the page's frame inline — `maxWidth: 760, margin: "0 auto",
 * padding: "34px 32px 64px"` — with a comment listing the geometry it was
 * copying. Every one of those numbers was a copy of a stylesheet rule, so the
 * skeleton could only stay right for as long as nobody changed the page. The
 * column cap came off on 13 Sep 2026 and Install went full width like every
 * other settings tab; the skeleton stayed 760px and centred, so the placeholder
 * was visibly a different shape from the thing it stood for, and it flicked to
 * full width the moment the real page arrived. A section was deleted the next
 * day and it still drew five.
 *
 * So it reuses the real .sti-* classes now, the way the team skeleton reuses
 * .stc-*. settings.css is imported by the settings layout, which this
 * renders inside, so the classes are already there.
 *
 * ── AND ITS WORDS (10 Dec 2026) ──
 * The paragraphs were a count of lines measured at 1180px, which is a
 * different count on a phone, and the count had gone stale at 1180 too: the
 * bottom of the page was 370px out. They are the page's own words now,
 * painted over, so they wrap where it does. A section added to InstallView.tsx
 * still has to be added here.
 *
 * `.pbm-page > *` (mail.css) forces `height: auto !important` on this root, so
 * the skeleton must not set a height of its own.
 */

function Words({ className, children }: { className: string; children: React.ReactNode }) {
  return <div className={`${className} pbk-text pbk-words`}>{children}</div>;
}

/** The toggle row: one 44px pill per choice. */
function Modes({ names }: { names: readonly string[] }) {
  return (
    <div className="sti-modes">
      {names.map((name) => (
        <span key={name} className="sti-mode pbk-fill">
          {name}
        </span>
      ))}
    </div>
  );
}

/** A copyable value and its button. */
function FieldRow() {
  return (
    <div className="sti-field">
      {/* The real box, with the bar inside it: .pbk-fill on the box would stop
          it taking a line of its own on a phone. */}
      <div className="sti-field-value sti-field-value--mono">
        <span className="pbk-text pbk-words">your-business-k3f9@inbound.postbox.help</span>
      </div>
      <span className="stg-button stg-button--secondary pbk-fill">Copy address</span>
    </div>
  );
}

/** A collapsed code block. 300px is the cap in settings.css. */
function CodeBlock() {
  return <div className="pbk-fill" style={{ height: 302, borderRadius: 12 }} />;
}

/** The panel section 2 opens on. */
const OTHER = FORM_PLATFORMS.find((p) => p.id === "other");

export default function InstallLoading() {
  return (
    <div className="sti-wrap pbk" role="status" aria-busy="true" aria-label="Loading install settings">
      <div className="sti-col" aria-hidden>
        <Words className="sti-title">Setup steps</Words>
        <Words className="sti-sub">
          Connect Your business to your website. Form submissions and forwarded email flow straight into this inbox.
        </Words>

        {/* 1 · Your Postbox address (28 Nov 2026) */}
        <section className="sti-section">
          <Words className="sti-section-title">1 · Your Postbox address</Words>
          <Words className="sti-help">
            Anything sent to this address arrives in your inbox as a conversation. Send it a test email from your phone
            to see it work.
          </Words>
          <FieldRow />
        </section>

        {/* 2 · Connect your contact form: the builder picker, then the
            "Other or not sure" panel it opens on — its steps, then the two
            modes that were this whole section before. */}
        <section className="sti-section">
          <Words className="sti-section-title">2 · Connect your contact form</Words>
          <Words className="sti-sub-title">What is your website built with?</Words>
          <Modes names={FORM_PLATFORMS.map((p) => p.label)} />
          <div className="sti-platform">
            <ol className="sti-steps" style={{ listStyle: "none" }}>
              {OTHER &&
                [...OTHER.steps, OTHER.check].map((step) => (
                  <li key={step}>
                    <span className="pbk-text pbk-words">{step}</span>
                  </li>
                ))}
            </ol>
            <Modes names={["✨ AI prompt (recommended)", "No code"]} />
            <Words className="sti-help">
              Paste this into Claude, ChatGPT, Cursor or whatever built your site. It carries your endpoint and tells
              the assistant to wire up the form you already have — keeping your own markup, classes and styling exactly
              as they are.
            </Words>
            <CodeBlock />
          </div>
        </section>

        {/* 3 · Forward your email here (optional) */}
        <section className="sti-section">
          <Words className="sti-section-title">3 · Forward your email here (optional)</Words>
          <Words className="sti-help">
            Only if you want email sent to your support address to become conversations too — your contact form works
            without this. Set up forwarding from your support inbox to your Postbox address, in whoever runs your email
            (Google Workspace, Outlook, your host). Anything mentioning an order number (like ORD-1234 or #4821) is
            marked as an order. Microsoft 365 blocks automatic forwarding to outside addresses until your administrator
            allows it for that mailbox.
          </Words>
          <Words className="sti-help">
            If your email provider sends a confirmation code first (Gmail does), it arrives in your Postbox inbox as a
            conversation. Open it there to finish.
          </Words>
          <FieldRow />
        </section>

        {/* 4 · Add a newsletter signup — the long one: two paragraphs. */}
        <section className="sti-section">
          <Words className="sti-section-title">4 · Add a newsletter signup</Words>
          <Modes names={["✨ AI prompt (recommended)", "Just a link"]} />
          <Words className="sti-help">
            Collect subscribers for your newsletter. Signing up adds them straight away and sends a welcome email, and
            every signup is recorded with its time, the page it came from and the submitter’s IP address as evidence of
            consent.
          </Words>
          <Words className="sti-sub-title">Already have a signup box? Point your AI at it</Words>
          <Words className="sti-help sti-help--tight">
            If your site already has a “subscribe to our newsletter” section, this is the one to use. Paste it into
            Claude, ChatGPT, Cursor or whatever you build with. It finds the form you already have and connects it,
            keeping your design exactly as it is — rather than dropping a plain grey form into the middle of your page.
            It also tells the assistant the one thing it would otherwise get wrong — what your form should say after
            somebody signs up, which depends on how your signups are set up.
          </Words>
          <CodeBlock />
        </section>

        {/* Settings — two labelled values and the download button. */}
        <section className="sti-section">
          <Words className="sti-section-title">Settings</Words>
          <Words className="sti-label">Replies send from</Words>
          <Words className="sti-help sti-help--tight">
            Your replies are delivered from this address, with your business name shown as the sender, and a customer’s
            response threads straight back into the conversation.
          </Words>
          <FieldRow />

          <div className="sti-gap--lg" />
          <Words className="sti-label">Your data</Words>
          <Words className="sti-help sti-help--tight">
            Download every message, contact, note, subscriber and newsletter in this workspace as one file. It contains
            your customers’ personal data, so keep it somewhere safe.
          </Words>
          <span className="stg-button stg-button--secondary pbk-fill">Download my data</span>
        </section>
      </div>
    </div>
  );
}
