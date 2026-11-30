import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import type { ImpersonationSessionRow } from "../lib/impersonation";
import type { WorkspaceSummary } from "../lib/data";
import type { ImpersonationReadRow } from "../lib/impersonation-reads";
import type { WorkspaceUsage } from "../app/(admin)/admin/queries";
import type { ConsoleGates } from "../app/(admin)/admin/sections";
import AccountsBrowser from "../app/(admin)/admin/AccountsBrowser";
import { AccountDetails } from "../app/(admin)/admin/account-panels";
import SheetGrip from "../components/mail/SheetGrip";
import type { ProviderAllowance } from "../app/(admin)/admin/queries";
import { quotaState } from "../lib/email-quota";
import type { AdminQuery } from "../app/(admin)/admin/ui";
import type { IngestionFailureRow } from "../lib/ingestion-log";
import type { FeedbackDropRow } from "../lib/feedback-log";
import type { TransactionalTotals, CampaignTotals } from "../app/(admin)/admin/queries";
import {
  BillingSection,
  DeliverabilitySection,
  OverviewSection,
} from "../app/(admin)/admin/sections";
import { RequestsSection } from "../app/(admin)/admin/requests-section";
import type { AccessRequest, BugReport } from "../db/schema";
import { BugReportsSection } from "../app/(admin)/admin/bug-reports-section";
import { SubscriberImportsCard } from "../app/(admin)/admin/imports-section";
import type { SubscriberImportRow } from "../lib/subscriber-import-store";

/**
 * Every pane of the admin console renders.
 *
 * ── THE CONSOLE IS THE ONE SCREEN NOBODY CAN JUST OPEN ──
 * It sits behind requireAdmin(), so looking at it needs a real super-admin
 * login, and that is exactly why things have rotted here unseen: two
 * diagnostic tables shipped as single-column stacks because `.pba-row` had no
 * grid-template, and neither had ever been viewed in a browser. Nothing in the
 * suite rendered these components at all.
 *
 * Every section is a pure component over props, so they can be rendered here
 * with fixtures — no database, no auth. A section that throws on a null owner
 * or an unended session now fails in CI instead of on the operator's screen
 * during the incident that made them open the console.
 *
 * ── IT ALSO BUILDS THE MOBILE HARNESS ──
 * Set ADMIN_HARNESS_OUT to a directory and it writes each pane as a standalone
 * page, dressed in the real stylesheets and carrying the probes in
 * ./audit-probes.js. Point a browser at it to audit the console at any
 * width without an account:
 *
 *   ADMIN_HARNESS_OUT=$PWD/public/_ah npx vitest run tests/admin-sections-render
 *
 * then open /_ah/overview.html and call __selftest(), __overflow(),
 * __contrast() and __targets(). Unset, it writes nothing and CI just checks
 * that the panes render.
 */

const OUT = process.env.ADMIN_HARNESS_OUT;

const query = { section: "accounts", filter: "all", q: "", account: null } satisfies AdminQuery;

const now = new Date("2026-09-06T11:20:00Z");
const ago = (h: number) => new Date(now.getTime() - h * 3600_000);

const sessions = [
  {
    id: 1,
    adminEmail: "jordangrieve.dev@gmail.com",
    adminId: 1,
    adminClerkUserId: "user_2abcdefghijklmnopqrstuvwx",
    workspaceId: 3,
    workspaceName: "Open Door Bakery",
    startedAt: ago(2),
    lastSeenAt: ago(1),
    endedAt: null,
    endedReason: null,
    reason: "Customer reported a reply that never arrived — checking delivery",
    chainPrevHash: "0000000000000000000000000000000000000000000000000000000000000000",
    chainHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
    workspaceDeleted: false,
    adminDeleted: false,
  },
  {
    id: 2,
    adminEmail: "someone.with.a.long.address@postbox.help",
    // The ids stay SET. They are frozen snapshots since 11 Sep 2026 — the
    // foreign keys that used to null them were rewriting columns the hash
    // chain seals (db/schema.ts). Whether the rows they point at still exist
    // is a separate question, and these two flags are its answer.
    adminId: 7,
    adminClerkUserId: null,
    workspaceId: 9,
    workspaceName: "Riverside Framing",
    startedAt: ago(50),
    lastSeenAt: ago(50),
    endedAt: ago(49),
    endedReason: "signed_out",
    reason: null,
    chainPrevHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
    chainHash: "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1",
    workspaceDeleted: true,
    adminDeleted: true,
  },
] satisfies ImpersonationSessionRow[];

