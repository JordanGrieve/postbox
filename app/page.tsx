import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import MarketingNav from "@/components/marketing/MarketingNav";
import ScrollReveal from "@/components/marketing/ScrollReveal";
import MarketingFooter from "@/components/marketing/MarketingFooter";
import JsonLd from "@/components/marketing/JsonLd";
import ProductShot from "@/components/marketing/ProductShot";
import FeatureBento from "@/components/marketing/FeatureBento";
import { OPERATOR_LOCATION, OPERATOR_NAME } from "@/lib/config";
import { PLANS, TRIAL_DAYS, formatPrice } from "@/lib/pricing";
import { pageMetadata } from "@/lib/page-metadata";
import { TRIAL_CTA, TRIAL_HREF, TRIAL_NOTE } from "@/lib/marketing-copy";
import {
  organizationJsonLd,
  softwareJsonLd,
  websiteJsonLd,
} from "@/lib/structured-data";
import "./home.css";

const FROM_PRICE = formatPrice(Math.min(...PLANS.map((p) => p.price)));
const TEAM_PLAN = PLANS.find((p) => p.limits.subscribers > 0 && p.limits.seats >= 3);

/*
  Written for the searches a small business actually makes, 21 Nov 2026. The
  old title, "support tickets that feel like an inbox", contained none of
  them, and "Postbox" alone is owned in search by a desktop email client and
  a mail-forwarding service.
*/
export const metadata: Metadata = pageMetadata({
  path: "/",
  title: "Postbox | Shared inbox and newsletters for UK small businesses",
  absolute: true,
  description: `A shared team inbox for your website's contact form and support email, with email newsletters built in. No DNS changes. From ${FROM_PRICE} a month.`,
});

/**
 * The public marketing page.
 *
 * ── STATIC, FROM 21 NOV 2026 ──
 * It used to call Clerk's auth() to send signed-in visitors to their inbox,
 * which made the busiest page on the site render on every request with
 * `no-store` — never cached, slower first byte, and no back/forward cache.
 * That redirect now happens in proxy.ts, before the page is reached, so this
 * page is prerendered once and served from the CDN.
 *
 * ── ONE WAY IN ──
 * Every call to action is "Start free trial" to /sign-up, with a note saying
 * what happens next (lib/marketing-copy.ts). Until 21 Nov 2026, with sign-up
 * closed, the page offered only "See pricing" and "ask your provider for
 * access" — no way for a business to start at all.
 *
 * ── EVERY CLAIM HERE MUST BE TRUE ──
 * No invented testimonials, no customer logos, no "trusted by hundreds of
 * businesses". A marketing page for a product whose pitch is trustworthy
 * email cannot itself be the least trustworthy page we ship. What it CAN say
 * truthfully, and now does: who runs it, where the data lives, and what it
 * costs against the two tools it replaces.
 */
