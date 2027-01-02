import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/*
  ── THE CONSOLE PAGE ITSELF, NOT A DRAWING OF IT ──
  Until 2 Dec 2026 this file wrapped each pane in a hand-written copy of the
  console shell. The copy had drifted from app/(admin)/admin/page.tsx: its nav
  links had no href (so __targets and __names skipped all five), it still
  drew the "New account" header button removed on 14 Sep, and it put the
  accounts pane inside a <main> of its own when AccountsBrowser renders
  <main id="main"> itself, so every accounts sweep measured two mains.

  The page is an async server component that reads its own data, the
  /subscribers shape (AGENTS.md): await it, and stand in for the DATA LAYER
  only. Its nav, header, section switch and the props it hands each pane are
  then the real ones, and cannot drift from the route again.
*/
const h = vi.hoisted(() => ({
  listWorkspaceSummaries: vi.fn(),
  recentIngestionFailures: vi.fn(),
  recentFeedbackDrops: vi.fn(),
  listWorkspaceUsage: vi.fn(),
  countPendingAccessRequests: vi.fn(),
  listPendingAccessRequests: vi.fn(),
  countOpenBugReports: vi.fn(),
  listOpenBugReports: vi.fn(),
  listRecentlyFixedBugReports: vi.fn(),
  agentCountsByWorkspace: vi.fn(),
  providerAllowance: vi.fn(),
  recentSubscriberImports: vi.fn(),
  recentAccessByWorkspace: vi.fn(),
  readsForSessions: vi.fn(),
  transactionalDeliveryTotals: vi.fn(),
  campaignDeliveryTotals: vi.fn(),
  contactFormState: vi.fn(),
  stripeConfigured: vi.fn(),
  stripePriceId: vi.fn(),
  resolveViewer: vi.fn(),
}));

vi.mock("@/lib/viewer", () => ({
  requireAdmin: async () => "operator@postbox.help",
  resolveViewer: h.resolveViewer,
}));
// The sign-out button asks Clerk for signOut, and there is no provider here.
vi.mock("@clerk/nextjs", async () => ({
  ...(await vi.importActual<typeof import("@clerk/nextjs")>("@clerk/nextjs")),
  useClerk: () => ({ signOut: async () => {} }),
}));
vi.mock("@/lib/data", async () => ({
  ...(await vi.importActual<typeof import("@/lib/data")>("@/lib/data")),
  listWorkspaceSummaries: h.listWorkspaceSummaries,
}));
vi.mock("@/lib/ingestion-log", async () => ({
  ...(await vi.importActual<typeof import("@/lib/ingestion-log")>("@/lib/ingestion-log")),
  recentIngestionFailures: h.recentIngestionFailures,
}));
vi.mock("@/lib/feedback-log", async () => ({
  ...(await vi.importActual<typeof import("@/lib/feedback-log")>("@/lib/feedback-log")),
  recentFeedbackDrops: h.recentFeedbackDrops,
}));
vi.mock("@/lib/access-requests", async () => ({
  ...(await vi.importActual<typeof import("@/lib/access-requests")>("@/lib/access-requests")),
  countPendingAccessRequests: h.countPendingAccessRequests,
  listPendingAccessRequests: h.listPendingAccessRequests,
}));
vi.mock("@/lib/bug-reports", async () => ({
  ...(await vi.importActual<typeof import("@/lib/bug-reports")>("@/lib/bug-reports")),
  countOpenBugReports: h.countOpenBugReports,
  listOpenBugReports: h.listOpenBugReports,
  listRecentlyFixedBugReports: h.listRecentlyFixedBugReports,
}));
vi.mock("@/lib/subscriber-import-store", async () => ({
  ...(await vi.importActual<typeof import("@/lib/subscriber-import-store")>("@/lib/subscriber-import-store")),
  recentSubscriberImports: h.recentSubscriberImports,
}));
vi.mock("@/lib/impersonation", async () => ({
  ...(await vi.importActual<typeof import("@/lib/impersonation")>("@/lib/impersonation")),
  recentAccessByWorkspace: h.recentAccessByWorkspace,
}));
vi.mock("@/lib/impersonation-reads", async () => ({
  ...(await vi.importActual<typeof import("@/lib/impersonation-reads")>("@/lib/impersonation-reads")),
  readsForSessions: h.readsForSessions,
}));
vi.mock("@/lib/forms", async () => ({
  ...(await vi.importActual<typeof import("@/lib/forms")>("@/lib/forms")),
  contactFormState: h.contactFormState,
}));
vi.mock("@/lib/stripe", async () => ({
  ...(await vi.importActual<typeof import("@/lib/stripe")>("@/lib/stripe")),
  stripeConfigured: h.stripeConfigured,
  stripePriceId: h.stripePriceId,
}));
vi.mock("../app/(admin)/admin/queries", async () => ({
  ...(await vi.importActual<typeof import("../app/(admin)/admin/queries")>("../app/(admin)/admin/queries")),
  listWorkspaceUsage: h.listWorkspaceUsage,
  agentCountsByWorkspace: h.agentCountsByWorkspace,
  providerAllowance: h.providerAllowance,
  transactionalDeliveryTotals: h.transactionalDeliveryTotals,
  campaignDeliveryTotals: h.campaignDeliveryTotals,
}));