/**
 * Our own provider allowance, set just over the warning line.
 *
 * Deliberately not a comfortable number. At 10 of 3,000 the meter renders its
 * calm state and the harness proves nothing about the two that matter; 84 of
 * 100 is past WARN_AT, so the warning styling is what gets measured and
 * contrast-checked. A fixture that only ever shows the happy path is how an
 * unreadable warning ships.
 */
const allowance = {
  planName: "Resend Free",
  today: quotaState(84, 100),
  todayKnown: true,
  month: quotaState(412, 3_000),
} satisfies ProviderAllowance;

const reads = new Map([
  [
    1,
    [
      { ticketId: 41, count: 3, firstAt: ago(2), lastAt: ago(1) },
      { ticketId: 44, count: 1, firstAt: ago(2), lastAt: ago(2) },
    ],
  ],
]) satisfies Map<number, ImpersonationReadRow[]>;

const workspace = (over: Partial<WorkspaceSummary> = {}): WorkspaceSummary =>
  ({
    id: 3,
    name: "Open Door Bakery",
    apiKey: "cli_abc123",
    inboundEmail: "bakery@inbound.postbox.help",
    sendingEmail: "hello@opendoorbakery.co.uk",
    accent: "terracotta",
    legalName: "Open Door Bakery Ltd",
    postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
    // Both missing before the casts came off, so every pane that reads them
    // was rendering undefined.
    brandAccentHex: null,
    brandSignOff: null,
    plan: "starter",
    stripeCustomerId: "cus_abc",
    stripeSubscriptionId: "sub_abc",
    subscriptionStatus: "active",
    currentPeriodEnd: ago(-400),
    // Single opt-in, the platform default. The console can put a workspace
    // back on confirmation; see the drawer.
    requireSignupConfirmation: false,
    sendingPausedAt: null,
    sendingPausedReason: null,
    trialStartedAt: ago(2000),
    createdAt: ago(2000),
    openCount: 3,
    totalCount: 24,
    ownerEmail: "hello@opendoorbakery.co.uk",
    pending: false,
    inviteExpired: false,
    memberCount: 1,
    firstTicketAt: ago(1800),
    lastTicketAt: ago(30),
    ...over,
  }) satisfies WorkspaceSummary;

const accounts = [
  workspace({}),
  // The awkward one: a long name, no owner yet, nothing ever received.
  workspace({
    id: 4,
    name: "Riverside Framing & Restoration Company",
    ownerEmail: "INVITE_pending@riverside-framing-and-restoration.co.uk",
    pending: true,
    memberCount: 0,
    plan: "trial",
    subscriptionStatus: null,
    openCount: 0,
    totalCount: 0,
    firstTicketAt: null,
    lastTicketAt: null,
  }),
] satisfies WorkspaceSummary[];

const usage = new Map([
  [3, { subscribers: 118, ticketsSinceTrialStart: 24 }],
  [4, { subscribers: 0, ticketsSinceTrialStart: 0 }],
]) satisfies Map<number, WorkspaceUsage>;

const gates = {
  stripeConfigured: true,
  allPricesConfigured: true,
  transactionalSending: true,
  transactionalFeedback: false,
  campaignDeliveryLive: false,
  campaignFeedback: false,
  contactForm: "unset",
} satisfies ConsoleGates;

