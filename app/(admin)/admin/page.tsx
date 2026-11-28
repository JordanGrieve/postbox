import Link from "next/link";
import { recentIngestionFailures } from "@/lib/ingestion-log";
import { recentFeedbackDrops } from "@/lib/feedback-log";
// Not Clerk's <SignOutButton>: it runs only in the browser, so an operator
// signing out from here left their impersonation row open forever.
import AuditedSignOutButton from "@/components/AuditedSignOutButton";
import { requireAdmin, resolveViewer } from "@/lib/viewer";
import { listWorkspaceSummaries } from "@/lib/data";
import { recentAccessByWorkspace } from "@/lib/impersonation";
import { readsForSessions } from "@/lib/impersonation-reads";
import { POSTBOX_CONTACT_KEY } from "@/lib/config";
import { contactFormState } from "@/lib/forms";
import { stripeConfigured, stripePriceId } from "@/lib/stripe";
import { PLANS } from "@/lib/pricing";
import { deliveryModeFromEnv, isLiveDeliveryMode } from "@/lib/deliver";
import {
  countPendingAccessRequests,
  listPendingAccessRequests,
} from "@/lib/access-requests";
import { RequestsSection } from "./requests-section";
import {
  countOpenBugReports,
  listOpenBugReports,
  listRecentlyFixedBugReports,
} from "@/lib/bug-reports";
import { BugReportsSection } from "./bug-reports-section";
import { recentSubscriberImports } from "@/lib/subscriber-import-store";
import { SubscriberImportsCard } from "./imports-section";
import {
  agentCountsByWorkspace,
  campaignDeliveryTotals,
  providerAllowance,
  listWorkspaceUsage,
  transactionalDeliveryTotals,
} from "./queries";
import type { ConsoleGates } from "./sections";
import AccountsBrowser from "./AccountsBrowser";
import {
  BillingSection,
  DeliverabilitySection,
  OverviewSection,
} from "./sections";
import {
  EnvelopeIcon,
  FILTERS,
  SECTIONS,
  hrefFor,
  type AdminQuery,
  type Filter,
  type Section,
} from "./ui";

/**
 * Postbox internal admin console.
 *
 * All state is in the URL — ?section, ?filter, ?q, ?account — so the whole
 * console is one Server Component with no client JavaScript, and the existing
 * Server Actions (create / invite / delete / impersonate / admins) keep working
 * unchanged.
 *
 * Where the design asked for numbers the product does not collect, the pane
 * says so instead of showing a figure. That list has shrunk — billing,
 * subscribers, plan state and both delivery paths are measured now — and what
 * remains is per-account sending domains and an operator support queue. See
 * sections.tsx.
 *
 * ── THE ENVIRONMENT IS READ HERE AND NOWHERE BELOW ──
 * Several cards have to say "that zero means nothing, the webhook that would
 * move it is not configured". The answers are gathered in this file and passed
 * down as props, the same arrangement lib/campaign-health.ts uses, so no
 * section component reaches into process.env and every one of them can be
 * reasoned about from what it is given.
 */

const PANE: Record<Section, { title: string }> = {
  accounts: {
    title: "Accounts",
  },
  requests: {
    title: "Requests",
  },
  bugs: {
    title: "Bug reports",
  },
  overview: {
    title: "Overview",
  },
  billing: {
    title: "Billing",
  },
  deliverability: {
    title: "Deliverability",
  },
};

function parseSection(raw: string | undefined): Section {
  return SECTIONS.includes(raw as Section) ? (raw as Section) : "accounts";
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ section?: string }>;
}) {
  const { section } = await searchParams;
  return { title: `${PANE[parseSection(section)].title} · Admin` };
}

function parseFilter(raw: string | undefined): Filter {
  return FILTERS.includes(raw as Filter) ? (raw as Filter) : "all";
}

