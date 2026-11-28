/**
 * Connecting a website builder's contact form, one builder at a time.
 *
 * Pure data, read by the setup page (components/InstallView.tsx) and pinned
 * by tests/form-platforms.test.tsx.
 *
 * ── WHY THESE EXIST ──
 * Until 28 Nov 2026 the setup page offered two ways to connect a form: a
 * prompt to paste into an AI assistant, and editing the form's HTML `action`.
 * Neither works on a Wix or Squarespace form, which the owner cannot edit,
 * and those are exactly the sites a café or a salon is built on.
 *
 * What every builder CAN do is email each submission somewhere, and most can
 * set that email's Reply-To to the visitor. So the route here is: send the
 * builder's notification email to your Postbox address (as its recipient, or
 * by forwarding it), with Reply-To set to the visitor. app/api/inbound then
 * files the conversation under the visitor rather than the builder's no-reply
 * sender — the rule is lib/inbound-sender.ts, and it needs both halves: a
 * notification-shaped From and a single Reply-To.
 *
 * ── WHAT EACH STEP RESTS ON (researched 28 Nov 2026) ──
 *  - Shopify: contact-form mail comes from mailer@shopify.com and replying
 *    reaches the customer (Shopify community staff answer; a June 2025
 *    changelog says so for Shopify Forms). The menu path to the store's
 *    contact email moves between admin versions, so it is not named.
 *  - Wix: notifications come from no-reply@crm.wix.com; "Dynamic reply-to
 *    email" set to the contact's email is in Wix's own help. Whether a Wix
 *    plan can send the notification straight to an outside address varies,
 *    so forwarding is offered beside it.
 *  - Squarespace: notifications come from form-submission@squarespace.info,
 *    and the help centre says replying reaches the person when the form has
 *    an Email field. Storage › Email takes any address (not verified whether
 *    an outside address needs confirming).
 *  - WordPress: Contact Form 7's own docs put "Reply-To: [your-email]" under
 *    Additional headers and send from wordpress@ the site by default. WPForms
 *    sends from the site's admin email by default, which is a person's
 *    address, so the step asks for a noreply@ one. Elementor's defaults are
 *    not verified.
 *  - Webflow: a per-form Reply-to address taking {{Email}} is in Webflow's
 *    help; notifications come from no-reply-forms@webflow.com.
 *
 * Every list ends with how to check it worked, because a form that is not
 * connected looks exactly like a quiet week.
 */

export type FormPlatformId =
  | "shopify"
  | "wix"
  | "squarespace"
  | "wordpress"
  | "webflow"
  | "other";

export type FormPlatform = {
  id: FormPlatformId;
  /** The words on the toggle. */
  label: string;
  /** What to do, in order. Short, one action each. */
  steps: string[];
  /** The last step: how to tell it is connected. */
  check: string;
};

const CHECK =
  "Check it worked: fill in your form yourself. It should arrive in your inbox under your name, and pressing Reply should answer you, not the website.";

export const FORM_PLATFORMS: readonly FormPlatform[] = [
  {
    id: "shopify",
    label: "Shopify",
    steps: [
      "Shopify emails each contact-form message to your store's contact email, from mailer@shopify.com.",
      "In that mailbox, add your Postbox address as a forwarding address. Gmail sends a confirmation email first: it arrives in your Postbox inbox.",
      "Make a filter for mail from mailer@shopify.com that forwards it to your Postbox address.",
    ],
    check:
      "Check it worked: send a message from your shop's contact page. It should arrive in your inbox under the name you typed, and pressing Reply should answer you.",
  },
  {
    id: "wix",
    label: "Wix",
    steps: [
      "In your Wix dashboard, open the automation that emails you each form submission.",
      "Turn on Dynamic reply-to email and choose the contact's email, so a reply goes to the visitor.",
      "Send that email to your Postbox address: add it as the recipient, or forward the emails from no-reply@crm.wix.com to it from your own inbox.",
    ],
    check: CHECK,
  },
  {
    id: "squarespace",
    label: "Squarespace",
    steps: [
      "Check your form has an Email field. Squarespace makes it the reply address.",
      "Edit the form block, open Storage, choose Email and enter your Postbox address.",
    ],
    check: CHECK,
  },
  {
    id: "wordpress",
    label: "WordPress",
    steps: [
      "Open your form's email settings: the Mail tab in Contact Form 7, Settings then Notifications in WPForms, or Actions After Submit then Email in Elementor.",
      "Put your Postbox address in the To box.",
      "Set Reply-To to the visitor's email field. In Contact Form 7, add Reply-To: [your-email] under Additional headers.",
      "Send from an address like noreply@ or wordpress@ your website, not your own email. WPForms uses your own email unless you change it.",
    ],
    check: CHECK,
  },
  {
    id: "webflow",
    label: "Webflow",
    steps: [
      "In your form's settings, set the Reply-to address to {{Email}}, the name of your form's email field.",
      "In Site settings, under Forms, add your Postbox address to the form notification emails.",
    ],
    check: CHECK,
  },
  {
    id: "other",
    label: "Other or not sure",
    steps: [
      "If your website emails you each form message, send those emails to your Postbox address, with the reply-to set to the visitor's email if your builder lets you.",
      "If you or a developer can edit the form itself, use the AI prompt or the no-code option below.",
    ],
    check: CHECK,
  },
];
