import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkspaceSummary } from "../lib/data";
import type { AdminQuery } from "../app/(admin)/admin/ui";

/**
 * Two states of an account's owner the console has to say out loud
 * (28 Nov 2026):
 *
 *  - the invite has passed its 48 hours: nobody can claim it until it is
 *    resent, so the card says "Invite expired" beside "Resend invite";
 *  - a deleted Clerk login left nobody who can sign in: the workspace and its
 *    data are kept (app/api/webhooks/clerk), and the card says so rather than
 *    showing a dash that reads like a failed lookup.
 */

// Server Actions only need to exist for the forms to render.
vi.mock("../app/(admin)/admin/actions", () => ({
  deleteClientAction: vi.fn(),
  rotateKeyAction: vi.fn(),
  setOptInAction: vi.fn(),
  pauseSendingAction: vi.fn(),
  resumeSendingAction: vi.fn(),
  extendTrialAction: vi.fn(),
  compPlanAction: vi.fn(),
  returnToTrialAction: vi.fn(),
  resendInviteAction: vi.fn(),
  selectWorkspaceAction: vi.fn(),
}));

const { AccountDetails } = await import("../app/(admin)/admin/account-panels");

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

const account = (over: Partial<WorkspaceSummary>): WorkspaceSummary =>
  ({
    id: 27,
    name: "Willow",
    apiKey: "cli_abc123",
    inboundEmail: "willow@inbound.postbox.help",
    sendingEmail: "owner@willow.example",
    senderEmail: null,
    accent: "terracotta",
    legalName: null,
    postalAddress: null,
    brandAccentHex: null,
    brandSignOff: null,
    brandLogo: null,
    plan: "trial",
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    subscriptionStatus: null,
    currentPeriodEnd: null,
    requireSignupConfirmation: false,
    trialStartedAt: ago(5),
    sendingPausedAt: null,
    sendingPausedReason: null,
    setupAskedAt: null,
    siteBuilder: null,
    createdAt: ago(5),
    openCount: 0,
    totalCount: 0,
    ownerEmail: "owner@willow.example",
    pending: true,
    inviteExpired: false,
    memberCount: 0,
    firstTicketAt: null,
    lastTicketAt: null,
    ...over,
  }) satisfies WorkspaceSummary;

const query = { section: "accounts", filter: "all", q: "", account: 27 } satisfies AdminQuery;

function details(a: WorkspaceSummary): string {
  return renderToStaticMarkup(
    <AccountDetails
      account={a}
      teamSize={a.memberCount}
      query={query}
      recentAccess={[]}
      reads={new Map()}
      usage={null}
    />,
  );
}

describe("the account card", () => {
  it("says an invite has expired, beside the action that renews it", () => {
    const html = details(account({ inviteExpired: true }));
    expect(html).toContain("Invite expired");
    expect(html).toContain("Resend invite");
  });

  it("says nothing of the kind for an invite still in date", () => {
    const html = details(account({}));
    expect(html).not.toContain("Invite expired");
    expect(html).toContain("Resend invite");
  });

  it("says when nobody can sign in, and offers no invite to resend", () => {
    const html = details(account({ pending: false, ownerEmail: null, memberCount: 0 }));
    expect(html).toContain("Nobody can sign in");
    expect(html).not.toContain("Resend invite");
  });

  it("is quiet about a workspace people use", () => {
    const html = details(account({ pending: false, memberCount: 2 }));
    expect(html).not.toContain("Nobody can sign in");
    expect(html).not.toContain("Invite expired");
  });
});
