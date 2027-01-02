import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/*
  ── THE SIGNED-IN ROUTES THE OTHER HARNESSES MISS ──

  The five component harnesses cover the screens somebody thought to build a
  fixture for. Comparing them against the route tree on 7 Sep 2026 turned up
  seven signed-in pages with no coverage of any kind:

      /search                 /settings/team
      /settings/billing       /settings/access-log
      /settings/forms         /subscribers/[id]

  (and /settings/contacts, removed on 21 Nov 2026)

  and, worse than any single page, MailNav -- the navigation column on EVERY
  signed-in screen. mail.css styles it (.pbm-nav-heading was one of the 10px
  labels raised to the 11px floor), and nothing had ever rendered it. The rest
  of the harnesses drop their view into a bare `.pb-shell.pbm` div, so the
  chrome around it was never in the picture.

  These are all async server components that fetch their own data, which is the
  /subscribers shape: await the page, stand in for the DATA LAYER only, and the
  page's own logic still runs for real.

    DASHBOARD_HARNESS_OUT=$PWD/public/_dh npx vitest run tests/dashboard-views-render
*/

const h = vi.hoisted(() => ({
  searchWorkspace: vi.fn(),
  viewerAgentId: vi.fn(),
  listForms: vi.fn(),
  countTicketsPerForm: vi.fn(),
  listTeam: vi.fn(),
  getWorkspaceEntitlement: vi.fn(),
  stripeConfigured: vi.fn(),
  listSubscriptions: vi.fn(),
  newsletterUsage: vi.fn(),
  getSubscriberDetail: vi.fn(),
  listImpersonationSessionsForWorkspace: vi.fn(),
  readsForSessions: vi.fn(),
  exportsForWorkspace: vi.fn(),
  operatorActionsForWorkspace: vi.fn(),
  activeWorkspace: vi.fn(),
  lastArrivals: vi.fn(),
  getSendingDomain: vi.fn<typeof import("@/lib/sending-domain-store").getSendingDomain>(async () => null),
  getAutoReplyConfig: vi.fn(),
  getOnboardingProgress: vi.fn(),
  // Who is signed in. The team page draws Remove only for its owner.
  viewerEmail: "jordan@postbox.help",
  currentImpersonation: vi.fn(),
}));

const WORKSPACE = {
  id: 3,
  name: "Open Door Bakery",
  accent: "light",
  plan: "growth" as PlanState,
  stripeCustomerId: null as string | null,
  // The fields /settings reads, in the state of a new workspace: none of the
  // optional business details filled in, which is the one with the warning.
  legalName: null,
  postalAddress: null,
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: null,
  inboundEmail: "open-door-bakery-k3f9@inbound.postbox.help",
  // An owner who has not been asked the setup questions.
  setupAskedAt: null as Date | null,
  siteBuilder: null,
};

vi.mock("@/lib/viewer", () => ({
  resolveViewer: async () => ({
    isAdmin: false,
    workspace: WORKSPACE,
    email: h.viewerEmail,
    agentEmail: "emma@opendoorbakery.co.uk",
    agentRole: "owner",
  }),
  // MailNav calls this itself rather than taking the workspace as a prop.
  activeWorkspace: h.activeWorkspace,
  // The operator pill (app/(admin)/ImpersonationBanner.tsx).
  currentImpersonation: h.currentImpersonation,
}));

vi.mock("next/navigation", () => ({
  // Throws rather than returning: a fixture that lands a page in a state it
  // redirects out of must fail loudly, not write an empty harness page that a
  // later sweep reports as clean.
  redirect: (to: string) => {
    throw new Error(`unexpected redirect to ${to}`);
  },
  notFound: () => {
    throw new Error("unexpected notFound()");
  },
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  }),
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/search", async () => ({
  ...(await vi.importActual<typeof import("@/lib/search")>("@/lib/search")),
  searchWorkspace: h.searchWorkspace,
}));

vi.mock("../app/(dashboard)/queries", async () => ({
  ...(await vi.importActual<typeof import("../app/(dashboard)/queries")>(
    "../app/(dashboard)/queries",
  )),
  viewerAgentId: h.viewerAgentId,
  activeWorkspace: h.activeWorkspace,
}));

vi.mock("../app/(dashboard)/settings/website/queries", () => ({
  lastArrivals: h.lastArrivals,
}));

vi.mock("@/lib/sending-domain-store", () => ({
  getSendingDomain: h.getSendingDomain,
}));

vi.mock("@/lib/onboarding-query", () => ({
  getOnboardingProgress: h.getOnboardingProgress,
}));

vi.mock("@/lib/auto-reply-send", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auto-reply-send")>("@/lib/auto-reply-send")),
  getAutoReplyConfig: h.getAutoReplyConfig,
}));

vi.mock("@/lib/forms", async () => ({
  ...(await vi.importActual<typeof import("@/lib/forms")>("@/lib/forms")),
  listForms: h.listForms,
}));

vi.mock("../app/(dashboard)/settings/forms/queries", () => ({
  countTicketsPerForm: h.countTicketsPerForm,
}));

vi.mock("../app/(dashboard)/settings/team/queries", () => ({
  listTeam: h.listTeam,
}));

