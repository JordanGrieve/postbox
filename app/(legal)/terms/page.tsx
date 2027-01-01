import type { Metadata } from "next";
import { pageMetadata } from "@/lib/page-metadata";
import { OPERATOR_TRADING_AS, PUBLIC_CONTACT_EMAIL } from "@/lib/config";

// Its own canonical, description and share preview: see lib/page-metadata.ts.
export const metadata: Metadata = pageMetadata({
  path: "/terms",
  title: "Terms of Service",
  description:
    "The terms for using Postbox, the shared support inbox and newsletter service for small businesses.",
});

export default function TermsPage() {
  return (
    <article>
      <h1 style={{ fontSize: "var(--fs-7xl)", fontWeight: "var(--fw-heavy)", margin: "0 0 var(--space-4)" }}>
        Terms of Service
      </h1>
      <p style={{ color: "var(--muted)", marginTop: 0 }}>
        Last updated: 29 December 2026
      </p>

      <h2 style={h2}>1. The service</h2>
      <p>
        Postbox (&ldquo;the service&rdquo;, postbox.help) is a hosted support
        inbox: it receives messages from your website&rsquo;s contact form and
        forwarded email, stores them as tickets, and sends your replies as
        email on your behalf. New businesses are approved individually before
        a workspace is created for them.
      </p>
      <p>
        Postbox is also a mailing-list product. It hosts a signup form for your
        workspace, keeps the people who subscribe through it, sends them a
        welcome email unless you have switched it off, and sends the
        newsletters and campaigns you compose to them. Both halves are live: campaigns are delivered to real subscribers.
        Sections 5 and 6 set out the terms for that.
      </p>

      <h2 style={h2}>2. Accounts</h2>
      <p>
        You are responsible for activity under your account and for keeping
        your sign-in method secure. You must provide accurate information and
        be authorised to act for the business your workspace represents.
      </p>

      <h2 style={h2}>3. Acceptable use</h2>
      <p>
        Don&rsquo;t use Postbox to send spam or unlawful content, to violate
        others&rsquo; privacy, or to attempt to access other tenants&rsquo;
        data. We may suspend workspaces that threaten the service&rsquo;s
        integrity or email deliverability.
      </p>
      <p>
        Deliverability is shared. Postbox sends from infrastructure used by
        every workspace, so one sender&rsquo;s spam complaints degrade
        everyone&rsquo;s mail &mdash; including support replies from businesses
        with nothing to do with it. That is why the marketing rules below are
        conditions of use rather than advice.
      </p>

      <h2 style={h2}>4. Your data, and who controls it</h2>
      <p>
        Your tickets, contacts, messages, subscribers and campaigns remain
        yours. We process them only to operate the service, as described in the{" "}
        <a href="/privacy">Privacy Policy</a>. You can request deletion of your
        workspace and its data at any time, and that deletion is complete: it
        removes the tickets, messages, contacts, subscribers, lists,
        suppressions, campaigns and send logs together.
      </p>
      <p>
        Two limits on that, stated here rather than left to be discovered. There
        is no way to delete an individual subscriber, contact or ticket from the
        dashboard; removing one person is a manual operation we carry out on
        request. And the self-service exports cover tickets, messages, support
        contacts, notes, subscribers and newsletters &mdash; not the log of who
        each campaign was sent to. Ask us and we will produce that.
      </p>
      <p>
        In data-protection terms: <strong>you are the controller</strong>{" "}
        of the people in your workspace &mdash; those who contact you and those on
        your lists &mdash; and <strong>Postbox is your processor</strong>. We
        act on your instructions and use your data for no purpose of our own.
        The consequence is that the legal duties owed to those people are
        yours: establishing a lawful basis for contacting them, answering their
        access and erasure requests, and being able to show a regulator why
        each address is on your list. We will help you meet them and will pass
        on any request that reaches us, but we cannot discharge them for you.
      </p>

      <h2 style={h2}>5. Sending marketing email</h2>
      <p>
        When you use Postbox to send campaigns, you confirm on each send that
        every recipient has given you permission you can evidence, or otherwise
        falls within a lawful basis you have identified for direct marketing.
        Specifically, you must not upload or mail:
      </p>
      <ul>
        <li>purchased, rented, scraped or otherwise third-party lists;</li>
        <li>
          addresses whose origin you cannot account for, including imports
          where the consent record is guessed or backfilled;
        </li>
        <li>
          your Postbox support contacts, unless they separately opted in to
          marketing. Raising a ticket is not consent, which is why the two are
          kept in separate lists with no way to copy between them.
        </li>
      </ul>
      <p>
        There are two routes onto one of your lists: someone entering their
        address on your signup form (and, where we have set your workspace to
        double opt-in, confirming it from their own mailbox), and an import of
        a list you already had before you came to Postbox. There is no way to
        add a subscriber by hand.
      </p>
      <p>
        <strong>When you import a list</strong>, you confirm that everyone in
        it agreed to receive marketing email from you, or falls within a lawful
        basis you have identified for your own customers; that it is not a
        bought, rented or scraped list; and that you keep the original evidence
        of how and when each person agreed and will produce it if we or a
        regulator ask. We record that confirmation, who gave it and when, with
        every address it covers. We leave out anyone your file marks as
        unsubscribed, bounced or not consenting, and anyone who has
        unsubscribed from you in Postbox, and imported people are not sent a
        welcome email. If bounces or complaints from an imported list show
        that it was not consented, we may pause your sending and remove the
        addresses that came in with it.
      </p>
      <p>
        The system also enforces two of these conditions itself rather than
        trusting the confirmation. A subscriber with no recorded consent
        timestamp is dropped from the audience and not mailed, and the composer
        shows you how many were dropped for that reason. And a campaign cannot
        be sent at all until your workspace has a legal name and a physical
        postal address on file, because a commercial message has to identify its
        sender and we would rather refuse the send than produce a message that
        does not.
      </p>
      <p>
        You are responsible for the content of your campaigns, including
        accurate sender identification and any disclosures your jurisdiction
        requires.
      </p>

      <h2 style={h2}>6. Unsubscribes and suppression</h2>
      <p>
        Every campaign sent through Postbox carries an unsubscribe link, added
        by the system to both the plain-text and HTML versions of the message,
        plus one-click unsubscribe headers. This is not configurable and must
        not be circumvented &mdash; removing, obscuring or breaking it, or
        mailing an address after it has opted out, is grounds for immediate
        suspension.
      </p>
      <p>
        An unsubscribe takes effect in the same request that carries it, and it
        applies across your whole workspace, not just the list the campaign drew
        from. Addresses that unsubscribe, hard bounce, or report a message as
        spam are added to your workspace&rsquo;s suppression list and are
        skipped on every subsequent send regardless of list membership: they are
        excluded when a campaign&rsquo;s audience is built, swept out again if
        they are suppressed after that, and checked once more immediately before
        each message is handed to the provider. Re-importing a suppressed
        address, or entering it in a signup form, does not clear the
        suppression, and asking us to clear one for a person who opted out is a
        request we will refuse. Only that person can: if they unsubscribed and
        their address is signed up again, we email it a link, and pressing it
        puts them back. An address that hard bounced or reported spam stays
        blocked.
      </p>
      <p>
        Temporary delivery failures are treated differently and do not suppress
        anyone: a full mailbox blocks nothing, and it is not recorded in your
        campaign report.
      </p>
      <p>
        We may throttle, pause or stop a campaign that is generating bounces or
        complaints at a rate that threatens delivery for other workspaces, and
        we will tell you when we do.
      </p>

      <h2 style={h2}>7. Availability & changes</h2>
      <p>
        The service is provided &ldquo;as is&rdquo;, without warranty of
        uninterrupted availability. Features may change as the product evolves;
        material changes to these terms will be notified to the account email.
        Email delivery depends on third parties and on receiving mail servers,
        so we cannot guarantee that any individual message arrives or reaches
        an inbox rather than a spam folder.
      </p>

      <h2 style={h2}>8. Liability</h2>
      <p>
        To the maximum extent permitted by law, our liability for any claim
        arising from the service is limited to the amount you paid for it in
        the preceding 12 months. Nothing here limits liability that cannot
        lawfully be limited. Claims arising from marketing you chose to send
        &mdash; to recipients you selected, with content you wrote &mdash; are
        yours, and you will cover us for penalties or third-party claims caused
        by a breach of sections 3, 5 or 6.
      </p>

      <h2 style={h2}>9. Contact</h2>
      <p>
        Postbox is provided by {OPERATOR_TRADING_AS}. Questions about these
        terms: email{" "}
        <a href={`mailto:${PUBLIC_CONTACT_EMAIL}`}>{PUBLIC_CONTACT_EMAIL}</a>.
      </p>
    </article>
  );
}

const h2: React.CSSProperties = {
  fontSize: "var(--fs-2xl)",
  fontWeight: "var(--fw-bold)",
  margin: "var(--space-26) 0 var(--space-6)",
};