/**
 * A harness page for one console pane.
 *
 * ── `?theme=` DOES NOTHING HERE, AND THAT IS CORRECT ──
 * The other harnesses read the query string and stamp data-theme on <html>,
 * because the screens they render follow the workspace's theme. The console
 * does not: app/(admin)/layout.tsx pins `data-theme="dark"` on .pba-root
 * whatever the workspace is on, and this reproduces that faithfully.
 *
 * Worth stating because a sweep of these pages at ?theme=light and
 * ?theme=dark returns identical results, which reads like two themes checked
 * and is one theme measured twice. It nearly went into a report that way on
 * 11 Sep 2026.
 */
function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="./globals.css">
<link rel="stylesheet" href="./admin.css">
<link rel="stylesheet" href="./console.css">

</head><body><div class="pba-root" data-theme="dark">${body}</div>
<script src="./audit.js"></script></body></html>`;
}

/** The console shell from app/(admin)/admin/page.tsx, around a pane. */
function shell(pane: string) {
  return `<div class="pba-page"><div class="pba-shell">
  <nav class="pba-side">
    <div class="pba-brand"><span class="pba-brand-tile"></span>
      <span><span class="pba-brand-name">Postbox</span><span class="pba-brand-sub">Internal admin</span></span></div>
    <div class="pba-divider"></div>
    <div class="pba-nav">
      <a class="pba-navrow is-active"><span class="pba-navlabel">Overview</span></a>
      <a class="pba-navrow"><span class="pba-navlabel">Accounts</span></a>
      <a class="pba-navrow"><span class="pba-navlabel">Access log</span></a>
      <a class="pba-navrow"><span class="pba-navlabel">Billing</span></a>
      <a class="pba-navrow"><span class="pba-navlabel">Deliverability</span></a>
    </div>
    <div class="pba-side-foot">
      <button type="button" class="pba-btn pba-logout">Log out of admin</button></div>
  </nav>
  <div class="pba-main">
    <header class="pba-header">
      <div class="pba-htitles"><h1 class="pba-htitle">Operator access</h1></div>
      <div class="pba-hactions">
        <form class="pba-search"><input type="search" placeholder="Search accounts…" aria-label="Search accounts"></form>
        <a class="pba-btn pba-btn-primary">New account</a>
      </div>
    </header>
    <div class="pba-body"><main class="pba-content">${pane}</main></div>
  </div>