vi.mock("@/lib/billing-query", () => ({
  getWorkspaceEntitlement: h.getWorkspaceEntitlement,
}));

vi.mock("@/lib/newsletter-cap-store", () => ({
  newsletterUsage: h.newsletterUsage,
}));

vi.mock("@/lib/stripe", async () => ({
  ...(await vi.importActual<typeof import("@/lib/stripe")>("@/lib/stripe")),
  stripeConfigured: h.stripeConfigured,
  stripeClient: () => ({ subscriptions: { list: h.listSubscriptions } }),
}));

vi.mock("../app/(dashboard)/subscribers/queries", async () => ({
  ...(await vi.importActual<typeof import("../app/(dashboard)/subscribers/queries")>(
    "../app/(dashboard)/subscribers/queries",
  )),
  getSubscriberDetail: h.getSubscriberDetail,
}));

vi.mock("@/lib/impersonation", async () => ({
  ...(await vi.importActual<typeof import("@/lib/impersonation")>("@/lib/impersonation")),
  listImpersonationSessionsForWorkspace: h.listImpersonationSessionsForWorkspace,
}));

vi.mock("@/lib/impersonation-reads", () => ({
  readsForSessions: h.readsForSessions,
}));

vi.mock("@/lib/admin-audit", async () => ({
  ...(await vi.importActual<typeof import("@/lib/admin-audit")>("@/lib/admin-audit")),
  exportsForWorkspace: h.exportsForWorkspace,
  operatorActionsForWorkspace: h.operatorActionsForWorkspace,
}));

import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import MailNav from "../components/mail/MailNav";
import SearchPage from "../app/(dashboard)/search/page";
import BillingPage from "../app/(dashboard)/settings/billing/page";
import FormsPage from "../app/(dashboard)/settings/forms/page";
import TeamPage from "../app/(dashboard)/settings/team/page";
import SubscriberDetailPage from "../app/(dashboard)/subscribers/[id]/page";
import AccessLogPage from "../app/(dashboard)/settings/access-log/page";
import YourBusinessPage from "../app/(dashboard)/settings/page";
import WebsitePage from "../app/(dashboard)/settings/website/page";
import AutoReplyPage from "../app/(dashboard)/settings/auto-reply/page";
import GettingStartedPage from "../app/(dashboard)/getting-started/page";
import SetupQuestionsPage from "../app/(dashboard)/getting-started/business/page";
import { DEFAULT_CONFIG, type AutoReplyConfig } from "../lib/auto-reply";
import { onboardingSteps, type OnboardingFacts, type OnboardingProgress } from "../lib/onboarding";
import TrialBanner from "../components/TrialBanner";
import ImpersonationBanner from "../app/(admin)/ImpersonationBanner";
import InviteMember from "../app/(dashboard)/settings/team/InviteMember";
import type { ImpersonationContext } from "../lib/viewer";
import type { lastArrivals } from "../app/(dashboard)/settings/website/queries";
import type { ImpersonationSession } from "../db/schema";
import type { TeamMember } from "../lib/team";
import type { SubscriberDetail } from "../app/(dashboard)/subscribers/queries";
import type { MailCountsDTO } from "../components/mail/types";
import type { SearchResults } from "../lib/search";
import type { operatorActionsForWorkspace } from "../lib/admin-audit";
import type { NewsletterUsage } from "../lib/newsletter-cap-store";
import type { Entitlement } from "../lib/trial";
import type { Form, PlanState } from "../db/schema";
import { sendingDomain } from "./sending-domain-view";
import type { countTicketsPerForm } from "../app/(dashboard)/settings/forms/queries";

/** The real return of countTicketsPerForm, so the fixture cannot drift from it. */
type FormCounts = Awaited<ReturnType<typeof countTicketsPerForm>>;

const OUT = process.env.DASHBOARD_HARNESS_OUT;
const at = (h: number) => new Date(Date.UTC(2026, 8, 6, 11, 20) - h * 3600_000);

/*
  Complete, so it is `satisfies MailCountsDTO` outright rather than the
  Partial-and-assert form. The nav shows every folder, so a partial fixture
  would leave real counters rendering `undefined`.

  The first draft had `mine: 8` and no `sent` or `archived`. There is no `mine`
  in this type and never has been; tsc named it the moment the fixture said
  what it was, which is the entire argument for saying so.
*/
// The two tab counts since the simple inbox (19 Nov 2026).
const counts = {
  inbox: 12,
  closed: 96,
} satisfies MailCountsDTO;

const seg = (text: string, hit = false) => ({ text, hit });

/** A workspace that has done nothing yet, on the full product. */
const NEW_WORKSPACE = {
  hasFormTicket: false,
  hasAnyTicket: false,
  hasSentReply: false,
  autoReplyEnabled: false,
  hasPostalAddress: false,
  hasSubscriber: false,
  hasImportedList: false,
  hasSentNewsletter: false,
  hasTeammate: false,
  newslettersAvailable: true,
} satisfies OnboardingFacts;

type Rendered = [name: string, html: string];
const rendered: Rendered[] = [];
const record = (name: string, html: string) => {
  rendered.push([name, html]);
  return html;
};