export default function LandingPage() {
  return (
    <div className="home">
      <MarketingNav current="home" />

      <main id="main" style={{ flex: 1 }}>
        <section className="home-hero">
          <div className="home-hero-inner">
            <h1 className="home-h1">
              Every customer email in <em>one shared inbox</em>
            </h1>

            <p className="home-lede">
              Postbox puts your website&rsquo;s contact form and your support
              email into one inbox your whole team can answer from &mdash; and
              sends your newsletter from the same place, to people who asked
              for it. From {FROM_PRICE} a month.
            </p>

            <div className="home-cta-row">
              <ButtonLink href={TRIAL_HREF}>{TRIAL_CTA}</ButtonLink>
              <ButtonLink variant="secondary" href="/pricing">
                See pricing
              </ButtonLink>
            </div>

            <p className="home-cta-note">{TRIAL_NOTE}</p>
          </div>

          {/*
            The product, shown. NO ANNOTATIONS HERE: the hero's job is
            recognition — "oh, it's like an email client" in half a second.
            The feature sections below carry the labelled crops.
          */}
          <div className="home-shot">
            <ProductShot />
          </div>
        </section>

        {/*
          THE THREE LOAD-BEARING FEATURES, SHOWN. Alternating sides, one idea
          per image, at most two callouts each.
        */}
        <section
          className="home-showcase home-section--after-shot home-wrap"
          id="features"
        >
          <div className="home-show">
            <div className="home-show-copy">
              <p className="home-kicker">The inbox</p>
              <h2 className="home-show-title">
                Your contact form and your email, in one list
              </h2>
              <p className="home-show-body">
                Everything a customer sends arrives in the same place, labelled
                with where it came from. No forwarding rules, and nothing
                sitting unread in a mailbox only one person can open.
              </p>
              <p className="home-show-body">
                Whoever is free answers. The whole team sees the same threads,
                so no customer gets two replies &mdash; or none.
              </p>
            </div>
            <div className="home-show-shot">
              <ProductShot
                focus="inbox"
                annotations={[
                  /*
                    Each callout is drawn inside the thing it names, so it
                    follows it at every width (ProductShot, AnnotationAnchor).
                  */
                  {
                    text: "Where it came from",
                    at: "contact-form-source",
                    from: "right",
                  },
                  {
                    text: "One list, every channel",
                    at: "list-title",
                    from: "right",
                  },
                ]}
              />
            </div>
          </div>

          <div className="home-show home-show--flip">
            <div className="home-show-copy">
              <p className="home-kicker">Replies</p>
              <h2 className="home-show-title">
                Replies that arrive, and you can see they did
              </h2>
              <p className="home-show-body">
                Your answer reaches the customer as an ordinary email from your
                business, and their reply comes back to the same thread.
              </p>
              <p className="home-show-body">
                If a message bounces, the thread tells you &mdash; instead of
                you finding out when the customer chases you.
              </p>
            </div>
            <div className="home-show-shot">
              <ProductShot
                focus="thread"
                annotations={[
                  {
                    // Above "Delivered", in the gap between the messages.
                    text: "Confirmed by the mail provider",
                    at: "delivered",
                    from: "above",
                  },
                ]}
              />
            </div>
          </div>

          <div className="home-show">
            <div className="home-show-copy">
              <p className="home-kicker">Newsletters</p>
              <h2 className="home-show-title">
                A newsletter, without another tool to pay for
              </h2>
              <p className="home-show-body">
                Customers sign up from a form on your own website and get a
                welcome email straight away. You write the newsletter in
                Postbox and send it to everyone who said yes.
              </p>
              <p className="home-show-body">
                Already have a list somewhere else? Upload the file from your
                old tool, and everyone who agreed to hear from you comes with
                you.
              </p>
            </div>
            <div className="home-show-shot">
              <ProductShot
                focus="newsletter"
                annotations={[
                  {
                    // Just before "Unsubscribe", hanging left into the empty
                    // space under the composer's fields.
                    text: "One-click unsubscribe, always",
                    at: "unsubscribe",
                    from: "left",
                  },
                ]}
              />
            </div>
          </div>
        </section>

        {/*
          Setup with nothing in the domain settings (Jordan, 25 Nov 2026:
          "this is a sell"). True because replies and newsletters send from
          Postbox's own verified address under the business's name until a
          business asks for its own (1 Jan 2027);
          tests/marketing-site.test.ts fails if the send path stops doing that.
        */}
        <section className="home-section home-wrap" id="setup">
          <p className="home-kicker">Setup</p>
          <h2 className="home-h2">Up and running in minutes, with no DNS records to add</h2>
          <p className="home-sub">
            Most email tools want records added to your domain before they will
            send anything, which usually means finding whoever set up your
            website. Postbox doesn&rsquo;t. Sending from your own address is
            there later, if you want it.
          </p>

          <div className="home-grid">
            {SETUP_POINTS.map((f) => (
              <div className="home-card" key={f.title}>
                <h3 className="home-card-title">{f.title}</h3>
                <p className="home-card-body">{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        {/*
          The price argument, which the page never made. Postbox replaces two
          tools that are each usually priced per person. Stated without
          naming anybody else's prices, which change; the claim that holds is
          ours: one flat price for the team, both halves included.
        */}
        {TEAM_PLAN && (
          <section className="home-section home-wrap">
            <p className="home-kicker">One tool instead of two</p>
            <h2 className="home-h2">
              Your inbox and your newsletter, one price for the team
            </h2>
            <p className="home-sub">
              Most small businesses answer email in one tool and send
              newsletters from another, and pay for each person on each. Postbox
              does both. {TEAM_PLAN.name} is {formatPrice(TEAM_PLAN.price)} a
              month for up to {TEAM_PLAN.limits.seats} people and{" "}
              {TEAM_PLAN.limits.subscribers.toLocaleString("en-GB")}{" "}
              subscribers, and every plan starts with a {TRIAL_DAYS}-day free
              trial. <Link prefetch={false} href="/pricing">Compare the plans</Link>.
            </p>
          </section>
        )}

        <section className="home-section home-wrap">
          <p className="home-kicker">What else it does</p>
          <h2 className="home-h2">The everyday things a shared Gmail can&rsquo;t do</h2>
          <p className="home-sub">
            Small things, and the reason a team keeps using it after the first
            week.
          </p>
          <FeatureBento />
        </section>

        <section className="home-section home-wrap" id="newsletters">
          <p className="home-kicker">Deliverability</p>
          <h2 className="home-h2">Newsletters that land in the inbox</h2>
          <p className="home-sub">
            Mail providers decide whether your newsletter reaches anyone. These
            are the things they check, and Postbox does them for you.
          </p>

          <div className="home-grid">
            {NEWSLETTER_POINTS.map((f) => (
              <div className="home-card" key={f.title}>
                <h3 className="home-card-title">{f.title}</h3>
                <p className="home-card-body">{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        {/*
          Who is behind it. A bakery deciding whether to move its customer
          email into an unfamiliar tool wants to know there is a person
          answerable for it. There are no customer quotes to show yet, and
          none are invented; this is what is true instead.
        */}
        <section className="home-section home-wrap">
          <p className="home-kicker">Who&rsquo;s behind it</p>
          <h2 className="home-h2">Built and run by one person, in Scotland</h2>
          <p className="home-sub">
            Postbox is made by {OPERATOR_NAME} in {OPERATOR_LOCATION}. Every
            business is set up personally, and when you write in,{" "}
            {OPERATOR_NAME.split(" ")[0]} answers. Your data is stored in
            London, there are no ads and no tracking cookies, and you can
            download everything in your inbox whenever you like.{" "}
            <Link prefetch={false} href="/contact">Ask a question</Link>.
          </p>
        </section>

        <section className="home-section home-section--last home-wrap">
          <div className="home-band">
            <div>
              <h2 className="home-band-title">Try it with your own customers</h2>
              <p className="home-band-sub">
                {TRIAL_DAYS} days free, no card. Connect your contact form and
                see real enquiries arrive.
              </p>
            </div>
            <ButtonLink href={TRIAL_HREF}>{TRIAL_CTA}</ButtonLink>
          </div>
        </section>
      </main>

      <MarketingFooter />
      <ScrollReveal />
      <JsonLd data={organizationJsonLd()} />
      <JsonLd data={websiteJsonLd()} />
      <JsonLd data={softwareJsonLd()} />
    </div>
  );
}

/*
 * How a business connects, none of it in the domain settings. Three, so the
 * grid is one full row.
 */
const SETUP_POINTS = [
  {
    title: "Forward your email",
    body: "Forward your info@ or support@ address to Postbox from Gmail, Outlook or your host. Customers keep writing to the address they already know.",
  },
  {
    title: "Connect your contact form",
    body: "Your website's form sends straight to Postbox. Paste the setup instructions to whoever looks after your site; it's a few minutes' work.",
  },
  {
    title: "Sending is already done",
    body: "Replies and newsletters go out from Postbox's verified mail servers with your business's name on them, and customer replies come back to your inbox.",
  },
];

/*
 * The deliverability points, kept as text. They are claims about PROCESS —
 * what is recorded, what is refused, what happens to a bounce — and there is
 * no screen that shows a consent record being kept. Rewritten 21 Nov 2026 to
 * lead with what it does for the business, not with the mechanism.
 *
 * 22 Nov 2026: these promised a confirmation email that never comes (see
 * tests/marketing-site.test.ts for the exact wording). Signup is single opt-in by
 * default — Jordan's call, 14 Sep 2026, see requireSignupConfirmation in
 * db/schema.ts — so a journey test subscribed and was simply on the list.
 * The claims are now the ones that hold in both modes.
 */
const NEWSLETTER_POINTS = [
  {
    title: "Only people who said yes",
    body: "People join through your signup form, or come with you from the list you already have, and anyone who left it stays off. No bought lists — which is exactly what keeps you out of spam folders.",
  },
  {
    title: "Proof, if anyone asks",
    body: "For every subscriber Postbox keeps when they signed up and the page they did it on: the consent record UK GDPR asks you to keep. If a customer asks why they are on your list, you can show them.",
  },
  {
    title: "Unsubscribing takes one click",
    body: "Every newsletter has a one-click unsubscribe that works without logging in, and the address is never emailed again.",
  },
  {
    title: "Bad addresses clean themselves up",
    body: "Addresses that bounce or mark you as spam are dropped automatically, and your postal address goes in every message, as the law requires.",
  },
  /*
    Six, not four, so the grid fills two rows of three (Jordan, 22 Nov 2026).
    Both are true of the send path as it stands: a campaign's Reply-To is the
    workspace's inbound address (lib/campaign-send.ts), and renderTemplate
    fills {first_name} with "there" when no name is known and deletes any
    token it does not recognise (lib/merge-tags.ts).
  */
  {
    title: "Replies land in your inbox",
    body: "When a customer replies to a newsletter, it arrives in your Postbox inbox as a conversation, ready for your team to answer like any other enquiry.",
  },
  {
    title: "Never “Hi {first_name}”",
    body: "Each reader is greeted by name. Anyone without one gets “Hi there”, so a customer never sees a placeholder or a stray bracket.",
  },
];
