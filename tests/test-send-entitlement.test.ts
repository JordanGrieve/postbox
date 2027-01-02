import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Campaign, Workspace } from "@/db/schema";
import type { RateLimitResult } from "@/lib/rate-limit";
import type { Viewer } from "@/lib/viewer";
import type { CampaignDeliverer } from "@/lib/campaign-send";
import { describeBlock, entitlement, type WorkspaceBilling } from "@/lib/trial";
import {
  decideOutbound,
  describeOutboundRefusal,
  refusalStatus,
} from "@/lib/outbound-gate";

/**
 * POST /api/campaigns/:id/test-send performs a real send and never read the
 * billing entitlement (BACKEND-REVIEW S4, 11 Sep 2026): an expired trial or a
 * lapsed card could still make mail leave, one message per call.
 *
 * Since 28 Nov 2026 the route asks checkOutbound (lib/outbound-gate-store.ts)
 * like every other send, so the billing rule itself is pinned in
 * tests/outbound-gate.test.ts. Here: that the route asks, as a test send, and
 * does what the answer says. The refusal below is produced by the REAL
 * decideOutbound from a real entitlement() from real billing rows, so it
 * cannot be a state the product never produces.
 */

vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/config", () => ({ APP_URL: "https://postbox.test" }));
vi.mock("@/lib/viewer", () => ({ resolveViewer: vi.fn() }));
vi.mock("@/lib/outbound-gate-store", () => ({ checkOutbound: vi.fn() }));
vi.mock("@/lib/usage-store", () => ({ recordUsage: vi.fn() }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: vi.fn() }));
vi.mock("@/lib/campaign-send", () => ({ getCampaign: vi.fn() }));
vi.mock("@/lib/email-quota-store", () => ({ recordTransactionalSend: vi.fn() }));
vi.mock("@/lib/deliver", () => ({
  createCampaignDeliverer: vi.fn(),
  deliveryModeFromEnv: vi.fn(() => "resend"),
  isLiveDeliveryMode: vi.fn(() => true),
}));

const { POST } = await import("@/app/api/campaigns/[id]/test-send/route");
const { auth } = await import("@clerk/nextjs/server");
const { resolveViewer } = await import("@/lib/viewer");
const { checkOutbound } = await import("@/lib/outbound-gate-store");
const { recordUsage } = await import("@/lib/usage-store");
const { rateLimitDurable } = await import("@/lib/rate-limit-store");
const { getCampaign } = await import("@/lib/campaign-send");
const { createCampaignDeliverer, isLiveDeliveryMode } = await import("@/lib/deliver");

type Verdict = Awaited<ReturnType<typeof checkOutbound>>;

type ClerkAuth = Awaited<ReturnType<typeof auth>>;

const NOW = new Date("2026-11-11T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const trialStartedToday = {
  plan: "trial",
  trialStartedAt: NOW,
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  currentPeriodEnd: null,
} satisfies WorkspaceBilling;

const trialStartedLongAgo = {
  ...trialStartedToday,
  trialStartedAt: new Date(NOW.getTime() - 90 * DAY),
} satisfies WorkspaceBilling;

const noUsage = { tickets: 0, subscribers: 0 };
const active = entitlement(trialStartedToday, noUsage, NOW);
const expired = entitlement(trialStartedLongAgo, noUsage, NOW);

const allowed = { ok: true, monthlyRemaining: 480 } satisfies Verdict;

/** What checkOutbound answers for the expired trial, built from the real rules. */
function refusedFor(e: typeof expired): Verdict {
  const decision = decideOutbound({
    kind: "test_send",
    paused: false,
    entitlement: e,
    usedThisMonth: 0,
  });
  if (decision.ok) throw new Error("the expired fixture was allowed to send");
  return {
    ok: false,
    refusal: decision.refusal,
    message: describeOutboundRefusal(decision.refusal, "hello@postbox.test"),
    status: refusalStatus(decision.refusal),
  };
}

const workspace = {
  id: 42,
  name: "Bakery",
  senderEmail: null,
  legalName: "Open Door Bakery Ltd",
  postalAddress: "1 High Street, Edinburgh",
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: null,
} satisfies Partial<Workspace> as Workspace;

