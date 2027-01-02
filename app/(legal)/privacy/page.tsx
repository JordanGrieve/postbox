import type { Metadata } from "next";
import { pageMetadata } from "@/lib/page-metadata";
import { OPERATOR_LOCATION, OPERATOR_TRADING_AS, PUBLIC_CONTACT_EMAIL } from "@/lib/config";

// Its own canonical, description and share preview: see lib/page-metadata.ts.
export const metadata: Metadata = pageMetadata({
  path: "/privacy",
  title: "Privacy Policy",
  description:
    "How Postbox handles personal data: who controls it, what we store, which providers process it, where it is hosted and how to use your rights.",
});

export default function PrivacyPage() {
  return (
    <article>
      <h1 style={{ fontSize: "var(--fs-7xl)", fontWeight: "var(--fw-heavy)", margin: "0 0 var(--space-4)" }}>
        Privacy Policy
      </h1>
      <p style={{ color: "var(--muted)", marginTop: 0 }}>
        Last updated: 2 January 2027
      </p>

      <h2 style={h2}>Who we are</h2>
      <p>
        Postbox is run by {OPERATOR_TRADING_AS}, a sole trader based in{" "}
        {OPERATOR_LOCATION}. &ldquo;We&rdquo; and &ldquo;us&rdquo; in this
        policy means Jordan Grieve. You can reach us about anything in it at{" "}
        <a href={`mailto:${PUBLIC_CONTACT_EMAIL}`}>{PUBLIC_CONTACT_EMAIL}</a>.
      </p>

      <h2 style={h2}>Who is responsible for what</h2>
      <p>
        Postbox is sold to businesses, and most of the personal data in it
        belongs to <em>their</em> customers, not ours. Two different roles
        apply, and the difference decides who you ask about what:
      </p>
      <ul>
        <li>
          <strong>Our clients are the controllers</strong>{" "}
          of the people in their workspace &mdash; everyone who contacts them, and everyone on
          a mailing list they build. They decide who goes in, why, and for how
          long. We act as their <strong>processor</strong>: we handle that data
          on their documented instructions and for no purpose of our own.
        </li>
        <li>
          <strong>We are the controller</strong>{" "}
          of our own client accounts
          &mdash; the name, email address and sign-in method of the people who
          administer a workspace, plus billing and support correspondence with
          them.
        </li>
      </ul>
      <p>
        So if you were emailed by a business using Postbox, or raised a ticket
        with one, that business decides what happens to your data. You can
        contact us and we will help, but we will normally route the request to
        them.
      </p>

      <h2 style={h2}>What we store</h2>
      <p>
        To run a support inbox we store: workspace details, the names and email
        addresses of people who contact a workspace, the content of their
        messages and your replies, and email metadata (such as Message-IDs)
        used to thread conversations correctly.
      </p>
      <p>
        Pictures and documents attached to those messages are stored too. Only
        people signed in to that workspace can open them, and our own staff
        while helping with a problem (see below). We do not check them for
        viruses, so open only what you were expecting. A file over 25&nbsp;MB
        is listed by name and not kept, and the tiny pictures in email
        signatures are left out.
      </p>
      <p>
        For mailing lists we store, for each subscriber: the email address, a
        name if one was given, which lists they belong to, the dates they
        subscribed and unsubscribed, and four separate pieces of consent
        evidence &mdash; the <strong>method</strong> consent was captured by,
        the <strong>date and time</strong> it was captured, a{" "}
        <strong>description of where</strong> it came from (normally the URL of
        the page the signup form was on), and the{" "}
        <strong>IP address</strong> the signup arrived from.
      </p>
      <p>
        The IP address is named separately because it is personal data in its
        own right and it is easy to miss in a list. It is recorded once, at the
        moment someone subscribes, and never updated after
        that. It is stored exactly as our host handed it to us and is never
        matched against anything, geolocated, or used to identify anyone
        outside of a question about whether a particular subscription was real.
        Where a subscription genuinely has no IP behind it, the field is left
        empty rather than filled with a guess.
      </p>
      <p>
        We also keep, per workspace: a suppression list of addresses that must
        never be mailed again (the address, the reason, a note, and the date),
        and a per-message send log for each campaign (the address the message
        went to, when, whether it was delivered, and any bounce or complaint the
        provider reported).
      </p>
      <p>
        Two short-lived technical records are worth naming. Rate-limit counters
        on our public endpoints are keyed by IP address; they are deleted 24
        hours after they are written. Error reports are covered separately
        below.
      </p>

      <h2 style={h2}>How it&rsquo;s used</h2>
      <p>
        Solely to operate the service: creating tickets, sending replies and
        notifications, threading conversations, and sending campaigns our
        clients compose to their own subscribers. We do not sell data, use it for
        advertising, or train models on it. We do not mail anyone on our own
        behalf from a client&rsquo;s list, and we never combine one
        client&rsquo;s data with another&rsquo;s.
      </p>
      <p>
        Support contacts and marketing subscribers are kept in separate tables
        with no link between them, on purpose. Raising a support ticket is not
        consent to receive marketing, and there is no feature that copies a
        contact into a mailing list.
      </p>

      <h2 style={h2}>When we look inside a client&rsquo;s workspace</h2>
      <p>
        Someone at Postbox can open a client&rsquo;s workspace to investigate a
        problem &mdash; a message that did not arrive, a form that is not
        working. While they are in, they see what that client&rsquo;s own team
        sees: the inbox, the contacts, and the content of their customers&rsquo;
        messages. It is the most sensitive thing we do, so it is recorded and
        the record is shown to the client rather than kept to ourselves.
      </p>
      <p>
        Every entry writes a row: <strong>who</strong> went in,{" "}
        <strong>when</strong> they entered, <strong>why</strong> if they gave a
        reason (the field is free text and optional, and a blank one is shown as
        blank), and when the visit ended. Since 30 August 2026 we also record{" "}
        <strong>which conversations were opened</strong>{" "}
        during the visit. That
        record holds the conversation&rsquo;s reference number and nothing from
        inside it &mdash; no subject line, no message text, no customer name.
      </p>
      <p>
        Clients can read all of it themselves, for their own workspace, at
        Settings &rarr; Access log. What it covers and what it does not is
        stated there, and repeated here because it changes what the record can
        be relied on for:
      </p>
      <ul>
        <li>
          The list of conversations is a <strong>floor, not an inventory</strong>.
          Writing it is allowed to fail rather than interrupt an operator
          mid-investigation, so a visit showing no conversations means none were
          recorded &mdash; which is not the same as none being opened.
        </li>
        <li>
          It covers <strong>entry by us</strong> and the conversations opened.
          Since 31 August 2026 it also covers any occasion we took a{" "}
          <strong>full copy</strong>{" "}
          of a workspace &mdash; the single file described under &ldquo;On
          export&rdquo; below. Copies are listed separately on that page,
          because the data left our servers rather than being looked at on a
          screen; any taken before that date were not recorded.
        </li>
        <li>
          It does <strong>not</strong>{" "}
          record a client&rsquo;s own team signing
          in or what they read; it does not cover data reached other than by
          opening a conversation or taking a full copy (a contact&rsquo;s
          details on their own, a subscriber list, a campaign report); and it
          cannot cover anything done directly against the database.
        </li>
        <li>
          Visits before the dates these records began leave no row behind and
          cannot be reconstructed. The log does not speak for the time before it
          existed and does not pretend to.
        </li>
      </ul>
      <p>
        The entry records are chained to each other cryptographically, and a
        check runs over that chain once a day. What it catches is a row being{" "}
        <strong>deleted</strong>, and the entry facts &mdash; who, which
        workspace, when they went in, the reason given &mdash; being{" "}
        <strong>changed</strong> after the fact. It does not cover how a visit
        is recorded as having <em>ended</em>: that part is written after the
        row, so it sits outside the chain and could be relabelled without the
        check noticing.
      </p>
      <p>
        Being straight about what that is worth: it makes tampering{" "}
        <em>evident</em>, not impossible. It reliably catches the accidental
        version &mdash; a stray delete, a bad migration, an update run against
        the wrong row. It is an audit trail we keep about ourselves, in our own
        database, and anyone with direct access to that database can still
        destroy it. We do not present it as more than that.
      </p>
      <p>
        This record is about our own staff, so we are its controller. It{" "}
        <strong>outlives the workspace it refers to</strong>, on purpose:
        deleting an account must not erase the evidence of who read what while
        it existed. Once the workspace is gone the row keeps the operator, the
        times and the reason, and the workspace it names is shown as deleted.
      </p>

      <h2 style={h2}>Marketing email</h2>
      <p>
        Signup forms and campaign sending are both live. Our clients collect
        subscribers through a signup form we host for them and send newsletters
        to those subscribers from within Postbox; the first campaign was
        delivered on 14 September 2026. Everything in this section describes
        what happens today.
      </p>
      <p>
        <strong>How someone gets on a list.</strong>{" "}
        There are two ways in: the signup form, and an import of a list the
        client already had before coming to Postbox (described below). The
        signup form works in one of two modes. The default is single opt-in: someone enters their address
        on the form, a subscriber record is created at that moment, and a
        welcome email goes out straight away. A workspace can instead be set to
        double opt-in, and that setting is ours to switch on, not the
        client&rsquo;s. In that mode we write nothing at all on submission; we
        send one email containing a link; the person opens it and presses a
        button on the page it leads to, and only then does a subscriber record
        come into existence. If the link is never clicked, no record of that
        submission is ever created. The link is a signed token, so nobody can
        mint one for an address they do not control, and it expires after 14
        days.
      </p>
      <p>
        The consent record says which of the two happened, in words, and its
        timestamp and IP address belong to that same act: the form submission
        under single opt-in, the button press under double opt-in. Under double
        opt-in, clicking the link in your mail client does not subscribe you on
        its own &mdash; the button press on the page does, because corporate
        mail scanners open every link in a message and we will not let a
        scanner consent on your behalf.
      </p>
      <p>
        <strong>The welcome email.</strong>{" "}
        A signup form is public, so under single opt-in anybody can type
        somebody else&rsquo;s address into one. The welcome email is what puts
        that right: it is sent the moment an address is added, it says which
        business it came from, and it carries the same unsubscribe link and
        one-click unsubscribe headers as every campaign. If you received one
        you did not ask for, unsubscribing from it stops everything from that
        business. A client can switch the welcome email off; the unsubscribe
        link on every later campaign still applies.
      </p>
      <p>
        <strong>Importing an existing list.</strong>{" "}
        A client moving from another newsletter tool can upload the list they
        already have, as a spreadsheet exported from that tool. Before anything
        is added, they confirm that everyone in the file agreed to receive
        marketing email from them and that they can show how and when, and
        they say which tool the list came from. For each imported person we
        store the email address, the name if the file has one, and a consent
        record: the opt-in date the file gives, or, where it gives none, the
        date of the client&rsquo;s confirmation, together with the tool, the
        file and who confirmed it. The record says which of the two dates it
        holds. Anyone the file marks as unsubscribed, bounced, cleaned or not
        consenting is left out, as is anyone whose status cannot be read.
        Nobody who has unsubscribed from that client in Postbox, or whose
        address has bounced or complained, is ever added back, and an existing
        subscriber is never changed by an import. Imported people are not sent
        a welcome email. There is still no way to add a single subscriber by
        hand from the dashboard.
      </p>
      <p>
        <strong>Lawful basis.</strong>{" "}
        We do not choose it &mdash; the client does, as controller. In the UK
        and EU, marketing email to individuals normally requires consent under
        PECR and the GDPR, or fits the narrow &ldquo;soft opt-in&rdquo; for a
        business&rsquo;s own existing customers. Postbox&rsquo;s role is to make
        that basis evidenceable, and to refuse to send where the evidence is
        missing. A subscriber with no consent timestamp is skipped when a
        campaign&rsquo;s audience is built: they are not mailed, and the number
        skipped for that reason is shown to the client in the composer. An
        address whose provenance we cannot show is an address we do not mail.
      </p>
      <p>
        <strong>Sender identification.</strong>{" "}
        Every campaign carries the client&rsquo;s legal name and a physical
        postal address, which they enter in their settings. A workspace that has
        not supplied a postal address cannot send at all &mdash; we refuse the
        whole send rather than produce a message with the field left out or
        filled in with something plausible.
      </p>
      <p>
        <strong>Withdrawing consent.</strong>{" "}
        Every campaign carries a working unsubscribe link in both the plain-text
        and HTML versions, appended by the system to every message. Clients
        cannot turn it off or remove it. Messages also carry the{" "}
        <code>List-Unsubscribe</code> and <code>List-Unsubscribe-Post</code>{" "}
        headers, so the unsubscribe button built into Gmail, Outlook and Apple
        Mail works in one click without opening the email.
      </p>
      <p>
        <strong>What an unsubscribe does.</strong>{" "}
        It takes effect in the same request, with no confirmation step for the
        one-click version, and it applies to the whole workspace: every
        campaign and the welcome email from that business. The address is added to that workspace&rsquo;s suppression
        list and the subscriber record is marked unsubscribed, together, in a
        single database statement, so there is no window in which one happened
        and the other did not. Unsubscribing twice is harmless. Unsubscribing
        from marketing does not stop transactional support replies, which are a
        different thing: if you have an open ticket with a business, they can
        still reply to it.
      </p>
      <p>
        <strong>Bounces and complaints.</strong>{" "}
        Resend tells us when a campaign message hard-bounces or when a recipient presses
        their mail client&rsquo;s spam button. Both are treated as permanent:
        the address is added to that workspace&rsquo;s suppression list and the
        subscriber record is marked accordingly, and it will not be mailed
        again. Temporary failures &mdash; a full mailbox, a server that was down
        &mdash; suppress nobody, because a temporary failure is not evidence
        that an address is bad, and they are not recorded against the campaign.
        For a hard bounce or a complaint, what we keep is the address and the
        kind of failure the provider reported, stored with the suppression
        where the client can see it. A bounced
        support reply is a different matter and suppresses nothing: it is
        between a business and its own customer.
      </p>
      <p>
        <strong>Retention of subscriber data.</strong>{" "}
        Nothing expires on its own. There is no automatic deletion of dormant
        subscribers, of unsubscribed subscribers, or of campaign send logs
        &mdash; how long a list is kept is the client&rsquo;s decision as
        controller, and today the only thing that removes subscriber data is
        deleting the whole workspace, which wipes its subscribers, lists,
        suppressions, campaigns and send logs outright. See &ldquo;Deletion,
        and what we cannot do yet&rdquo; below, which is blunter about this than
        most policies are.
      </p>
      <p>
        Two things are kept on purpose after someone is removed from a list.
        The first is the suppression entry: deleting it would mean a re-imported
        spreadsheet or a fresh signup could silently resurrect someone who asked
        us to stop, so it survives, holding only the address, the reason, a note
        and the date. The second is the send log. It records that a particular
        message went to a particular address on a particular date, and it keeps
        that address even if the subscriber record it belonged to is removed.
        That is the evidence that an opt-out was honoured or that a complaint
        was acted on, and destroying it at the moment it becomes relevant is not
        something we are willing to build.
      </p>

      <h2 style={h2}>Who processes it</h2>
      <p>
        Postbox runs on infrastructure providers acting as sub-processors:
        Vercel (hosting, and storing the files on conversations), Neon (database), Clerk (authentication and sign-in),
        Resend (all email &mdash; sending and receiving), Stripe (payments,
        see below), Cloudflare (DNS only, which does not carry message
        content), and Sentry (error monitoring).
        The application, the database and those files are in London, in the UK. Where
        a provider offers a regional choice we take a UK or EU one; the specific
        regions are named below where they differ.
      </p>
      <p>
        <strong>Resend</strong>{" "}
        carries every email Postbox sends: ticket replies, auto-replies,
        notifications, workspace invitations, the welcome or confirmation
        email sent to someone who fills in a signup form, and marketing
        campaigns. For each message it receives the recipient&rsquo;s email
        address and the full content &mdash; including, for a campaign, any
        personalised fields and the unsubscribe link unique to that recipient
        &mdash; and returns delivery, bounce and complaint information about
        that address. Resend also receives inbound customer email on our
        clients&rsquo; behalf. We used to name Amazon Web Services here as the
        provider for marketing email; that integration was removed on 14
        September 2026 without ever having sent a campaign to a subscriber.
      </p>
      <p>
        <strong>Stripe</strong>{" "}
        takes payment for paid plans. When a client starts a subscription we
        give Stripe the email address of the person signing up and the name of
        their workspace; card and billing details are entered on Stripe&rsquo;s
        own pages and never reach our servers. What we keep is Stripe&rsquo;s
        reference for the customer and the state of their subscription. Stripe
        sees nothing about a client&rsquo;s customers or subscribers.
      </p>
      <h2 style={h2}>Error monitoring</h2>
      <p>
        Sentry receives an event when something breaks. That event can contain
        fragments of a client&rsquo;s or their customer&rsquo;s data: a stack
        trace, the URL of the page or API route that failed (which may include
        a ticket or workspace identifier), and a coarse location derived from
        the IP address of whoever hit the error. It is genuinely a
        sub-processor and we list it as one.
      </p>
      <p>
        The SDK is configured to send as little as it can. Request bodies,
        request headers, authenticated user identity and local variables are
        all switched off, so message content and contact details are not
        collected in the normal case &mdash; that is the SDK&rsquo;s
        conservative default and we have not overridden it. Session Replay,
        which would record an agent&rsquo;s screen while they read real support
        threads, is deliberately not enabled. Errors are captured in full; a
        10% sample of performance traces is also sent. The Sentry project is in
        Sentry&rsquo;s EU region, so events do not leave the EEA in the normal
        course.
      </p>
      <p>
        We cannot promise a stack trace will never incidentally carry an
        identifier &mdash; that is the nature of error reporting &mdash; only
        that we have turned off every channel that would carry it
        systematically.
      </p>

      <h2 style={h2}>Deletion, and what we cannot do yet</h2>
      <p>
        Deleting a workspace permanently removes its tickets, messages and the
        files on them, contacts, subscribers, lists, suppressions, campaigns and send logs,
        the bug reports its team sent us, and the requests for access it was
        set up from or that its team made before joining it.
        That is a real, immediate deletion. Clients can ask us to do it at any
        time, by email or with &ldquo;Close workspace&rdquo; under Settings,
        Billing; either way a person at Postbox confirms it with them first.
        Before that, a client can download the workspace&rsquo;s conversations,
        messages, contacts, notes, subscribers and newsletters from Settings,
        Website &amp; email (see &ldquo;On export&rdquo; below). Besides the
        record of what our own staff did, described above, we keep a note of any
        domain of its own the workspace asked to send email from, and when, so
        that nobody else can use Postbox to send as it. We drop the note after
        90 days if its setup was never finished, and keep it otherwise.
      </p>
      <p>
        Beyond that, the honest position is that the software has no
        delete button. A client cannot delete a single conversation from the
        dashboard: marking one as done files it under Done, where it stays,
        with every message in it, until the workspace is deleted. There is no
        way for a client to delete an individual subscriber or contact from
        the dashboard either, and no self-service
        route for an individual to erase themselves. A request to remove one
        conversation or one person is carried out by hand, by us, against the
        database. We do
        honour verified requests and we will confirm when it is done, but we
        are not going to describe a manual operation as if it were a feature.
        A self-service deletion tool is something we intend to build; it does
        not exist as of the date at the top of this page.
      </p>
      <p>
        Two exceptions survive an individual deletion, both described above and
        both deliberate: the suppression entry, so an opt-out keeps being
        honoured, and the campaign send log, so the record of what was sent
        where remains intact. Both are scoped to the single workspace that
        holds them.
      </p>

      <h2 style={h2}>Your rights</h2>
      <p>
        Depending on your jurisdiction (including under UK/EU GDPR) you may
        have rights to access, correct, export, or erase personal data, and to
        object to direct marketing at any time. To exercise them, email{" "}
        <a href={`mailto:${PUBLIC_CONTACT_EMAIL}`}>{PUBLIC_CONTACT_EMAIL}</a>.
        Where we hold the data as a processor we will pass the request to the
        client who controls it and assist them in answering it.
      </p>
      <p>
        If you are unhappy with how we have handled your data, you can complain
        to the Information Commissioner&rsquo;s Office, the UK regulator, at{" "}
        <a href="https://ico.org.uk/make-a-complaint/">ico.org.uk/make-a-complaint</a>.
        We would appreciate the chance to put it right first, so please tell us
        too.
      </p>
      <p>
        On export, specifically: clients can download their workspace data as a
        JSON file from within Postbox. It contains tickets, messages, support
        contacts and the notes kept about them, newsletters, the welcome email,
        the automatic reply, and subscribers with each person&rsquo;s status and consent record. It
        includes the addresses that are blocked from mailing, so an opt-out
        travels with the list. Subscribers can also be downloaded on their own,
        as a spreadsheet, from Newsletters, People. The send log of who each
        campaign went to, which list somebody is on, any note on a blocked
        address, and the IP address a signup came from, are{" "}
        <em>not</em> in either file; we produce them on request. The first one
        names the pictures and documents on each message, and each of those is
        downloaded from its conversation.
      </p>

      <h2 style={h2}>Cookies</h2>
      <p>
        Only functional cookies are used: the authentication session and, for
        our own operators, which client workspace they are currently acting
        within. No tracking or advertising cookies. The public pages &mdash; the
        signup form, the confirmation page and the unsubscribe pages &mdash; set
        no cookies at all.
      </p>
    </article>
  );
}

const h2: React.CSSProperties = {
  fontSize: "var(--fs-2xl)",
  fontWeight: "var(--fw-bold)",
  margin: "var(--space-26) 0 var(--space-6)",
};