import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import type { ImpersonationSessionRow } from "../lib/impersonation";
import type { WorkspaceSummary } from "../lib/data";
import type { ImpersonationReadRow } from "../lib/impersonation-reads";
import type { WorkspaceUsage } from "../app/(admin)/admin/queries";
import type { ConsoleGates } from "../app/(admin)/admin/sections";
import AdminHomePage from "../app/(admin)/admin/page";
import { AccountDetails } from "../app/(admin)/admin/account-panels";
import Modal from "../components/Modal";
import type { Viewer } from "../lib/viewer";
import type { ProviderAllowance } from "../app/(admin)/admin/queries";
import { quotaState } from "../lib/email-quota";
import type { AdminQuery } from "../app/(admin)/admin/ui";
import type { IngestionFailureRow } from "../lib/ingestion-log";
import type { FeedbackDropRow } from "../lib/feedback-log";
import type { TransactionalTotals, CampaignTotals } from "../app/(admin)/admin/queries";
import { OverviewSection } from "../app/(admin)/admin/sections";
import { RequestsSection } from "../app/(admin)/admin/requests-section";
import type { AccessRequest, BugReport } from "../db/schema";
import { BugReportsSection } from "../app/(admin)/admin/bug-reports-section";
import { SubscriberImportsCard } from "../app/(admin)/admin/imports-section";
import type { SubscriberImportRow } from "../lib/subscriber-import-store";
import type { contactFormState } from "../lib/forms";
import type { stripeConfigured, stripePriceId } from "../lib/stripe";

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
 * The page renders here from fixtures, no database and no auth. A section
 * that throws on a null owner or an unended session now fails in CI instead
 * of on the operator's screen during the incident that made them open the
 * console.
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

// What the page builds from an empty query string, so the details modal
// below is handed the same query AccountsBrowser would hand it.
const query = { section: "accounts", filter: "all", q: "", account: null } satisfies AdminQuery;

const now = new Date("2026-09-06T11:20:00Z");
const ago = (h: number) => new Date(now.getTime() - h * 3600_000);