const campaign = {
  id: 5,
  subject: "November news",
  preheader: null,
  templateKey: "postcard",
  body: "Hello from the bakery.",
  heroImageUrl: null,
  heroImageAlt: null,
  products: null,
} satisfies Partial<Campaign> as Campaign;

const viewer = {
  isAdmin: false,
  email: "owner@bakery.example",
  workspace,
  agentEmail: "owner@bakery.example",
  agentRole: "owner",
} satisfies Viewer;

const limiterAllows = {
  ok: true,
  remaining: 5,
  limit: 6,
  retryAfterSeconds: 0,
} satisfies RateLimitResult;

const deliver = vi.fn<CampaignDeliverer>(async () => ({ id: "msg_1" }));

function send() {
  return POST(
    new Request("http://postbox.test/api/campaigns/5/test-send", { method: "POST" }),
    { params: Promise.resolve({ id: "5" }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CAMPAIGN_FROM_ADDRESS = "news@mail.postbox.test";
  vi.mocked(auth).mockResolvedValue(
    { userId: "user_1" } satisfies Partial<ClerkAuth> as ClerkAuth,
  );
  vi.mocked(resolveViewer).mockResolvedValue(viewer);
  vi.mocked(rateLimitDurable).mockResolvedValue(limiterAllows);
  vi.mocked(getCampaign).mockResolvedValue(campaign);
  vi.mocked(createCampaignDeliverer).mockReturnValue(deliver);
  vi.mocked(isLiveDeliveryMode).mockReturnValue(true);
});

describe("the fixtures are the states they claim to be", () => {
  it("a trial started today may send; one started 90 days ago may not", () => {
    expect(active.maySendCampaigns).toBe(true);
    expect(expired.maySendCampaigns).toBe(false);
    expect(expired.blockedReason).toBe("trial_expired");
  });
});

describe("POST /api/campaigns/:id/test-send", () => {
  it("asks the gate as a test send, and sends when it says yes", async () => {
    vi.mocked(checkOutbound).mockResolvedValue(allowed);

    const res = await send();

    expect(res.status).toBe(200);
    expect(checkOutbound).toHaveBeenCalledWith(42, "test_send");
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("shows the logo real recipients will get", async () => {
    const key = "0123456789abcdef0123456789abcdef";
    vi.mocked(checkOutbound).mockResolvedValue(allowed);
    vi.mocked(resolveViewer).mockResolvedValue({
      ...viewer,
      workspace: { ...workspace, brandLogo: { light: { key, width: 648, height: 198 } } },
    });
    await send();
    expect(deliver.mock.calls[0]![0].html).toContain(`src="https://postbox.test/logo/${key}.png"`);
  });

  it("is from the address real recipients will see, the workspace's own when it has one", async () => {
    vi.mocked(checkOutbound).mockResolvedValue(allowed);
    await send();
    vi.mocked(resolveViewer).mockResolvedValue({
      ...viewer,
      workspace: { ...workspace, senderEmail: "hello@bakery.example" },
    });
    await send();
    const ours = "Bakery <news@mail.postbox.test>";
    expect(deliver.mock.calls.map(([email]) => [email.from, email.backupFrom])).toEqual([
      [ours, null],
      ["Bakery <hello@bakery.example>", ours],
    ]);
  });

  it("refuses with a 402 and the account holder's wording when the trial has ended", async () => {
    vi.mocked(checkOutbound).mockResolvedValue(refusedFor(expired));

    const res = await send();
    const body = (await res.json()) as { error?: string };

    expect(res.status).toBe(402);
    expect(body.error).toBe(describeBlock("trial_expired"));
    expect(deliver).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("counts a transmitted test toward the workspace's month", async () => {
    // It leaves through the campaign deliverer, which counts only the
    // provider's day; without this a test send was an email nobody billed.
    vi.mocked(checkOutbound).mockResolvedValue(allowed);

    await send();

    expect(recordUsage).toHaveBeenCalledWith(42, "emails_sent", 1);
  });

  it("does not count a test that log mode never transmitted", async () => {
    vi.mocked(checkOutbound).mockResolvedValue(allowed);
    vi.mocked(isLiveDeliveryMode).mockReturnValue(false);

    await send();

    expect(recordUsage).not.toHaveBeenCalled();
  });
});
