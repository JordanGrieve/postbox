import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, Workspace } from "@/db/schema";
import type { Viewer } from "@/lib/viewer";
import type { TeamMember } from "@/lib/team";
import type { RateLimitResult } from "@/lib/rate-limit";
import type { Entitlement } from "@/lib/trial";

/**
 * Settings → Team's invite action, run (28 Nov 2026).
 *
 *  - a trial has three seats, so a trial can invite;
 *  - an invite is written with its 48-hour expiry;
 *  - inviting an address already pending here renews it instead of being
 *    refused, and "Resend invite" on a row does the same, for this team's
 *    rows only;
 *  - every invite and re-send counts against a durable per-workspace limit,
 *    and a refused one writes nothing and emails nobody.
 */

class Redirect extends Error {
  constructor(public to: string) {
    super(`redirect ${to}`);
  }
}

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(), cookies: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), currentUser: vi.fn() }));

const h = vi.hoisted(() => {
  return {
    viewer: vi.fn(),
    listTeam: vi.fn(),
    agentByEmail: vi.fn(),
    entitlement: vi.fn(),
    rateLimit: vi.fn(),
    record: vi.fn(),
    renew: vi.fn(),
    invite: vi.fn(),
    checkOutbound: vi.fn(),
    add: vi.fn(),
  };
});

vi.mock("@/db", () => ({ db: {} }));
// The insert that counts seats itself: tests/db/team-seats.test.ts runs it.
vi.mock("@/lib/team-store", () => ({ addInviteWithinSeats: h.add }));
type Added = Awaited<ReturnType<typeof import("@/lib/team-store").addInviteWithinSeats>>;
vi.mock("@/lib/viewer", () => ({ resolveViewer: h.viewer }));
vi.mock("../app/(dashboard)/settings/team/queries", () => ({ listTeam: h.listTeam }));
vi.mock("@/lib/data", () => ({ getAgentByEmail: h.agentByEmail }));
vi.mock("@/lib/billing-query", () => ({ getWorkspaceEntitlement: h.entitlement }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: h.rateLimit }));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: h.record }));
vi.mock("@/lib/email", () => ({ sendInviteEmail: h.invite }));
// Whether this workspace may send right now (an operator's pause). Allowed
// here; tests/outbound-gate-wiring.test.ts owns the refusal.
vi.mock("@/lib/outbound-gate-store", () => ({ checkOutbound: h.checkOutbound }));
type Verdict = Awaited<ReturnType<typeof import("@/lib/outbound-gate-store").checkOutbound>>;
vi.mock("@/lib/workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace")>()),
  renewInvite: h.renew,
}));

const { inviteTeammateAction, resendTeammateInviteAction } = await import(
  "../app/(dashboard)/settings/team/actions"
);
const { seatsForPlan, TRIAL_SEATS } = await import("@/lib/pricing");
const { hashInviteSecret } = await import("@/lib/invite-link");

const HOUR = 60 * 60 * 1000;

const workspace = { id: 3, name: "Open Door Bakery" } satisfies Partial<Workspace> as Workspace;
const owner = {
  id: 1,
  email: "emma@opendoorbakery.co.uk",
  pending: false,
  expired: false,
  role: "owner",
} satisfies TeamMember;
const late = {
  id: 2,
  email: "late@opendoorbakery.co.uk",
  pending: true,
  expired: true,
  role: "member",
} satisfies TeamMember;

const entitled = (plan: Entitlement["plan"]) =>
  ({
    plan,
    onTrial: plan === "trial",
    comped: false,
    mayReceive: true,
    maySendCampaigns: true,
    daysLeft: plan === "trial" ? 30 : null,
    blockedReason: null,
  }) satisfies Entitlement;

const allowed = { ok: true, limit: 20, remaining: 19, retryAfterSeconds: 0 } satisfies RateLimitResult;
/** What a renewal hands back for its email. */
const RENEWED_SECRET = "ef".repeat(32);

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

async function landing(run: Promise<void>): Promise<URLSearchParams> {
  try {
    await run;
  } catch (err) {
    if (err instanceof Redirect) return new URL(err.to, "https://postbox.test").searchParams;
    throw err;
  }
  throw new Error("the action returned without redirecting");
}

beforeEach(() => {
  vi.clearAllMocks();
  h.viewer.mockResolvedValue({
    isAdmin: false,
    email: owner.email,
    workspace,
    agentEmail: owner.email,
    agentRole: "owner",
  } satisfies Viewer);
  h.listTeam.mockResolvedValue([owner] satisfies TeamMember[]);
  h.agentByEmail.mockResolvedValue(null satisfies Agent | null);
  h.entitlement.mockResolvedValue(entitled("trial"));
  h.rateLimit.mockResolvedValue(allowed);
  h.record.mockResolvedValue(null satisfies string | null);
  h.checkOutbound.mockResolvedValue({ ok: true, monthlyRemaining: null } satisfies Verdict);
  h.renew.mockResolvedValue({
    agent: { id: late.id } satisfies Partial<Agent> as Agent,
    secret: RENEWED_SECRET,
  } satisfies Awaited<ReturnType<typeof import("@/lib/workspace").renewInvite>>);
  h.invite.mockResolvedValue({ sent: true });
  h.add.mockResolvedValue("added" satisfies Added);
});