/*
  Two stylesheets and a shell wrapper, because these pages are LAID OUT by the
  dashboard layout rather than by themselves. Rendering one bare would put it
  at the document's full width with no navigation column, and every reflow and
  target reading would be taken against a page that does not ship.

  The `.pbm` scope is not decoration either: many rules are written under it.
*/
function page(title: string, body: string, sheets: string[]) {
  const links = sheets.map((s) => `<link rel="stylesheet" href="./${s}">`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script>
  var t = new URLSearchParams(location.search).get("theme");
  if (t) document.documentElement.setAttribute("data-theme", t);
</script>
${links}
<style>
  body { margin: 0; font-family: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif; }
</style>
</head><body><div class="pb-shell pbm">${body}</div>
<script src="./audit.js"></script></body></html>`;
}

describe("the signed-in screens that had no harness", () => {
  it("MailNav — the navigation column on every signed-in page", async () => {
    h.activeWorkspace.mockResolvedValue(WORKSPACE);
    h.getWorkspaceEntitlement.mockResolvedValue(null);

    const html = record(
      "nav",
      renderToStaticMarkup(
        await MailNav({
          workspaceName: "Open Door Bakery",
          userLabel: "emma@opendoorbakery.co.uk",
          role: "member",
          counts,
          isAdmin: false,
        }),
      ),
    );
    // Canaries. A nav that rendered its chrome but lost every link would still
    // be long enough to pass a length check.
    expect(html).toContain("Open Door Bakery");
    // A teammate is not the owner (every non-admin read "Owner" until
    // 28 Nov 2026).
    expect(html).toContain(">Team member<");
    expect(html).not.toContain(">Owner<");
    // The three rows of the simple nav (19 Nov 2026: Subscribers became the
    // People tab inside Newsletter), and nothing of the eleven folders or
    // the labels block it replaced.
    for (const row of ["Inbox", "Newsletter", "Settings"]) {
      expect(html).toContain(`>${row}<`);
    }
    for (const gone of ["Subscribers", "All mail", "Awaiting reply", "Starred", "Trash", "Labels"]) {
      expect(html, `the nav still shows "${gone}"`).not.toContain(`>${gone}<`);
    }
    expect(html.length).toBeGreaterThan(1500);
  });

  it("/search — with results, and with a query too short to run", async () => {
    h.viewerAgentId.mockResolvedValue(11);
    h.searchWorkspace.mockResolvedValue({
      query: "order",
      terms: ["order"],
      tooShort: false,
      total: 4,
      tickets: {
        total: 2,
        items: [
          {
            id: 41,
            ref: "ORD-4821",
            subject: [seg("ORD-4821 arrived "), seg("damaged", true)],
            customerName: [seg("Marcus Bell")],
            customerEmail: [seg("marcus@example.com")],
            source: "order",
            status: "open",
            orderId: "ORD-4821",
            updatedAt: at(9),
            matchedIn: ["Subject", "Order ID"],
          },
        ],
      },
      messages: {
        total: 1,
        items: [
          {
            id: 88,
            ticketId: 41,
            ref: "ORD-4821",
            subject: "ORD-4821 arrived damaged",
            customerName: "Marcus Bell",
            direction: "inbound",
            status: "open",
            sentAt: at(9),
            snippet: [seg("two of the large boxes were crushed on the "), seg("order", true)],
          },
        ],
      },
      contacts: {
        total: 1,
        items: [
          {
            id: 5,
            name: [seg("Marcus Bell")],
            email: [seg("marcus@example.com")],
            rawEmail: "marcus@example.com",
            firstSeen: at(900),
            ticketCount: 3,
          },
        ],
      },
    } satisfies SearchResults);

    const html = record(
      "search",
      renderToStaticMarkup(await SearchPage({ searchParams: Promise.resolve({ q: "order" }) })),
    );
    expect(html).toContain("Marcus Bell");
    expect(html.length).toBeGreaterThan(1000);
    // The page had no h1 (journey test, 22 Nov 2026).
    expect(html.match(/<h1[\s>]/g)?.length ?? 0).toBe(1);
  });

  const billingTeam = [
    { id: 1, email: "emma@opendoorbakery.co.uk", pending: false, expired: false, role: "owner" },
    { id: 2, email: "sam@opendoorbakery.co.uk", pending: true, expired: false, role: "member" },
  ] satisfies TeamMember[];

  it("/settings/billing — on a trial, with Stripe not configured", async () => {
    /*
      The state production is actually in. Stripe has no keys set, so checkout
      returns 503 by design, and this page is what a client sees meanwhile —
      which makes "Stripe not configured" the honest default for the fixture
      rather than an edge case worth a second look.
    */
    h.stripeConfigured.mockReturnValue(false);
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: true,
      comped: false,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: 6,
      blockedReason: null,
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue(billingTeam);
    const html = record("billing", renderToStaticMarkup(await BillingPage()));
    // The trial, and the three plans it could move to.
    expect(html.match(/class="stg-plan"/g)).toHaveLength(4);
    expect(html).toContain("6 days left of your 30-day free trial.");
    expect(html).toContain("2 of 3 people");
    // Nothing to press while there is no checkout; a way to ask instead.
    expect(html).not.toContain("Choose Growth");
    expect(html).toContain('href="/contact"');
  });

  it("/settings/forms", async () => {
    h.listForms.mockResolvedValue([
      { id: 1, workspaceId: 3, name: "Contact form", key: "pbk_live_abc123", createdAt: at(900) },
      // Unpublished: key is nullable precisely so a form can exist before it
      // has one, and that renders a different row.
      { id: 2, workspaceId: 3, name: "Wholesale enquiries", key: null, createdAt: at(40) },
    ] satisfies Form[]);
    /*
      `{ byForm, unattributed }`, not a bare Map.

      The first draft passed `new Map([[1, 87]])` and the page died on
      `counts.byForm.get` — undefined. Typecheck did NOT catch it, because a
      bare vi.fn() takes `any`, which is the same blind spot `as never` opens.
      The `satisfies` is what makes the fixture answerable to the real
      signature, and it is why every fixture in this file carries one.
    */
    h.countTicketsPerForm.mockResolvedValue({
      byForm: new Map([[1, 87]]),
      // Contact-form tickets that arrived on the workspace key rather than a
      // form's own — the row this page exists to explain.
      unattributed: 12,
    } satisfies FormCounts);
    const html = record("forms", renderToStaticMarkup(await FormsPage()));
    expect(html).toContain("Contact form");
    // Revoke asks first (3.3.6, 28 Nov 2026): it opens a confirm, it does
    // not submit. Revoking stops the client's live form at once.
    const revoke = html.match(/<button[^>]*>Revoke<\/button>/)?.[0] ?? "";
    expect(revoke, "no Revoke button rendered").not.toBe("");
    expect(revoke).toContain('aria-haspopup="dialog"');
    expect(revoke).toContain('type="button"');
  });

  it("/settings/team — an owner, a member, and somebody still pending", async () => {
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "starter",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: null,
      blockedReason: null,
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue([
      { id: 1, email: "emma@opendoorbakery.co.uk", pending: false, expired: false, role: "owner" },
      { id: 2, email: "sam@opendoorbakery.co.uk", pending: false, expired: false, role: "member" },
      // Invited, never signed in — the row with the different affordances.
      { id: 3, email: "newstarter@opendoorbakery.co.uk", pending: true, expired: false, role: "member" },
      // Invited more than 48 hours ago and never used: says so, and offers
      // the invite again.
      { id: 4, email: "saturday@opendoorbakery.co.uk", pending: true, expired: true, role: "member" },
    ] satisfies TeamMember[]);
    // Signed in as the owner, the one person who is offered Remove.
    h.viewerEmail = "emma@opendoorbakery.co.uk";
    let html: string;
    try {
      html = record(
        "team",
        renderToStaticMarkup(await TeamPage({ searchParams: Promise.resolve({}) })),
      );
    } finally {
      h.viewerEmail = "jordan@postbox.help";
    }
    expect(html).toContain("emma@opendoorbakery.co.uk");
    // Four people on Starter's one seat: over the plan, so no Add button
    // and the reason is said instead.
    expect(html).not.toContain("Add new member");
    expect(html).toContain("Invite expired");
    expect(html).toContain('aria-label="Resend invite to saturday@opendoorbakery.co.uk"');
    // Pending but in date: still offered again, still not called expired.
    expect(html).toContain('aria-label="Resend invite to newstarter@opendoorbakery.co.uk"');
    expect(html.match(/Invite expired/g)).toHaveLength(1);
    // Remove asks first (3.3.6, 28 Nov 2026), and says who in its name.
    const remove = html.match(/<button[^>]*>Remove<\/button>/)?.[0] ?? "";
    expect(remove, "no Remove button rendered").not.toBe("");
    expect(remove).toContain('aria-haspopup="dialog"');
    expect(remove).toContain('aria-label="Remove sam@opendoorbakery.co.uk"');
  });

  it("/settings/team on trial — three seats, so a trial can invite", async () => {
    // A trial had Starter's one seat until 28 Nov 2026: the invite button was
    // hidden for every trial and "Invite your team" could not be done.
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: true,
      comped: false,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: 30,
      blockedReason: null,
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue([
      { id: 1, email: "emma@opendoorbakery.co.uk", pending: false, expired: false, role: "owner" },
    ] satisfies TeamMember[]);
    const html = renderToStaticMarkup(await TeamPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Add new member");
  });

  it("/settings/team with a free seat — Add new member, and its modal", async () => {
    // Growth: three seats, one taken. (Starter has one.)
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "growth",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: null,
      blockedReason: null,
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue([
      { id: 1, email: "emma@opendoorbakery.co.uk", pending: false, expired: false, role: "owner" },
    ] satisfies TeamMember[]);
    /*
      The invite is the shared modal, a native <dialog> that Modal.tsx opens
      with showModal() in an effect, which static markup never runs. Written
      with the open attribute so the probes measure the modal itself.
    */
    const html = record(
      "team-invite",
      renderToStaticMarkup(await TeamPage({ searchParams: Promise.resolve({}) })).replace(
        /<dialog class="pb-modal/g,
        '<dialog open class="pb-modal',
      ),
    );
    expect(html).toContain("Add new member");
    expect(html).toContain('name="email"');
  });

  it("/subscribers/[id] — the consent screen, on a weak consent record", async () => {
    /*
      A subscriber whose consent method is `import`, which
      WEAK_CONSENT_METHODS names — so this renders the warning state rather
      than the tidy one. That is the whole reason the screen exists, and a
      fixture with clean consent would render the page nobody opens.
    */
    h.getSubscriberDetail.mockResolvedValue({
      subscriber: {
        id: 9,
        workspaceId: 3,
        email: "margarethe.vandenberg-whitmore@averylongdomainname.example.co.uk",
        name: "Margarethe Van Der Berg-Whitmore",
        status: "subscribed",
        subscribedAt: at(2000),
        unsubscribedAt: null,
        source: "import",
        consentMethod: "import",
        consentAt: at(2000),
        consentSource: "Mailchimp export, March 2026",
        createdAt: at(2000),
        /*
          Null, and deliberately so. An imported address has no IP because
          nobody watched it being typed — which is exactly what makes the
          consent weak, and this screen has to be able to say so with the
          field empty rather than only when it is filled.
        */
        consentIp: null,
        // The People tab's import links each row to its batch.
        importBatchId: 4,
      },
      lists: [{ id: 1, name: "Bakery news" }],
      suppression: null,
    } satisfies SubscriberDetail);
    const html = record(
      "subscriber",
      renderToStaticMarkup(
        await SubscriberDetailPage({ params: Promise.resolve({ id: "9" }) }),
      ),
    );
    expect(html).toContain("Margarethe");
  });

  it("/settings/access-log — what Postbox looked at, shown to the client", async () => {
    /*
      Two visits: one closed cleanly, one still open. The open row is the one
      that matters — it is the state a client would most want to understand,
      and `endedAt: null` drives a different rendering than a finished visit.

      The chain fields are carried because this screen's whole subject is that
      the log is tamper-evident; a fixture that dropped them would be the exact
      omission found on the admin access log on 6 Sep.
    */
    h.listImpersonationSessionsForWorkspace.mockResolvedValue([
      {
        id: 51,
        adminId: 1,
        adminEmail: "jordan@postbox.help",
        adminClerkUserId: "user_abc",
        workspaceId: 3,
        workspaceName: "Open Door Bakery",
        reason: "Customer reported a reply that never arrived",
        startedAt: at(26),
        lastSeenAt: at(25),
        endedAt: at(25),
        endedReason: "signed_out",
        chainPrevHash: null,
        chainHash: "a91f3c0e5d7b",
      },
      {
        id: 52,
        adminId: 1,
        adminEmail: "jordan@postbox.help",
        adminClerkUserId: "user_abc",
        workspaceId: 3,
        workspaceName: "Open Door Bakery",
        reason: null,
        startedAt: at(2),
        lastSeenAt: at(1),
        // Never closed cleanly — read with lastSeenAt, not instead of it.
        endedAt: null,
        endedReason: null,
        chainPrevHash: "a91f3c0e5d7b",
        chainHash: "c4e70b12aa38",
      },
    ] satisfies ImpersonationSession[]);
    h.readsForSessions.mockResolvedValue(
      new Map([[51, [{ ticketId: 41, count: 2, firstAt: at(26), lastAt: at(25) }]]]),
    );
    h.exportsForWorkspace.mockResolvedValue([
      { id: 7, actorEmail: "jordan@postbox.help", createdAt: at(300) },
    ]);
    // What staff did while in (21 Nov 2026): a reply, and one with no detail.
    h.operatorActionsForWorkspace.mockResolvedValue([
      {
        id: 9,
        action: "operator_replied",
        actorEmail: "jordan@postbox.help",
        detail: "Replied in conversation TKT-41",
        createdAt: at(25),
      },
      {
        id: 8,
        action: "operator_settings_changed",
        actorEmail: "jordan@postbox.help",
        detail: null,
        createdAt: at(27),
      },
    ] satisfies Awaited<ReturnType<typeof operatorActionsForWorkspace>>);
    const html = record("access-log", renderToStaticMarkup(await AccessLogPage()));
    expect(html).toContain("jordan@postbox.help");
    expect(html).toContain("Things Postbox staff did here");
    expect(html).toContain("Replied to a customer");
    expect(html).toContain("Replied in conversation TKT-41");
  });

  it("/settings — Your business, a new workspace with nothing optional filled in", async () => {
    const html = record("your-business", renderToStaticMarkup(await YourBusinessPage()));
    expect(html).toContain("Your business");
    expect(html).toContain("Not added yet");
    expect(html).toContain("You’ll need this before you send a newsletter.");
  });

  it("/settings/website — a form that has delivered, a sign-up that has not", async () => {
    h.lastArrivals.mockResolvedValue({
      contactForm: new Date(Date.now() - 26 * 3600_000),
      email: null,
      signup: null,
    } satisfies Awaited<ReturnType<typeof lastArrivals>>);
    const html = record("website", renderToStaticMarkup(await WebsitePage()));
    expect(html).toContain("Connected");
    expect(html).toContain("Last message 1 day ago.");
    expect(html).toContain("Ready to add");
    expect(html).toContain(WORKSPACE.inboundEmail);
    expect(html).toContain("No email has arrived yet.");
    expect(html).toContain('href="/api/workspace/export"');
    expect(html).toContain(">Use your own address</button>");
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it("/settings/website — its own address waiting, and a trial that cannot have one", async () => {
    h.lastArrivals.mockResolvedValue({
      contactForm: null,
      email: null,
      signup: null,
    } satisfies Awaited<ReturnType<typeof lastArrivals>>);
    h.getSendingDomain.mockResolvedValueOnce(sendingDomain());
    const html = record("website-own-address", renderToStaticMarkup(await WebsitePage()));
    expect(h.getSendingDomain).toHaveBeenLastCalledWith(WORKSPACE.id);
    expect(html).toContain("Records for shop.example.com");

    WORKSPACE.plan = "trial";
    try {
      const trial = renderToStaticMarkup(await WebsitePage());
      expect(trial).toContain("You can use your own address once you’re on a plan.");
      expect(trial).not.toContain("Use your own address<");
    } finally {
      WORKSPACE.plan = "growth";
    }
  });

  /*
    The forwarding row's "it worked" signal (28 Nov 2026): until then the
    email row said nothing at all about whether mail was arriving, while the
    form row above it said "Connected · Last message …".
  */
  it("/settings/website — an email has arrived at the Postbox address", async () => {
    h.lastArrivals.mockResolvedValue({
      contactForm: null,
      email: new Date(Date.now() - 3 * 3600_000),
      signup: null,
    } satisfies Awaited<ReturnType<typeof lastArrivals>>);
    const html = record("website-email", renderToStaticMarkup(await WebsitePage()));
    expect(html).toContain("Receiving. Last email 3 hours ago.");
    expect(html).not.toContain("No email has arrived yet.");
  });

  it("/settings/auto-reply — never set up, so the defaults", async () => {
    h.getAutoReplyConfig.mockResolvedValue(null);
    const html = record("auto-reply", renderToStaticMarkup(await AutoReplyPage()));
    expect(html).toContain("Auto-reply is off");
    expect(html).toContain("Turn on");
    expect(html).toContain("Every new message, any time");
  });

  it("/settings/billing — comped, no card payments: the state the design draws", async () => {
    h.stripeConfigured.mockReturnValue(false);
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "business",
      onTrial: false,
      comped: true,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: null,
      blockedReason: null,
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue(billingTeam);
    const html = record("billing-comped", renderToStaticMarkup(await BillingPage()));
    // On a plan already, so the three plans and no trial or beta card.
    expect(html.match(/class="stg-plan"/g)).toHaveLength(3);
    expect(html).toContain(">Free<");
    expect(html).toContain("Nothing to pay");
    expect(html).toContain('href="/contact"');
    expect(html).toContain("Close workspace");
  });

  it("/settings/billing — a beta tester: free, capped, and able to buy", async () => {
    h.stripeConfigured.mockReturnValue(true);
    h.newsletterUsage.mockResolvedValue({ cap: 4, used: 2 } satisfies NewsletterUsage);
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "beta",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: null,
      blockedReason: null,
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue(billingTeam);
    const html = record("billing-beta", renderToStaticMarkup(await BillingPage()));
    expect(html.match(/class="stg-plan"/g)).toHaveLength(4);
    expect(html.match(/Your plan<.span>/g)).toHaveLength(1);
    expect(html).toContain("Beta tester");
    expect(html).toContain("2 of 5 people");
    expect(html).toContain("2 of 4 newsletters this month");
    for (const name of ["Starter", "Growth", "Business"]) expect(html).toContain(`Choose ${name}`);
    expect(html).not.toMatch(/trial|days left/i);
  });

  it("/settings/billing — paid, before Stripe has told us (23 Dec 2026)", async () => {
    // It showed the trial and three Choose buttons, as if nothing had been
    // paid, and pressing one again charged a second subscription.
    h.stripeConfigured.mockReturnValue(true);
    h.listTeam.mockResolvedValue(billingTeam);
    // Ended, the state that also says "choose a plan" under the cards.
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: false,
      daysLeft: 0,
      blockedReason: "trial_expired",
    } satisfies Entitlement);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    WORKSPACE.stripeCustomerId = "cus_1";
    try {
      h.listSubscriptions.mockResolvedValue({ data: [{ id: "sub_1", status: "active" }] });
      const html = record("billing-updating", renderToStaticMarkup(await BillingPage()));
      // A short wait: a Stripe that hangs must not hang the page.
      expect(h.listSubscriptions).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_1" }), {
        timeout: 3_000,
        maxNetworkRetries: 0,
      });
      expect(html).toContain("your plan here is updating");
      expect(html).toContain("Check again");
      expect(html).not.toMatch(/choose /i);

      // Started a checkout and left, or cancelled long ago: free to buy.
      for (const data of [[], [{ id: "sub_1", status: "canceled" }]]) {
        h.listSubscriptions.mockResolvedValue({ data });
        expect(renderToStaticMarkup(await BillingPage())).toContain("Choose Growth");
      }

      // Stripe cannot say: the page still loads, and checkout asks again.
      h.listSubscriptions.mockRejectedValue(new Error("down"));
      expect(renderToStaticMarkup(await BillingPage())).toContain("Choose Growth");
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      WORKSPACE.stripeCustomerId = null;
      logged.mockRestore();
    }
  });

  it("/settings/billing — Starter's one seat is a person, not people", async () => {
    h.stripeConfigured.mockReturnValue(true);
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "starter",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: false,
      daysLeft: null,
      blockedReason: "plan_excludes_newsletters",
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue(billingTeam.slice(0, 1));
    expect(renderToStaticMarkup(await BillingPage())).toContain("1 of 1 person<");
  });

  it("/settings/billing — paying by card, Stripe configured", async () => {
    h.stripeConfigured.mockReturnValue(true);
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "growth",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: null,
      blockedReason: null,
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue(billingTeam);
    const html = record("billing-paying", renderToStaticMarkup(await BillingPage()));
    // Changing plan is Stripe's portal: a second checkout would charge twice.
    expect(html).not.toContain("Choose ");
    expect(html).toContain("Paid monthly by card");
    expect(html).toContain("Manage");
  });

  it("/settings/billing — subscription paused at Stripe (5 Dec 2026)", async () => {
    // The webhook puts a paused subscription on 'trial' and keeps its id, so
    // checkout would refuse it: the page must offer the portal, not plans.
    h.stripeConfigured.mockReturnValue(true);
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: false,
      daysLeft: null,
      blockedReason: "subscription_paused",
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue(billingTeam);
    const html = record("billing-paused", renderToStaticMarkup(await BillingPage()));
    expect(html).toContain("Subscription paused");
    expect(html).toContain("Manage billing in Stripe");
    expect(html).not.toContain("Choose ");
    expect(html).not.toMatch(/Free trial/);
  });

  it("/settings/billing — an active subscription with an unmapped price needs reconciliation", async () => {
    h.stripeConfigured.mockReturnValue(true);
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: false,
      daysLeft: null,
      blockedReason: "subscription_unmapped",
    } satisfies Entitlement);
    h.listTeam.mockResolvedValue(billingTeam);
    const html = record("billing-unmapped", renderToStaticMarkup(await BillingPage()));
    expect(html).toContain("Subscription needs checking");
    expect(html).toContain("Manage billing in Stripe");
    expect(html).not.toContain("Choose ");
    expect(html).not.toMatch(/Subscription paused/);
  });

  /*
    ── 28 NOV 2026: CHROME NO HARNESS HAD RENDERED ──
    The trial banner and the operator pill sit above every signed-in screen
    and had never been rendered by any test. The banner's 'info' tone is the
    dismissible one, and its server snapshot is "hidden" (TrialBannerDismiss
    decides on the client), so static markup can only show warn and block;
    the dismiss button is pinned in tests/trial-banner-dismiss.test.tsx.
  */
  it("the trial banner: three days left, and sending blocked", async () => {
    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: true,
      comped: false,
      mayReceive: true,
      maySendCampaigns: true,
      daysLeft: 3,
      blockedReason: null,
    } satisfies Entitlement);
    const warn = record("trial-warn", renderToStaticMarkup((await TrialBanner({ workspaceId: 3, sendingPaused: false }))!));
    expect(warn).toContain("3 days left of your free trial.");

    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: false,
      daysLeft: 0,
      blockedReason: "trial_expired",
    } satisfies Entitlement);
    const block = record("trial-block", renderToStaticMarkup((await TrialBanner({ workspaceId: 3, sendingPaused: false }))!));
    expect(block).toContain("nothing has been deleted");

    h.getWorkspaceEntitlement.mockResolvedValue({
      plan: "trial",
      onTrial: false,
      comped: false,
      mayReceive: true,
      maySendCampaigns: false,
      daysLeft: null,
      blockedReason: "subscription_unmapped",
    } satisfies Entitlement);
    const unmapped = record(
      "trial-unmapped",
      renderToStaticMarkup((await TrialBanner({ workspaceId: 3, sendingPaused: false }))!),
    );
    expect(unmapped).toContain("match your subscription to a plan");
    expect(unmapped).toContain("Manage billing");
    expect(unmapped).not.toContain("Choose a plan");
  });

  it("the operator pill, recorded and not recorded", async () => {
    const workspace = { ...WORKSPACE } satisfies Partial<ImpersonationContext["workspace"]> as ImpersonationContext["workspace"];
    h.currentImpersonation.mockResolvedValue({
      workspace,
      operatorEmail: "jordan@postbox.help",
      session: {
        id: 52,
        adminId: 1,
        adminEmail: "jordan@postbox.help",
        adminClerkUserId: "user_abc",
        workspaceId: 3,
        workspaceName: "Open Door Bakery",
        reason: "Customer reported a reply that never arrived",
        startedAt: at(2),
        lastSeenAt: at(1),
        endedAt: null,
        endedReason: null,
        chainPrevHash: "a91f3c0e5d7b",
        chainHash: "c04d2b9e11aa",
      },
    } satisfies ImpersonationContext);
    const recorded = record("impersonation", renderToStaticMarkup((await ImpersonationBanner())!));
    expect(recorded).toContain("access #52");

    h.currentImpersonation.mockResolvedValue({
      workspace,
      operatorEmail: "jordan@postbox.help",
      session: null,
    } satisfies ImpersonationContext);
    const unrecorded = record("impersonation-unrecorded", renderToStaticMarkup((await ImpersonationBanner())!));
    expect(unrecorded).toContain("not recorded");
  });

  /*
    A modal rendered OPEN, heading and cross included. The team-invite page
    above only has the dialog's open attribute patched in, and Modal draws
    its head only while `open` is true, so the head had never been measured.
  */
  it("the invite modal, open", () => {
    const html = record(
      "invite-open",
      renderToStaticMarkup(<InviteMember action={async () => {}} defaultOpen />).replace(
        /<dialog class="pb-modal/g,
        '<dialog open class="pb-modal',
      ),
    );
    expect(html).toContain('<h2 id="');
    expect(html).toContain('aria-label="Close add new member"');
    expect(html).toContain('name="email"');
  });

  /*
    /getting-started (28 Nov 2026): the checklist as its own page, from the
    account menu, for phones (which never draw the inbox pane that holds it)
    and for anybody who pressed "Don't show this again".
  */
  it("/getting-started — a new workspace, the address in the first step", async () => {
    const steps = onboardingSteps(NEW_WORKSPACE, { inboundEmail: WORKSPACE.inboundEmail });
    h.getOnboardingProgress.mockResolvedValue({
      steps,
      done: 0,
      total: steps.filter((s) => !s.optional).length,
      complete: false,
      next: steps[0]!,
    } satisfies OnboardingProgress);
    const html = record("getting-started", renderToStaticMarkup(await GettingStartedPage()));
    expect(html.match(/<h1[\s>]/g)?.length ?? 0).toBe(1);
    expect(html).toContain("Get set up");
    expect(html).toContain("Send yourself a test enquiry");
    expect(html).toContain(WORKSPACE.inboundEmail);
    expect(html).toContain('aria-label="Copy your Postbox address"');
    expect(html).not.toMatch(/snippet/i);
    expect(html).toContain('href="/getting-started/business"');
  });

  it("/getting-started/business — the setup questions, never answered", async () => {
    h.getAutoReplyConfig.mockResolvedValue(null);
    // As it is once its script has run: until then the form is inert, and the
    // probes would find nothing to press.
    const html = record("setup-questions", renderToStaticMarkup(await SetupQuestionsPage()).replace(' inert=""', ""));
    expect(html.match(/<h1[\s>]/g)?.length ?? 0).toBe(1);
    expect(html.match(/<h2[\s>]/g)).toHaveLength(5);
    expect(html).toContain('value="Open Door Bakery"');
    expect(html).toContain("— Open Door Bakery");
    expect(html).toContain("While you’re closed, it says");
    expect(html).toContain("Skip for now");
  });

  /*
    Somebody who came back to change one thing must not turn the automatic
    reply on by saving, nor be told it sends something it does not.
  */
  it("/getting-started/business — come back to, with the automatic reply as Settings has it", async () => {
    const choices = async (stored: Partial<AutoReplyConfig> | null) => {
      h.getAutoReplyConfig.mockResolvedValue(stored && ({ ...DEFAULT_CONFIG, ...stored } satisfies AutoReplyConfig));
      const html = renderToStaticMarkup(await SetupQuestionsPage());
      const [yes, no] = html.match(/<input type="radio"[^>]*>/g)!;
      expect(yes!.includes("checked")).not.toBe(no!.includes("checked"));
      return { on: yes!.includes("checked"), html };
    };
    WORKSPACE.setupAskedAt = at(0);
    try {
      const never = await choices(null);
      expect(never.on).toBe(false);
      expect(never.html).not.toContain("Skip for now");
      expect((await choices({ enabled: false })).on).toBe(false);
      expect((await choices({ enabled: true })).on).toBe(true);

      // Held until they open: nothing goes out while they are closed.
      const open = await choices({ enabled: true, scheduleMode: "business_hours" });
      expect(open.html).toContain("your message has reached us");
      expect(open.html).not.toContain("While you’re closed");

      // Only while they are closed: the closed message is the one that goes.
      const closed = await choices({ enabled: true, scheduleMode: "out_of_hours" });
      expect(closed.html).toContain("outside our normal hours");
      expect(closed.html).not.toContain("your message has reached us");
      expect(closed.html).not.toContain("While you’re closed");
    } finally {
      WORKSPACE.setupAskedAt = null;
    }
  });

  it("writes the browser harness when asked", () => {
    expect(rendered.length).toBeGreaterThanOrEqual(10);
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    /*
      The banner and the pill each import a stylesheet of their own, and until
      2 Dec 2026 neither was here: both were rendered and swept unstyled, so
      the pill's 5.24:1 "not recorded" chip passed as default black on white.
      tests/harness-stylesheets.test.ts now fails when a rendered module's
      stylesheet is missing from this list.
    */
    const sheets = [
      "app/globals.css",
      "app/mail.css",
      "app/settings.css",
      "app/subscribers.css",
      "app/(dashboard)/settings/forms/forms.css",
      "components/mail/onboarding.css",
      "components/trial-banner.css",
      "app/(admin)/impersonation-banner.css",
    ];
    for (const src of sheets) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));
    const names = sheets.map((s) => s.split("/").pop()!);
    for (const [name, html] of rendered) {
      writeFileSync(join(OUT, `${name}.html`), page(name, html, names), "utf8");
    }
  });
});