const sessions = [
  {
    id: 1,
    adminEmail: "operator@postbox.help",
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
    senderEmail: null,
    accent: "terracotta",
    legalName: "Open Door Bakery Ltd",
    postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
    // Both missing before the casts came off, so every pane that reads them
    // was rendering undefined.
    brandAccentHex: null,
    brandSignOff: null,
    brandLogo: null,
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
    setupAskedAt: null,
    siteBuilder: null,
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

const teamSizes = new Map([[3, 2]]) satisfies Map<number, number>;

/*
  What the page's gates come out as, given the environment pinned in
  beforeAll below. The Overview test renders the section on its own with
  these, and the page renders with the same answers, so the two agree.
*/
const gates = {
  stripeConfigured: true,
  allPricesConfigured: true,
  transactionalSending: true,
  transactionalFeedback: false,
  campaignDeliveryLive: false,
  campaignFeedback: false,
  contactForm: "unset",
} satisfies ConsoleGates;

// Two requests: one with a note (long, with a line break and a URL, the
// shapes that widen a card) and one without.
const requests = [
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
    email: "hello@willow.example",
    businessName: "WILLOW",
    message: null,
    status: "pending",
    createdAt: ago(2),
    decidedAt: null,
    decidedByAdminId: null,
    workspaceId: null,
  },
] satisfies AccessRequest[];

const report = (over: Partial<BugReport>) =>
  ({
    id: 1,
    workspaceId: 3,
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

const imports = [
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
] satisfies SubscriberImportRow[];

/*
  The data layer, answered from the fixtures. Every value says what it is
  standing in for: a bare vi.fn() takes `any`, which is the same blind spot
  as a cast (AGENTS.md, "Never cast a fixture").
*/
h.resolveViewer.mockResolvedValue({
  isAdmin: true,
  email: "operator@postbox.help",
  workspace: null,
  impersonation: null,
} satisfies Viewer);
h.listWorkspaceSummaries.mockResolvedValue(accounts satisfies WorkspaceSummary[]);
h.recentIngestionFailures.mockResolvedValue([
  {
    reason: "invalid_key",
    keyPrefix: "cli_9f2",
    workspaceId: null,
    count: 4182,
    firstSeenAt: ago(1000),
    lastSeenAt: ago(3),
  },
] satisfies IngestionFailureRow[]);
h.recentFeedbackDrops.mockResolvedValue([
  {
    reason: "unmapped_message_id",
    eventType: "Bounce",
    lastMessageId: "0100019a2b3c4d5e-abcdef01-2345-6789-abcd-ef0123456789-000000",
    count: 2,
    firstSeenAt: ago(40),
    lastSeenAt: ago(9),
  },
] satisfies FeedbackDropRow[]);
h.listWorkspaceUsage.mockResolvedValue(usage satisfies Map<number, WorkspaceUsage>);
h.countPendingAccessRequests.mockResolvedValue(requests.length satisfies number);
h.listPendingAccessRequests.mockResolvedValue(requests satisfies AccessRequest[]);
h.countOpenBugReports.mockResolvedValue(1 satisfies number);
h.listOpenBugReports.mockResolvedValue([report({})] satisfies BugReport[]);
h.listRecentlyFixedBugReports.mockResolvedValue([
  report({ id: 2, status: "fixed", workspaceId: null, resolvedAt: new Date("2026-11-23T09:00:00Z") }),
] satisfies BugReport[]);
h.agentCountsByWorkspace.mockResolvedValue(teamSizes satisfies Map<number, number>);
h.providerAllowance.mockResolvedValue(allowance satisfies ProviderAllowance);
h.recentSubscriberImports.mockResolvedValue(imports satisfies SubscriberImportRow[]);
h.recentAccessByWorkspace.mockResolvedValue(
  new Map([[3, sessions]]) satisfies Map<number, ImpersonationSessionRow[]>,
);
h.readsForSessions.mockResolvedValue(reads satisfies Map<number, ImpersonationReadRow[]>);
h.transactionalDeliveryTotals.mockResolvedValue({
  byStatus: { queued: 2, sent: 9, delivered: 118, bounced: 1, failed: 1 },
  unrecorded: 40,
  total: 171,
} satisfies TransactionalTotals);
h.campaignDeliveryTotals.mockResolvedValue({
  recipients: { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 },
  campaigns: { draft: 1, scheduled: 0, sending: 0, sent: 0, failed: 0, imported: 0 },
} satisfies CampaignTotals);
h.contactFormState.mockResolvedValue(gates.contactForm satisfies Awaited<ReturnType<typeof contactFormState>>);
h.stripeConfigured.mockReturnValue(gates.stripeConfigured satisfies ReturnType<typeof stripeConfigured>);
h.stripePriceId.mockReturnValue("price_harness_fixture" satisfies ReturnType<typeof stripePriceId>);

/*
  The gates the page reads straight from process.env, pinned so the panes
  come out the same on every machine: sending on, no delivery webhook, the
  campaign path log-only. The value is a placeholder, not a key: the page
  only asks whether it is set.
*/
beforeAll(() => {
  vi.stubEnv("RESEND_API_KEY", "harness-placeholder");
  vi.stubEnv("RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET", "");
  vi.stubEnv("RESEND_WEBHOOK_SIGNING_SECRET", "");
  vi.stubEnv("CAMPAIGN_DELIVERY_MODE", "");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

/** The console page, rendered for one URL's worth of search params. */
async function consolePage(params: Record<string, string>) {
  return renderToStaticMarkup(await AdminHomePage({ searchParams: Promise.resolve(params) }));
}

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

const panes: Record<string, () => Promise<string>> = {
  accounts: () => consolePage({ section: "accounts" }),
  /*
    ── THE OPEN STATES, WHICH NOTHING RENDERED ──
    Every pane above is a screen at rest. The confirmation panel and the
    account details only exist once somebody has clicked something, so they
    had never been rendered, measured or contrast-checked — and they are
    where the most consequential controls in the console live. The delete
    confirmation is the one that destroys a workspace.
  */
  "accounts-deleting": () => consolePage({ section: "accounts", delete: "3" }),
  /*
    The other type-the-name confirmation. It is a separate surface rather
    than a variant of the one above because the two are never shown
    together and their warnings say opposite things — one destroys data we
    hold, the other breaks a website we do not.
  */
  "accounts-rotating": () => consolePage({ section: "accounts", rotate: "3" }),
  /*
    The account details modal, open, over the accounts page it opens from.
    In the product a click sets React state and the modal calls showModal(),
    neither of which static markup can do, so the page's closed modal is
    swapped for the same Modal rendered open, with the props AccountsBrowser
    gives it. The positioning is the browser's (a non-modal "open" places it
    in the flow); the content, sizes and colours are the real ones, which is
    what the probes measure.
  */
  details: async () => {
    const html = await consolePage({ section: "accounts" });
    const open = renderToStaticMarkup(
      <Modal
        open
        onClose={() => {}}
        title={accounts[0]!.name}
        closeLabel="Close account details"
        closeOnLinkClick
        className="pba-account-modal"
      >
        <AccountDetails
          account={accounts[0]!}
          teamSize={teamSizes.get(3)!}
          query={query}
          recentAccess={sessions}
          reads={reads}
          usage={usage.get(3)!}
        />
      </Modal>,
    ).replace('<dialog class="pb-modal', '<dialog open class="pb-modal');
    const closed = /<dialog class="pb-modal pba-account-modal"[\s\S]*?<\/dialog>/g;
    // Exactly one, or the page this writes is not the page it claims to be.
    expect(html.match(closed)).toHaveLength(1);
    return html.replace(closed, open);
  },
  requests: () => consolePage({ section: "requests" }),
  bugs: () => consolePage({ section: "bugs" }),
  overview: () => consolePage({ section: "overview" }),
  billing: () => consolePage({ section: "billing" }),
  // With the Imported lists card under it, as on the live pane.
  deliverability: () => consolePage({ section: "deliverability" }),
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

    const calm = renderToStaticMarkup(<OverviewSection accounts={accounts} gates={gates} />);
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
    const html = renderToStaticMarkup(<RequestsSection requests={requests} />);
    expect(html.match(/>Approve</g)).toHaveLength(2);
    expect(html).toContain('aria-label="Decline the request from owner@opendoorbakery.co.uk"');
    expect(html).toContain('aria-label="Workspace name for hello@willow.example"');
    expect(html).toContain("We get about ten emails a day");
  });
});

describe("the Bug reports pane", () => {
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
        open={[report({ workspaceId: 42 })]}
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

  for (const [name, render] of Object.entries(panes)) {
    it(name, async () => {
      // Deliberately NOT wrapped in a try/catch. A pane that throws must fail
      // the test with its own stack, not be swallowed into a placeholder.
      const html = await render();
      rendered[name] = html;
      // Rendering "" would satisfy "did not throw" and prove nothing.
      expect(html.length, `${name} rendered nothing`).toBeGreaterThan(400);
      expect(html, `${name} lost its wrapper`).toContain("pba-");
      // The page's own chrome, which the hand-drawn shell got wrong: one
      // main, one h1, and a nav whose every row goes somewhere.
      expect(html.match(/<main[\s>]/g), `${name}: mains`).toHaveLength(1);
      expect(html.match(/<h1[\s>]/g), `${name}: h1s`).toHaveLength(1);
      const rows = html.match(/<a[^>]*class="pba-navrow[^"]*"[^>]*>/g) ?? [];
      expect(rows, `${name}: nav rows`).toHaveLength(6);
      for (const row of rows) expect(row, `${name}: a nav row with no href`).toMatch(/href="\/admin(\?[^"]+)?"/);
      expect(html, `${name}: the header button removed on 14 Sep`).not.toMatch(/<a[^>]*>New account<\/a>/);
    });
  }

  it("each pane is the section it is named for", () => {
    /*
      A section key the page does not know falls back to Accounts, and that
      page passes every check above, so each pane is asked for its own h1 and
      for something only its section draws. Deliverability needs both of its
      parts: the page renders its section only when the allowance and both
      totals arrive, and the imports card under it either way.
    */
    for (const [pane, h1] of [
      ["accounts", "Accounts"],
      ["requests", "Requests"],
      ["bugs", "Bug reports"],
      ["overview", "Overview"],
      ["billing", "Billing"],
      ["deliverability", "Deliverability"],
    ] as const) {
      expect(rendered[pane], `${pane}: its h1`).toContain(`>${h1}</h1>`);
    }
    expect(rendered.requests).toContain('aria-label="Decline the request from owner@opendoorbakery.co.uk"');
    expect(rendered.bugs).toContain("Mark fixed");
    expect(rendered.overview).toContain("Subscriptions by plan");
    expect(rendered.billing).toContain("Where every account stands");
    expect(rendered.deliverability).toContain("Our mail allowance");
    expect(rendered.deliverability).toContain("cli_9f2");
    expect(rendered.deliverability).toContain("Imported lists");
    expect(rendered["accounts-deleting"]).not.toBe(rendered.accounts);
    expect(rendered["accounts-rotating"]).not.toBe(rendered.accounts);
    expect(rendered.details).toContain('aria-label="Close account details"');
  });

  it("writes the browser harness when asked", () => {
    expect(Object.keys(rendered)).toHaveLength(Object.keys(panes).length);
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

    for (const [name, html] of Object.entries(rendered)) {
      writeFileSync(join(OUT, `${name}.html`), page(name, html), "utf8");
    }
  });
});
