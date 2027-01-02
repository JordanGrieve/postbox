import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Admin, Workspace } from "@/db/schema";
import { TRIAL_DAYS } from "@/lib/pricing";
import { extendedTrialStart, isTrialExtension, trialEndsAt } from "@/lib/trial";

/**
 * The operator console's kill switch and trial controls (28 Nov 2026).
 *
 * Before these, the only answer to a tenant abusing the shared sending
 * reputation was deleting their workspace — and their customers' enquiries
 * with it — and a beta tester's trial could not be extended or comped except
 * in SQL. The real Server Actions run here, with their IO stood in for.
 */

class Redirected extends Error {
  constructor(public url: string) {
    super(`redirect ${url}`);
  }
}

// Typed, so every fixture handed to them is checked against the real row
// (AGENTS.md, "Never cast a fixture": a bare vi.fn() takes anything).
const h = vi.hoisted(() => ({
  requireAdminRow: vi.fn<() => Promise<Admin>>(),
  recordAdminAction: vi.fn(),
  getWorkspaceById: vi.fn<(id: number) => Promise<Workspace | null>>(),
  pauseWorkspaceSending: vi.fn(),
  resumeWorkspaceSending: vi.fn(),
  setTrialStart: vi.fn(),
  compPlan: vi.fn(),
  returnToTrial: vi.fn(),
  order: [] as string[],
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirected(url);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/viewer", () => ({
  requireAdminRow: h.requireAdminRow,
  requireAdmin: vi.fn(),
  ADMIN_WS_COOKIE: "pb_admin_ws",
}));
vi.mock("@/lib/admin-audit", () => ({ recordAdminAction: h.recordAdminAction }));
vi.mock("@/lib/data", () => ({ getWorkspaceById: h.getWorkspaceById }));
vi.mock("@/lib/sending-pause", () => ({
  PAUSE_REASON_MAX: 500,
  pauseWorkspaceSending: h.pauseWorkspaceSending,
  resumeWorkspaceSending: h.resumeWorkspaceSending,
}));
vi.mock("@/lib/trial-controls", () => ({
  setTrialStart: h.setTrialStart,
  compPlan: h.compPlan,
  returnToTrial: h.returnToTrial,
}));
// Imported by the actions module for its other actions; not reached here.
vi.mock("@/lib/admin", () => ({}));
vi.mock("@/lib/impersonation", () => ({}));
vi.mock("@/lib/workspace", () => ({}));
vi.mock("@/lib/bug-reports", () => ({}));
vi.mock("@/lib/email", () => ({}));
vi.mock("@/lib/config", () => ({}));
vi.mock("@/lib/http", () => ({}));
vi.mock("@/lib/access-requests", () => ({}));

const {
  pauseSendingAction,
  resumeSendingAction,
  extendTrialAction,
  compPlanAction,
  returnToTrialAction,
} = await import("@/app/(admin)/admin/actions");

const NOW = new Date("2026-11-28T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const actor = {
  id: 1,
  email: "jordan@postbox.test",
  clerkUserId: "user_1",
  createdAt: new Date("2026-01-01T00:00:00Z"),
} satisfies Admin;

const base = {
  id: 7,
  name: "New Tester",
  apiKey: "cli_test",
  inboundEmail: "tester@inbound.postbox.test",
  sendingEmail: "hello@tester.test",
  senderEmail: null,
  accent: "light",
  legalName: null,
  postalAddress: null,
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: null,
  plan: "trial",
  trialStartedAt: new Date(NOW.getTime() - 25 * DAY),
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  currentPeriodEnd: null,
  requireSignupConfirmation: false,
  sendingPausedAt: null,
  sendingPausedReason: null,
  setupAskedAt: null,
  siteBuilder: null,
  createdAt: new Date(NOW.getTime() - 25 * DAY),
} satisfies Workspace;

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

async function redirectOf(p: Promise<void>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "the action did not redirect").toBeInstanceOf(Redirected);
  return (err as Redirected).url;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.order.length = 0;
  h.requireAdminRow.mockResolvedValue(actor);
  h.recordAdminAction.mockImplementation(async () => {
    h.order.push("record");
  });
  h.getWorkspaceById.mockResolvedValue(base);
  h.pauseWorkspaceSending.mockImplementation(async () => {
    h.order.push("pause");
    return { id: 7, name: "New Tester", sendingPausedAt: NOW };
  });
  h.resumeWorkspaceSending.mockImplementation(async () => {
    h.order.push("resume");
    return { id: 7, name: "New Tester" };
  });
  h.setTrialStart.mockImplementation(async () => {
    h.order.push("extend");
    return { id: 7, name: "New Tester", plan: "trial", trialStartedAt: NOW };
  });
  h.compPlan.mockImplementation(async () => {
    h.order.push("comp");
    return { id: 7, name: "New Tester", plan: "growth", trialStartedAt: NOW };
  });
  h.returnToTrial.mockImplementation(async () => {
    h.order.push("untrial");
    return { id: 7, name: "New Tester", plan: "trial", trialStartedAt: NOW };
  });
});