describe("seats on trial", () => {
  it("are TRIAL_SEATS, three, with Business named as the way to more", () => {
    expect(TRIAL_SEATS).toBe(3);
    expect(seatsForPlan("trial")).toEqual({
      allowed: 3,
      upgradeTo: { name: "Business", seats: 10 },
    });
    // The paid plans are unchanged.
    expect(seatsForPlan("starter").allowed).toBe(1);
    expect(seatsForPlan("growth").allowed).toBe(3);
  });

  it("let a trial invite a second person", async () => {
    const q = await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    expect(q.get("error")).toBeNull();
    expect(h.add).toHaveBeenCalledTimes(1);
    expect(h.add).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: workspace.id, limit: TRIAL_SEATS }),
    );
  });

  it("leave the pricing FAQ true about moving to fewer seats", () => {
    // A three-person trial choosing Starter is now the everyday case. The
    // Team page keeps everyone and refuses only new invites; the FAQ said
    // people would be asked to remove somebody first, which nothing does.
    const pricing = readFileSync(join(process.cwd(), "app/pricing/page.tsx"), "utf8");
    expect(pricing).not.toMatch(/asked to remove people first/);
    expect(pricing).toMatch(/fewer seats signs nobody out/);
  });

  it("still stop a trial at three", async () => {
    h.listTeam.mockResolvedValue([
      owner,
      { ...owner, id: 5, email: "a@opendoorbakery.co.uk", role: "member" },
      { ...owner, id: 6, email: "b@opendoorbakery.co.uk", role: "member" },
    ] satisfies TeamMember[]);
    const q = await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    expect(q.get("error")).toMatch(/3 people/);
    expect(h.add).not.toHaveBeenCalled();
  });
});

describe("losing the last seat to another invite sent at the same moment", () => {
  it("emails nobody, and says so", async () => {
    for (const lost of ["full", "busy"] as const satisfies readonly Added[]) {
      h.add.mockResolvedValue(lost);
      const q = await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
      expect(q.get("error")).toBeTruthy();
      expect(q.get("notice")).toBeNull();
    }
    expect(h.invite).not.toHaveBeenCalled();
  });

  it("corrects the access log, which had already said they were invited", async () => {
    for (const lost of ["already", "full", "busy"] as const satisfies readonly Added[]) {
      h.record.mockClear();
      h.add.mockResolvedValue(lost);
      await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
      const said = h.record.mock.calls.map((c) => String(c[1]));
      expect(said).toHaveLength(2);
      expect(said[0]).toBe("Team: invited sam@opendoorbakery.co.uk");
      // "already" holds a live invite, so the log must not say otherwise.
      expect(said[1]).toMatch(
        lost === "already"
          ? /second invite to sam@opendoorbakery\.co\.uk was not needed/
          : /sam@opendoorbakery\.co\.uk was not invited after all/,
      );
    }
  });

  it("adds no correction when the invite was written", async () => {
    await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    expect(h.record).toHaveBeenCalledTimes(1);
  });

  it("the loser of two overlapping invites to one address says they were invited, and emails nobody", async () => {
    h.add.mockResolvedValue("already" satisfies Added);
    const q = await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    expect(q.get("error")).toBeNull();
    expect(q.get("notice")).toMatch(/invited a moment ago/);
    expect(h.invite).not.toHaveBeenCalled();
  });
});