</div></div>`;
}

const panes: Record<string, React.ReactElement> = {
      accounts: (
        <AccountsBrowser
          accounts={accounts}
          teamSizes={{ 3: 2 }}
          recentAccess={{ 3: sessions }}
          usage={Object.fromEntries(usage)}
          reads={Object.fromEntries(reads)}
          deleteTarget={null}
          rotateTarget={null}
          query={query}
          banners={null}
        />
      ),
      /*
        ── THE OPEN STATES, WHICH NOTHING RENDERED ──
        Every fixture above is a screen at rest. The confirmation panel and the
        account drawer only exist once somebody has clicked something, so they
        had never been rendered, measured or contrast-checked — and they are
        where the most consequential controls in the console live. The delete
        confirmation is the one that destroys a workspace.
      */
      "accounts-deleting": (
        <AccountsBrowser
          accounts={accounts}
          teamSizes={{ 3: 2 }}
          recentAccess={{ 3: sessions }}
          usage={Object.fromEntries(usage)}
          reads={Object.fromEntries(reads)}
          deleteTarget={accounts[0]!}
          rotateTarget={null}
          query={query}
          banners={null}
        />
      ),
      /*
        The other type-the-name confirmation. It is a separate surface rather
        than a variant of the one above because the two are never shown
        together and their warnings say opposite things — one destroys data we
        hold, the other breaks a website we do not.
      */
      "accounts-rotating": (
        <AccountsBrowser
          accounts={accounts}
          teamSizes={{ 3: 2 }}
          recentAccess={{ 3: sessions }}
          usage={Object.fromEntries(usage)}
          reads={Object.fromEntries(reads)}
          deleteTarget={null}
          rotateTarget={accounts[0]!}
          query={query}
          banners={null}
        />
      ),
      /*
        The account details modal, open. In the product it is a <dialog>
        opened with showModal() on a click, which static markup cannot do, so
        this renders the same markup AccountsBrowser does inside a dialog that
        is already open. The positioning is the browser's (non-modal "open"
        places it in the flow); the content, sizes and colours are the real
        ones, which is what the probes measure.
      */
      details: (
        <dialog
          open
          className="pb-modal pba-account-modal"
          data-size="md"
          aria-labelledby="pba-modal-title"
        >
          <SheetGrip
            onClose={() => {}}
            onOffset={() => {}}
            label="Drag down to close account details"
            className="pb-sheet-grip"
          />
          <div className="pb-modal-inner">
            <div className="pb-modal-head">
              <h2 id="pba-modal-title" className="pb-modal-title">
                {accounts[0]!.name}
              </h2>
              <button
                type="button"
                className="pb-modal-close"
                aria-label="Close account details"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
            <AccountDetails
              account={accounts[0]!}
              teamSize={2}
              query={query}
              recentAccess={sessions}
              reads={reads}
              usage={usage.get(3)!}
            />
          </div>
        </dialog>
      ),
      // Two requests: one with a note (long, with a line break and a URL, the
      // shapes that widen a card) and one without.
      requests: (
        <RequestsSection
          requests={
            [
              {
                id: 7,
                clerkUserId: "user_a",
                email: "owner@opendoorbakery.co.uk",
                businessName: "Open Door Bakery",
                message:
                  "We get about ten emails a day through the website.\nOur current form is at https://opendoorbakery.co.uk/contact-us-for-orders-and-enquiries",
                status: "pending",
                createdAt: ago(30),
                decidedAt: null,
                decidedByAdminId: null,
                workspaceId: null,
              },
              {
                id: 8,
                clerkUserId: "user_b",
                email: "hello@amoria.example",
                businessName: "AMORIA",
                message: null,
                status: "pending",
                createdAt: ago(2),
                decidedAt: null,
                decidedByAdminId: null,
                workspaceId: null,
              },
            ] satisfies AccessRequest[]
          }
        />
      ),
      overview: <OverviewSection accounts={accounts} gates={gates} />,
      billing: <BillingSection accounts={accounts} usage={usage} gates={gates} />,
      deliverability: (
        <DeliverabilitySection
          accounts={accounts}
          allowance={allowance}
          rejections={
            [
              {
                reason: "invalid_key",
                keyPrefix: "cli_9f2",
                workspaceId: null,
                count: 4182,
                firstSeenAt: ago(1000),
                lastSeenAt: ago(3),
              },
            ] satisfies IngestionFailureRow[]
          }
          drops={
            [
              {
                reason: "unmapped_message_id",
                eventType: "Bounce",
                lastMessageId: "0100019a2b3c4d5e-abcdef01-2345-6789-abcd-ef0123456789-000000",
                count: 2,
                firstSeenAt: ago(40),
                lastSeenAt: ago(9),
              },
            ] satisfies FeedbackDropRow[]
          }
          transactional={
            {
              byStatus: { queued: 2, sent: 9, delivered: 118, bounced: 1, failed: 1 },
              unrecorded: 40,
              total: 171,
            } satisfies TransactionalTotals
          }
          campaignTotals={
            {
              recipients: { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 },
              campaigns: { draft: 1, scheduled: 0, sending: 0, sent: 0, failed: 0, imported: 0 },
            } satisfies CampaignTotals
          }
          gates={gates}
        />
      ),
      // The card under Deliverability. Its own entry so the browser harness
      // writes it and the every-pane check renders it.
      imports: (
        <SubscriberImportsCard
          imports={
            [
              {
                id: 1,
                workspaceId: 42,
                workspaceName: "Open Door Bakery",
                actorEmail: "owner@opendoorbakery.co.uk",
                byOperator: false,
                fileName: "subscribed_members_export_2a9f.csv",
                sourceTool: "mailchimp",
                sourceDetail: null,
                rowsInFile: 1240,
                newCount: 1184,
                importedCount: 1184,
                skipped: 56,
                createdAt: ago(30),
                completedAt: ago(30),
                failedAt: null,
                failureReason: null,
              },
            ] satisfies SubscriberImportRow[]
          }
        />
      ),
};

describe("the Overview pane, with a workspace's sending paused", () => {
  it("lists it in an alarm card with when and why, and says nothing when none is", () => {
    const paused = workspace({
      id: 9,
      name: "Scripted Signups Ltd",
      sendingPausedAt: new Date("2026-11-27T10:15:00Z"),
      sendingPausedReason: "Signup endpoint fed a bought list",
    });
    const html = renderToStaticMarkup(
      <OverviewSection accounts={[...accounts, paused]} gates={gates} />,
    );
    expect(html).toContain("Sending paused for 1 workspace");
    expect(html).toContain("Scripted Signups Ltd");
    expect(html).toContain("Signup endpoint fed a bought list");

    const calm = renderToStaticMarkup(panes.overview);
    expect(calm).not.toContain("Sending paused");
  });
});

describe("the Requests pane", () => {
  // Short on purpose, so it is checked here rather than against the
  // every-pane 400-character floor below.
  it("says plainly when nothing is waiting", () => {
    const html = renderToStaticMarkup(<RequestsSection requests={[]} />);
    expect(html).toContain("No requests waiting");
    expect(html).not.toContain("Approve");
  });

  it("names each request's Approve and Decline, and shows the note as text", () => {
    const html = renderToStaticMarkup(panes.requests);
    expect(html.match(/>Approve</g)).toHaveLength(2);
    expect(html).toContain('aria-label="Decline the request from owner@opendoorbakery.co.uk"');
    expect(html).toContain('aria-label="Workspace name for hello@amoria.example"');
    expect(html).toContain("We get about ten emails a day");
  });
});

describe("the Bug reports pane", () => {
  const report = (over: Partial<BugReport>) =>
    ({
      id: 1,
      workspaceId: 42,
      reporterClerkId: "user_1",
      reporterEmail: "owner@opendoorbakery.co.uk",
      message: "The Send button did nothing\n<script>alert(1)</script>",
      page: "/tickets/9",
      userAgent: "Mozilla/5.0 (iPhone)",
      status: "open",
      createdAt: new Date("2026-11-22T21:00:00Z"),
      resolvedAt: null,
      resolvedByAdminId: null,
      ...over,
    }) satisfies BugReport;

  it("says plainly when nothing is open", () => {
    const html = renderToStaticMarkup(
      <BugReportsSection open={[]} fixed={[]} workspaceNames={new Map()} />,
    );
    expect(html).toContain("No open bug reports");
    expect(html).not.toContain("Mark fixed");
  });

  it("shows whose it is, where, and the message as text, with Mark fixed", () => {
    const html = renderToStaticMarkup(
      <BugReportsSection
        open={[report({})]}
        fixed={[report({ id: 2, status: "fixed", workspaceId: null })]}
        workspaceNames={new Map([[42, "Open Door Bakery"]])}
      />,
    );
    expect(html).toContain("Open Door Bakery");
    expect(html).toContain("on /tickets/9");
    expect(html).toContain("&lt;script&gt;");
    // React adds a <script> of its own for form replay; the client's must not.
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain('aria-label="Mark the report from owner@opendoorbakery.co.uk fixed"');
    expect(html).toContain("Recently fixed");
    expect(html).toContain("no workspace");
    expect(html).toContain(">Reopen<");
  });
});

describe("the Imported lists card (Deliverability)", () => {
  const row = (over: Partial<SubscriberImportRow>) =>
    ({
      id: 1,
      workspaceId: 42,
      workspaceName: "Open Door Bakery",
      actorEmail: "owner@opendoorbakery.co.uk",
      byOperator: false,
      fileName: "subscribed_members_export_2a9f.csv",
      sourceTool: "mailchimp",
      sourceDetail: null,
      rowsInFile: 1240,
      newCount: 1184,
      importedCount: 1184,
      skipped: 56,
      createdAt: new Date("2026-11-27T10:31:00Z"),
      completedAt: new Date("2026-11-27T10:31:04Z"),
      failedAt: null,
      failureReason: null,
      ...over,
    }) satisfies SubscriberImportRow;

  it("says when a count check stopped an import, and why", () => {
    const html = renderToStaticMarkup(
      <SubscriberImportsCard
        imports={[
          row({
            importedCount: 0,
            completedAt: null,
            failedAt: new Date("2026-11-30T09:00:00Z"),
            failureReason: "staging: counted 99 held for 100 approved",
          }),
        ]}
      />,
    );
    expect(html).toContain("None: stopped by the count check (staging: counted 99 held for 100 approved)");
    expect(html).not.toContain("did not finish");
  });

  it("says plainly when nothing has been imported", () => {
    const html = renderToStaticMarkup(<SubscriberImportsCard imports={[]} />);
    expect(html).toContain("Imported lists");
    expect(html).toContain("No lists imported yet.");
  });

  it("shows when, whose, how many, and who vouched for it", () => {
    const html = renderToStaticMarkup(
      <SubscriberImportsCard
        imports={[
          row({}),
          row({
            id: 2,
            workspaceName: null,
            sourceTool: "other",
            sourceDetail: "A paper sign-up sheet",
            byOperator: true,
            actorEmail: "ops@postbox.example",
            importedCount: 400,
            completedAt: null,
          }),
        ]}
      />,
    );
    expect(html).toContain("27 Nov 2026, 10:31 UTC");
    expect(html).toContain("Open Door Bakery");
    expect(html).toContain("Mailchimp, subscribed_members_export_2a9f.csv, by owner@opendoorbakery.co.uk");
    expect(html).toContain("#42");
    expect(html).toContain("400 of 1,184, did not finish");
    expect(html).toContain("A paper sign-up sheet");
    expect(html).toContain("(Postbox)");
  });
});

describe("every admin pane renders", () => {
  const rendered: Record<string, string> = {};

  for (const [name, node] of Object.entries(panes)) {
    it(name, () => {
      // Deliberately NOT wrapped in a try/catch. A pane that throws must fail
      // the test with its own stack, not be swallowed into a placeholder.
      const html = renderToStaticMarkup(node);
      rendered[name] = html;
      // Rendering "" would satisfy "did not throw" and prove nothing.
      expect(html.length, `${name} rendered nothing`).toBeGreaterThan(400);
      expect(html, `${name} lost its wrapper`).toContain("pba-");
    });
  }

  it("writes the browser harness when asked", () => {
    if (!OUT) return; // CI: rendering above is the whole check
    mkdirSync(OUT, { recursive: true });

    // The real stylesheets, beside the markup, so the harness is dressed in
    // exactly what ships rather than in a copy that has drifted.
    for (const src of [
      "app/globals.css",
      "app/admin.css",
      "app/(admin)/admin/console.css",

    ]) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(
      join(process.cwd(), "tests/audit-probes.js"),
      join(OUT, "audit.js"),
    );

    for (const [name, node] of Object.entries(panes)) {
      writeFileSync(
        join(OUT, `${name}.html`),
        page(name, shell(renderToStaticMarkup(node))),
        "utf8",
      );
    }
  });
});