export default async function AdminHomePage({
  searchParams,
}: {
  searchParams: Promise<{
    section?: string;
    filter?: string;
    q?: string;
    account?: string;
    error?: string;
    created?: string;
    emailed?: string;
    self?: string;
    deleted?: string;
    removed?: string;
    delete?: string;
    rotate?: string;
    rotated?: string;
    optin?: string;
    key?: string;
    approved?: string;
    declined?: string;
    paused?: string;
    resumed?: string;
    extended?: string;
    ends?: string;
    comped?: string;
    plan?: string;
    untrialled?: string;
  }>;
}) {
  // The layout's requireAdmin() is not enough on its own. Layouts are skipped
  // on client-side navigation (partial rendering), so a page that reads every
  // tenant's data must check for itself before the first read. Next's own
  // authentication guide says the same: check close to the data.
  await requireAdmin();
  const params = await searchParams;
  // Still resolved, though its email is no longer shown: it is the same call
  // every console render makes, and dropping it here would change more than
  // the sign-out card.
  await resolveViewer();
  const [accounts, rejections, drops, usage, pendingRequests, openBugs] = await Promise.all([
    listWorkspaceSummaries(),
    // Fetched for every section rather than only Deliverability: it is three
    // aggregated rows, and a conditional read here would mean the console's
    // data shape changed with the tab, which is a bug waiting to be written.
    recentIngestionFailures(),
    // Same reasoning, and an even smaller read: the unique index bounds
    // feedback_drops to one row per (reason, event type).
    recentFeedbackDrops(),
    // One row per workspace, two integers each. Unconditional for the same
    // reason as the two above: the drawer needs it on Accounts and the table
    // needs it on Billing, and a conditional read would make the console's
    // data shape depend on the tab.
    listWorkspaceUsage(),
    // The menu shows how many are waiting on every pane, so somebody asking
    // for access is noticed from wherever the console is open.
    countPendingAccessRequests(),
    // Same, for "Report a bug": the menu count is visible from every pane.
    countOpenBugReports(),
  ]);

  const section = parseSection(params.section);
  const requests =
    section === "requests" ? await listPendingAccessRequests() : [];
  const [bugsOpen, bugsFixed] =
    section === "bugs"
      ? await Promise.all([listOpenBugReports(), listRecentlyFixedBugReports()])
      : [[], []];
  const workspaceNames = new Map(accounts.map((w) => [w.id, w.name]));
  const filter = parseFilter(params.filter);
  const q = (params.q ?? "").trim();

  const requestedAccount = Number(params.account);

  const query: AdminQuery = {
    section,
    filter,
    q,
    account: Number.isInteger(requestedAccount) ? requestedAccount : null,
  };

  // ?delete=<id> opens the type-the-name confirmation for that workspace.
  const deleteTarget =
    accounts.find((w) => String(w.id) === params.delete) ?? null;

  // ?rotate=<id> does the same for replacing their ingestion key.
  const rotateTarget =
    accounts.find((w) => String(w.id) === params.rotate) ?? null;

  /*
    Team size and recent access for EVERY workspace, not for the selected one.

    The accounts table is interactive now — picking a client is React state, not
    a navigation — so the drawer has to be able to render any of them without
    going back to the server. Two bulk reads rather than a query per row: see
    the header of AccountsBrowser.tsx for why that trade is deliberate and
    where it stops being right.
  */
  const teamSizes =
    section === "accounts"
      ? Object.fromEntries(await agentCountsByWorkspace())
      : {};

  /*
    The Access log pane was removed on 26 Sep 2026 (Jordan: "remove the Access
    log page and everything linked to it"), and with it the four reads that
    only it used — listImpersonationSessions, recentAdminActions and the two
    chain verifications.

    The RECORDING is untouched and must stay: selectWorkspaceAction writes an
    impersonation row before it sets any cookie and refuses entry if that write
    fails, and every operator action still writes to admin_actions. What is
    gone is the screen that read them back.
  */
  // Our own provider allowance, only where it is shown.
  const allowance =
    section === "deliverability" ? await providerAllowance() : null;
  // Imported subscriber lists, on the same pane: they are what puts the
  // shared sending reputation at risk (imports-section.tsx).
  const imports =
    section === "deliverability" ? await recentSubscriberImports() : [];
  const recentAccessByAccount =
    section === "accounts"
      ? Object.fromEntries(await recentAccessByWorkspace(5))
      : {};
  const recentAccess = Object.values(recentAccessByAccount).flat();

  /*
    Which client records were opened during each of those visits.

    One list now rather than two: this concatenated the access pane's sessions
    with the accounts drawer's, on the grounds that the two are never non-empty
    at the same time. The access pane is gone, so only the drawer's remain. See
    lib/impersonation-reads.ts for why an absent session means "none recorded"
    rather than "none happened".
  */
  const reads = await readsForSessions(recentAccess.map((s) => s.id));

  // Two grouped counts, fetched only for the pane that shows them. Unlike the
  // reads above these are aggregates over the two biggest tables in the
  // product, so they are worth not doing on every tab.
  const [transactional, campaignTotals] =
    section === "deliverability"
      ? await Promise.all([
          transactionalDeliveryTotals(),
          campaignDeliveryTotals(),
        ])
      : [null, null];

  /*
   * The environment answers, gathered once.
   *
   * `stripeConfigured` and `stripePriceId` are imported rather than reading
   * STRIPE_SECRET_KEY here, so the console cannot drift from the module that
   * actually decides whether billing works. The other three are read directly
   * because their owners are route handlers, and importing a route into a page
   * to borrow a constant is a worse coupling than naming the variable twice.
   *
   * CAMPAIGN_DELIVERY_MODE is read through lib/deliver's own parser rather
   * than compared to a literal, so the console cannot fall behind the set of
   * live modes — it did not know about "resend" for as long as this line said
   * `=== "ses"`. Anything absent, empty or misspelled is log-only, which is the
   * safe direction: the failure mode of guessing is mailing forty thousand real
   * people.
   */
  const gates: ConsoleGates = {
    stripeConfigured: stripeConfigured(),
    allPricesConfigured: PLANS.every((p) => stripePriceId(p.id) !== null),
    transactionalSending: Boolean(process.env.RESEND_API_KEY),
    transactionalFeedback: Boolean(
      process.env.RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET ??
        process.env.RESEND_WEBHOOK_SIGNING_SECRET,
    ),
    campaignDeliveryLive: isLiveDeliveryMode(deliveryModeFromEnv(process.env)),
    /*
      The feedback channel. It read `SES_SNS_TOPIC_ARN` first until 14 Sep 2026,
      when SES was removed; with Resend the gate is the webhook secret the
      transactional path already verifies. The Resend webhook routes campaign
      bounces and complaints to suppressions (lib/campaign-feedback.ts).
    */
    campaignFeedback: Boolean(
      process.env.RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET ??
        process.env.RESEND_WEBHOOK_SIGNING_SECRET,
    ),
    contactForm: await contactFormState(POSTBOX_CONTACT_KEY),
  };

  const pane = PANE[section];

  return (
    <div className="pba-page">
      <div className="pba-shell">
        <nav className="pba-side">
          <div className="pba-brand">
            <span className="pba-brand-tile">
              <EnvelopeIcon />
            </span>
            <span>
              <span className="pba-brand-name">Postbox</span>
              <span className="pba-brand-sub">Internal admin</span>
            </span>
          </div>

          <div className="pba-divider" />

          <div className="pba-nav">
            <NavRow query={query} to="overview" label="Overview" />
            <NavRow
              query={query}
              to="accounts"
              label="Accounts"
              count={accounts.length}
            />
            <NavRow
              query={query}
              to="requests"
              label="Requests"
              count={pendingRequests > 0 ? pendingRequests : undefined}
            />
            <NavRow
              query={query}
              to="bugs"
              label="Bug reports"
              count={openBugs > 0 ? openBugs : undefined}
            />
            <NavRow query={query} to="billing" label="Billing" />
            <NavRow query={query} to="deliverability" label="Deliverability" />
          </div>

          {/*
            One button, no card. Jordan, 17 Nov 2026: "just 1 button logout
            admin". The "Signed in as" card with the operator's email is
            gone; on a phone this sits at the very bottom of the page
            (admin.css, order on .pba-side-foot), not between the tabs and
            the content.
          */}
          <div className="pba-side-foot">
            <AuditedSignOutButton className="pba-btn pba-logout">
              Log out of admin
            </AuditedSignOutButton>
          </div>
        </nav>

        <div className="pba-main">
          <header className="pba-header">
            <div className="pba-htitles">
              <h1 className="pba-htitle">{pane.title}</h1>
            </div>
            {/*
              The header's actions are gone, both of them.

              The search moved down into the accounts pane, inline with the
              filter tabs, because that is the only thing it has ever filtered —
              sitting up here beside the page title it read as a search of the
              whole console, and it worked by reloading the page on Enter.

              The "New account" button went with it: it scrolled to a form that
              is already on the accounts screen, and from any other section it
              did nothing a person could see. Jordan, 14 Sep 2026 — "New account
              button does not work, so remove that button". The form it pointed
              at is untouched and still at the bottom of the accounts table.
            */}
          </header>

          <div className="pba-body">
            {/*
              The accounts section renders its own <main> AND its own drawer,
              because one piece of React state — the selected row — has to drive
              both, and they are siblings here rather than parent and child. See
              the header of AccountsBrowser.tsx.
            */}
            {section === "accounts" ? (
              <AccountsBrowser
                accounts={accounts}
                teamSizes={teamSizes}
                recentAccess={recentAccessByAccount}
                usage={Object.fromEntries(usage)}
                reads={Object.fromEntries(reads)}
                deleteTarget={deleteTarget}
                rotateTarget={rotateTarget}
                query={query}
                banners={<Banners params={params} />}
              />
            ) : (
            <main className="pba-content" id="main">
              <Banners params={params} />

              {/* The "Postbox admins" card went on 16 Nov 2026: Jordan is the
                  only operator. Admins are still rows in the admins table and
                  the viewer still reads them; there is just no screen for
                  adding or removing one. */}
              {section === "requests" && <RequestsSection requests={requests} />}
              {section === "bugs" && (
                <BugReportsSection open={bugsOpen} fixed={bugsFixed} workspaceNames={workspaceNames} />
              )}
              {section === "overview" && (
                <OverviewSection accounts={accounts} gates={gates} />
              )}
              {section === "billing" && (
                <BillingSection
                  accounts={accounts}
                  usage={usage}
                  gates={gates}
                />
              )}
              {section === "deliverability" && transactional && campaignTotals && allowance && (
                <DeliverabilitySection
                  accounts={accounts}
                  rejections={rejections}
                  drops={drops}
                  transactional={transactional}
                  campaignTotals={campaignTotals}
                  allowance={allowance}
                  gates={gates}
                />
              )}
              {section === "deliverability" && <SubscriberImportsCard imports={imports} />}
            </main>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function NavRow({
  query,
  to,
  label,
  count,
}: {
  query: AdminQuery;
  to: Section;
  label: string;
  count?: number;
}) {
  const active = query.section === to;
  return (
    <Link prefetch={false}
      href={hrefFor(query, { section: to, filter: "all" })}
      className={`pba-navrow${active ? " is-active" : ""}`}
    >
      <span className="pba-navlabel">{label}</span>
      {count !== undefined && <span className="pba-count">{count}</span>}
    </Link>
  );
}

/** Outcome banners from the Server Actions. */
function Banners({
  params,
}: {
  params: {
    error?: string;
    created?: string;
    emailed?: string;
    self?: string;
    deleted?: string;
    removed?: string;
    rotated?: string;
    optin?: string;
    key?: string;
    approved?: string;
    declined?: string;
    paused?: string;
    resumed?: string;
    extended?: string;
    ends?: string;
    comped?: string;
    plan?: string;
    untrialled?: string;
  };
}) {
  const {
    error,
    created,
    emailed,
    self,
    deleted,
    removed,
    rotated,
    key,
    optin,
    approved,
    declined,
    paused,
    resumed,
    extended,
    ends,
    comped,
    plan,
    untrialled,
  } = params;
  return (
    <>
      {error && <div className="pba-banner pba-banner-err">{error}</div>}
      {/*
        Not "ok" styling, for the rotation's reason below: the pause worked,
        and a client is now unable to answer their customers until somebody
        lifts it. It is a success that still needs reading.
      */}
      {paused && (
        <div className="pba-banner pba-banner-err">
          Sending is paused for <b>{paused}</b>. Nothing they write leaves
          Postbox until you resume it; their inbox is still receiving, and they
          see a notice telling them to contact us.
        </div>
      )}
      {resumed && (
        <div className="pba-banner pba-banner-ok">
          <b>{resumed}</b> can send again.
        </div>
      )}
      {extended && (
        <div className="pba-banner pba-banner-ok">
          <b>{extended}</b>&rsquo;s trial now ends {ends ?? "later"}.
        </div>
      )}
      {comped && (
        <div className="pba-banner pba-banner-ok">
          <b>{comped}</b> is on {plan ?? "a paid plan"}, free, with nothing to pay.
        </div>
      )}
      {untrialled && (
        <div className="pba-banner pba-banner-ok">
          <b>{untrialled}</b> is back on the trial. If it has already ended, extend
          it to give them time.
        </div>
      )}
      {approved && (
        <div className="pba-banner pba-banner-ok">
          {emailed === "1" ? (
            <>
              <b>{approved}</b> is ready, and we&rsquo;ve emailed them to say
              so. Their next sign-in opens their inbox.
            </>
          ) : (
            <>
              <b>{approved}</b> is ready, but the email telling them couldn&rsquo;t
              be sent. Their next sign-in opens their inbox; let them know.
            </>
          )}
        </div>
      )}
      {declined && (
        <div className="pba-banner pba-banner-ok">
          The request from <b>{declined}</b> was declined. They weren&rsquo;t
          emailed; their page now says it wasn&rsquo;t approved.
        </div>
      )}
      {deleted && (
        <div className="pba-banner pba-banner-ok">
          <b>{deleted}</b> and all of its data has been permanently deleted.
        </div>
      )}
      {removed && (
        <div className="pba-banner pba-banner-ok">
          <b>{removed}</b> is no longer an admin.
        </div>
      )}
      {optin && (
        <div className="pba-banner pba-banner-ok">
          {optin === "double" ? (
            <>
              Newsletter signups now need a confirmation link. Addresses already
              on the list are unaffected.
            </>
          ) : (
            <>
              Newsletter signups now subscribe immediately, with the welcome
              email going out straight away.
            </>
          )}
        </div>
      )}
      {/*
        Not "ok" styling. The rotation succeeded, but the client's site is
        broken until somebody acts on this banner, so it is the one message in
        this console that reports a success and still needs reading. The key is
        here because whoever does the re-install needs it, and it is a public
        ingestion key — it is about to live in a public web page.
      */}
      {rotated && (
        <div className="pba-banner pba-banner-err">
          <b>{rotated}</b> has a new ingestion key{key ? <>: <b>{key}</b></> : null}.
          Their contact form and newsletter signup are not reaching Postbox until
          each form on their website is given the new address from their Setup
          steps page. Tell them now.
        </div>
      )}
      {created && (
        <div className="pba-banner pba-banner-ok">
          {self === "1" ? (
            <>
              <b>{created}</b> is ready and it&rsquo;s yours. Open it from the
              accounts list to work in it; no invitation was sent.
            </>
          ) : emailed === "1" ? (
            <>
              <b>{created}</b> is ready — we&rsquo;ve emailed the client an
              invitation to sign up.
            </>
          ) : (
            <>
              <b>{created}</b> is ready, but the invite email couldn&rsquo;t be
              sent, so the client can&rsquo;t join yet: signing up only claims
              the workspace through the link in that email. Press Resend
              invite on the account to try again.
            </>
          )}
        </div>
      )}
    </>
  );
}