describe("a new invite", () => {
  it("is written as a placeholder that expires in 48 hours", async () => {
    const before = Date.now();
    await landing(inviteTeammateAction(form({ email: "Sam@OpenDoorBakery.co.uk" })));
    const call = (h.add.mock.calls[0] as Parameters<typeof import("@/lib/team-store").addInviteWithinSeats>)[0];
    const row = { email: call.email, ...call.invite };
    expect(row.email).toBe("sam@opendoorbakery.co.uk");
    expect(String(row.clerkUserId)).toMatch(/^INVITE_/);
    const at = row.inviteExpiresAt.getTime();
    expect(at).toBeGreaterThanOrEqual(before + 48 * HOUR);
    expect(at).toBeLessThanOrEqual(Date.now() + 48 * HOUR);
    expect(h.invite).toHaveBeenCalledTimes(1);
  });

  it("sends the teammate's own invite, not the owner's 'Set up your inbox'", async () => {
    // Until 28 Nov 2026 a teammate got the email written for a business
    // owner setting up a workspace from nothing.
    await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    expect(h.invite).toHaveBeenCalledWith(expect.objectContaining({ kind: "teammate" }));
  });

  it("stores only the hash of the link's secret, and the email carries the secret", async () => {
    // The claim needs both the verified address and this secret (28 Nov 2026).
    const q = await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    const row = (h.add.mock.calls[0] as Parameters<typeof import("@/lib/team-store").addInviteWithinSeats>)[0].invite;
    const sent = (h.invite.mock.calls[0] as unknown[])[0] as { secret: string };
    expect(sent.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(row.inviteTokenHash).toBe(hashInviteSecret(sent.secret));
    expect(JSON.stringify(row)).not.toContain(sent.secret);
    // Nor in the page's URL afterwards.
    expect(q.toString()).not.toContain(sent.secret);
  });

  it("does not tell them to just sign up when the email fails: that claims nothing now", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.invite.mockRejectedValue(new Error("provider down"));
    const q = await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    expect(q.get("notice")).toMatch(/Resend invite/);
    expect(q.get("notice")).not.toMatch(/sign-up|sign up at/i);
  });
});

describe("inviting an address already pending here", () => {
  beforeEach(() => {
    h.listTeam.mockResolvedValue([owner, late] satisfies TeamMember[]);
  });

  it("renews that row and sends the email again, writing no second row", async () => {
    const q = await landing(inviteTeammateAction(form({ email: late.email })));
    expect(q.get("error")).toBeNull();
    expect(h.renew).toHaveBeenCalledWith(late.id, workspace.id);
    expect(h.add).not.toHaveBeenCalled();
    // With the renewal's new secret: the previous email's link is dead.
    expect(h.invite).toHaveBeenCalledWith(
      expect.objectContaining({ to: late.email, secret: RENEWED_SECRET }),
    );
    expect(q.get("notice")).toMatch(/new invite/i);
  });

  it("asks whether anyone ELSE holds the address, leaving its own row out", async () => {
    await landing(inviteTeammateAction(form({ email: late.email })));
    expect(h.agentByEmail).toHaveBeenCalledWith(late.email, { agentId: late.id });
  });

  it("is refused when someone else has been given the address meanwhile", async () => {
    h.agentByEmail.mockResolvedValue({ id: 99 } satisfies Partial<Agent> as Agent);
    const q = await landing(inviteTeammateAction(form({ email: late.email })));
    expect(q.get("error")).toBeTruthy();
    expect(h.renew).not.toHaveBeenCalled();
    expect(h.invite).not.toHaveBeenCalled();
  });
});

describe("Resend invite on a row", () => {
  beforeEach(() => {
    h.listTeam.mockResolvedValue([owner, late] satisfies TeamMember[]);
  });

  it("renews this team's pending row by its id", async () => {
    await landing(resendTeammateInviteAction(form({ agentId: String(late.id) })));
    expect(h.renew).toHaveBeenCalledWith(late.id, workspace.id);
    expect(h.invite).toHaveBeenCalledWith(expect.objectContaining({ to: late.email }));
  });

  it("does nothing for an id that is not a pending row of this team", async () => {
    for (const id of ["999", String(owner.id), "abc"]) {
      const q = await landing(resendTeammateInviteAction(form({ agentId: id })));
      expect(q.get("error")).toBeTruthy();
    }
    expect(h.renew).not.toHaveBeenCalled();
    expect(h.invite).not.toHaveBeenCalled();
    expect(h.rateLimit).not.toHaveBeenCalled();
  });
});

describe("invites are rate limited per workspace", () => {
  it("counts each invite in this workspace's durable bucket", async () => {
    await landing(inviteTeammateAction(form({ email: "sam@opendoorbakery.co.uk" })));
    expect(h.rateLimit).toHaveBeenCalledWith(
      "team-invite:ws:3",
      expect.objectContaining({ max: expect.any(Number), windowMs: expect.any(Number) }),
    );
  });

  it("refuses past the limit: no row, no renewal, no email, no audit", async () => {
    h.rateLimit.mockResolvedValue({ ...allowed, ok: false, remaining: 0, retryAfterSeconds: 3600 });
    h.listTeam.mockResolvedValue([owner, late] satisfies TeamMember[]);
    for (const email of ["sam@opendoorbakery.co.uk", late.email]) {
      const q = await landing(inviteTeammateAction(form({ email })));
      expect(q.get("error")).toMatch(/too many invites/i);
    }
    expect(h.add).not.toHaveBeenCalled();
    expect(h.renew).not.toHaveBeenCalled();
    expect(h.invite).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("does not spend the allowance on an address the form refused", async () => {
    await landing(inviteTeammateAction(form({ email: "not an address" })));
    expect(h.rateLimit).not.toHaveBeenCalled();
  });
});