describe("extendedTrialStart", () => {
  it("adds the days to the current end of a running trial", () => {
    const start = new Date(NOW.getTime() - 25 * DAY); // 5 days left
    const ends = trialEndsAt(extendedTrialStart(start, 7, NOW));
    expect(ends.getTime() - NOW.getTime()).toBe(12 * DAY);
  });

  it("adds them to today when the trial has already ended", () => {
    const start = new Date(NOW.getTime() - 90 * DAY);
    const ends = trialEndsAt(extendedTrialStart(start, 14, NOW));
    expect(ends.getTime() - NOW.getTime()).toBe(14 * DAY);
  });

  it("restart begins a whole new trial today", () => {
    const start = new Date(NOW.getTime() - 90 * DAY);
    expect(extendedTrialStart(start, "restart", NOW)).toEqual(NOW);
    expect(trialEndsAt(extendedTrialStart(start, "restart", NOW)).getTime() - NOW.getTime()).toBe(
      TRIAL_DAYS * DAY,
    );
  });

  it("never shortens a trial with longer left", () => {
    const start = new Date(NOW.getTime() - 10 * DAY); // 20 days left
    const ends = trialEndsAt(extendedTrialStart(start, 7, NOW));
    expect(ends.getTime() - NOW.getTime()).toBe(27 * DAY);
  });

  it("accepts only the offered lengths", () => {
    expect(isTrialExtension("7")).toBe(7);
    expect(isTrialExtension("30")).toBe(30);
    expect(isTrialExtension("restart")).toBe("restart");
    expect(isTrialExtension("365")).toBeNull();
    expect(isTrialExtension("")).toBeNull();
  });
});

describe("pausing sending", () => {
  it("records who and why BEFORE pausing, then pauses", async () => {
    const url = await redirectOf(
      pauseSendingAction(form({ workspaceId: "7", reason: "Bought list on the signup form" })),
    );

    expect(h.requireAdminRow).toHaveBeenCalled();
    expect(h.recordAdminAction).toHaveBeenCalledWith({
      action: "workspace_sending_paused",
      actorAdminId: 1,
      actorEmail: "jordan@postbox.test",
      targetId: 7,
      targetLabel: "New Tester",
      detail: "Bought list on the signup form",
    });
    expect(h.pauseWorkspaceSending).toHaveBeenCalledWith(7, "Bought list on the signup form");
    expect(h.order).toEqual(["record", "pause"]);
    expect(url).toContain("paused=New%20Tester");
  });

  it("refuses without a reason, recording and pausing nothing", async () => {
    const url = await redirectOf(pauseSendingAction(form({ workspaceId: "7", reason: "  " })));
    expect(url).toContain("error=");
    expect(h.recordAdminAction).not.toHaveBeenCalled();
    expect(h.pauseWorkspaceSending).not.toHaveBeenCalled();
  });

  it("refuses a workspace that is already paused", async () => {
    h.getWorkspaceById.mockResolvedValue({ ...base, sendingPausedAt: NOW, sendingPausedReason: "x" });
    await redirectOf(pauseSendingAction(form({ workspaceId: "7", reason: "again" })));
    expect(h.recordAdminAction).not.toHaveBeenCalled();
    expect(h.pauseWorkspaceSending).not.toHaveBeenCalled();
  });

  it("does nothing for a caller who is not an operator", async () => {
    h.requireAdminRow.mockImplementation(async () => {
      throw new Redirected("/inbox");
    });
    expect(await redirectOf(pauseSendingAction(form({ workspaceId: "7", reason: "x" })))).toBe(
      "/inbox",
    );
    expect(h.recordAdminAction).not.toHaveBeenCalled();
    expect(h.pauseWorkspaceSending).not.toHaveBeenCalled();
  });

  it("resuming needs a reason too, and is recorded before it happens", async () => {
    h.getWorkspaceById.mockResolvedValue({ ...base, sendingPausedAt: NOW, sendingPausedReason: "x" });

    await redirectOf(resumeSendingAction(form({ workspaceId: "7", reason: "" })));
    expect(h.resumeWorkspaceSending).not.toHaveBeenCalled();

    const url = await redirectOf(
      resumeSendingAction(form({ workspaceId: "7", reason: "Client removed the list" })),
    );
    expect(h.recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "workspace_sending_resumed", detail: "Client removed the list" }),
    );
    expect(h.order).toEqual(["record", "resume"]);
    expect(url).toContain("resumed=");
  });
});

describe("extending a trial", () => {
  it("moves the trial start so it ends seven days later, and says so in the log", async () => {
    const url = await redirectOf(extendTrialAction(form({ workspaceId: "7", extension: "7" })));

    const expected = extendedTrialStart(base.trialStartedAt, 7, NOW);
    expect(h.setTrialStart).toHaveBeenCalledWith(7, expected);
    const logged = h.recordAdminAction.mock.calls[0][0] as { action: string; detail: string };
    expect(logged.action).toBe("workspace_trial_extended");
    expect(logged.detail).toMatch(/^\+7 days; trial now ends .+ \(was .+\)$/);
    expect(h.order).toEqual(["record", "extend"]);
    expect(url).toContain("extended=");
  });

  it("refuses a workspace that is not on the trial", async () => {
    h.getWorkspaceById.mockResolvedValue({ ...base, plan: "growth" });
    await redirectOf(extendTrialAction(form({ workspaceId: "7", extension: "7" })));
    expect(h.setTrialStart).not.toHaveBeenCalled();
    expect(h.recordAdminAction).not.toHaveBeenCalled();
  });

  it("refuses a length that was not offered", async () => {
    await redirectOf(extendTrialAction(form({ workspaceId: "7", extension: "365" })));
    expect(h.setTrialStart).not.toHaveBeenCalled();
  });
});

describe("comping a plan", () => {
  it("refuses while a live Stripe subscription exists", async () => {
    h.getWorkspaceById.mockResolvedValue({
      ...base,
      plan: "starter",
      stripeSubscriptionId: "sub_live",
      subscriptionStatus: "active",
    });
    const url = await redirectOf(compPlanAction(form({ workspaceId: "7", plan: "growth" })));
    expect(decodeURIComponent(url)).toMatch(/live Stripe subscription/);
    expect(h.recordAdminAction).not.toHaveBeenCalled();
    expect(h.compPlan).not.toHaveBeenCalled();
  });

  it("puts a trial on a paid plan with nothing to pay, recorded first", async () => {
    const url = await redirectOf(compPlanAction(form({ workspaceId: "7", plan: "growth" })));
    expect(h.compPlan).toHaveBeenCalledWith(7, "growth");
    expect(h.recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "workspace_plan_comped" }),
    );
    expect(h.order).toEqual(["record", "comp"]);
    expect(url).toContain("comped=");
  });

  it("makes a trial a beta tester the same way, recorded first", async () => {
    const url = await redirectOf(compPlanAction(form({ workspaceId: "7", plan: "beta" })));
    expect(h.recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "workspace_plan_comped",
        detail: "Beta tester, free, no Stripe subscription (was trial)",
      }),
    );
    expect(h.compPlan).toHaveBeenCalledWith(7, "beta");
    expect(h.order).toEqual(["record", "comp"]);
    expect(decodeURIComponent(url)).toContain("plan=Beta tester");
  });

  it("will not make a paying workspace a beta tester", async () => {
    h.getWorkspaceById.mockResolvedValue({ ...base, plan: "growth", stripeSubscriptionId: "sub_live" });
    await redirectOf(compPlanAction(form({ workspaceId: "7", plan: "beta" })));
    expect(h.compPlan).not.toHaveBeenCalled();
    expect(h.recordAdminAction).not.toHaveBeenCalled();
  });

  it("refuses a plan id that does not exist", async () => {
    await redirectOf(compPlanAction(form({ workspaceId: "7", plan: "enterprise" })));
    expect(h.compPlan).not.toHaveBeenCalled();
  });
});

describe("returning a comped workspace to trial", () => {
  it("does it for a comped workspace", async () => {
    h.getWorkspaceById.mockResolvedValue({ ...base, plan: "growth" });
    await redirectOf(returnToTrialAction(form({ workspaceId: "7" })));
    expect(h.returnToTrial).toHaveBeenCalledWith(7);
    expect(h.order).toEqual(["record", "untrial"]);
  });

  it("does it for a beta tester, and the record does not call them comped", async () => {
    h.getWorkspaceById.mockResolvedValue({ ...base, plan: "beta" });
    await redirectOf(returnToTrialAction(form({ workspaceId: "7" })));
    expect(h.returnToTrial).toHaveBeenCalledWith(7);
    const logged = h.recordAdminAction.mock.calls[0][0] as { detail: string };
    expect(logged.detail).toMatch(/^was a beta tester; trial ends /);
  });

  it("refuses a workspace paying through Stripe, and one already on the trial", async () => {
    h.getWorkspaceById.mockResolvedValue({ ...base, plan: "growth", stripeSubscriptionId: "sub_live" });
    await redirectOf(returnToTrialAction(form({ workspaceId: "7" })));
    h.getWorkspaceById.mockResolvedValue(base);
    await redirectOf(returnToTrialAction(form({ workspaceId: "7" })));
    expect(h.returnToTrial).not.toHaveBeenCalled();
    expect(h.recordAdminAction).not.toHaveBeenCalled();
  });
});
