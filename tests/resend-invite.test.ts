import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Admin, Agent, Workspace } from "@/db/schema";

/**
 * The console's "Resend invite" gives the client's invite a fresh 48 hours
 * (28 Nov 2026), which is how an expired one is brought back. While it was
 * expired the address was free, so it refuses to renew one somebody else has
 * been given since: two claimable rows on one address would let the first
 * sign-in pick between two businesses.
 *
 * Also from 28 Nov 2026: the renewal writes a new link secret and the email
 * carries it (the old email's link stops working), and a TENANT's teammate
 * invite to the address no longer blocks it — it is withdrawn, recorded.
 *
 * And the invite's first sending, from the New account form: both pass the
 * workspace's plan, which decides the terms the email states (29 Dec 2026).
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
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), currentUser: vi.fn() }));

const h = vi.hoisted(() => ({
  requireAdminRow: vi.fn(),
  workspaceById: vi.fn(),
  pendingAgent: vi.fn(),
  agentByEmail: vi.fn(),
  renew: vi.fn(),
  withdraw: vi.fn(),
  record: vi.fn(),
  invite: vi.fn(),
  provision: vi.fn(),
}));

vi.mock("@/lib/viewer", () => ({
  requireAdmin: vi.fn(),
  requireAdminRow: h.requireAdminRow,
  ADMIN_WS_COOKIE: "pb_admin_ws",
}));
vi.mock("@/lib/admin-audit", () => ({ recordAdminAction: h.record }));
vi.mock("@/lib/data", () => ({
  getAgentByEmail: h.agentByEmail,
  getWorkspaceById: h.workspaceById,
  getPendingAgent: h.pendingAgent,
  deleteWorkspace: vi.fn(),
  rotateWorkspaceApiKey: vi.fn(),
  setSignupConfirmation: vi.fn(),
}));
vi.mock("@/lib/workspace", () => ({
  provisionWorkspace: h.provision,
  generateApiKey: vi.fn(),
  ownerClerkId: vi.fn(),
  renewInvite: h.renew,
  withdrawTeammateInvite: h.withdraw,
}));
vi.mock("@/lib/email", () => ({ sendInviteEmail: h.invite, sendAccessRequestAlert: vi.fn() }));
vi.mock("@/lib/admin", () => ({
  addAdmin: vi.fn(),
  findAdminByEmail: vi.fn(async () => null),
  getAdminById: vi.fn(),
  removeAdmin: vi.fn(),
}));

const { createClientAction, resendInviteAction } = await import("@/app/(admin)/admin/actions");

const operator = {
  id: 1,
  email: "operator@postbox.help",
  clerkUserId: "user_op",
  createdAt: new Date("2026-07-08T00:00:00Z"),
} satisfies Admin;
const workspace = { id: 27, name: "Willow", plan: "beta" } satisfies Partial<Workspace> as Workspace;
const pending = {
  id: 41,
  workspaceId: 27,
  clerkUserId: "INVITE_abc",
  email: "owner@willow.example",
  role: "owner",
  inviteExpiresAt: new Date(Date.now() - 60_000),
  // Sent before links carried a secret: migration 0035 marked it expired.
  inviteTokenHash: null,
} satisfies Agent;
const SECRET = "ab".repeat(32);
const renewed = {
  agent: { ...pending, inviteExpiresAt: new Date(), inviteTokenHash: "c".repeat(64) },
  secret: SECRET,
} satisfies Awaited<ReturnType<typeof import("@/lib/workspace").renewInvite>>;

/** Another workspace's pending teammate invite to the same address. */
const tenantInvite = {
  id: 77,
  workspaceId: 9,
  clerkUserId: "INVITE_tenant",
  email: "owner@willow.example",
  role: "member",
  inviteExpiresAt: new Date(Date.now() + 3_600_000),
  inviteTokenHash: "d".repeat(64),
} satisfies Agent;

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

async function landing(run: Promise<void>): Promise<string> {
  try {
    await run;
  } catch (err) {
    if (err instanceof Redirect) return err.to;
    throw err;
  }
  throw new Error("the action returned without redirecting");
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireAdminRow.mockResolvedValue(operator);
  h.workspaceById.mockImplementation(async (id: number) =>
    id === 27 ? workspace : ({ id, name: "Rival Café" } satisfies Partial<Workspace> as Workspace),
  );
  h.pendingAgent.mockResolvedValue(pending);
  h.agentByEmail.mockResolvedValue(null satisfies Agent | null);
  h.renew.mockResolvedValue(renewed);
  h.withdraw.mockResolvedValue(null satisfies Agent | null);
  h.record.mockResolvedValue(undefined);
  h.invite.mockResolvedValue({ sent: true } satisfies Awaited<ReturnType<typeof import("@/lib/email").sendInviteEmail>>);
});

describe("Resend invite", () => {
  it("renews the expired invite before emailing it again", async () => {
    const order: string[] = [];
    h.renew.mockImplementation(async () => {
      order.push("renew");
      return renewed;
    });
    h.invite.mockImplementation(async () => {
      order.push("email");
      return { sent: true };
    });
    const to = await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(h.renew).toHaveBeenCalledWith(41, 27);
    expect(order).toEqual(["renew", "email"]);
    expect(to).toContain("emailed=1");
  });

  it("emails the NEW link's secret, as the client's invite", async () => {
    await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(h.invite).toHaveBeenCalledWith(
      expect.objectContaining({ to: "owner@willow.example", kind: "client", secret: SECRET }),
    );
  });

  it("states the terms of the plan the workspace is on now", async () => {
    await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(h.invite).toHaveBeenCalledWith(expect.objectContaining({ plan: "beta" }));
  });

  it("never puts the secret in the console's URL", async () => {
    const to = await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(to).not.toContain(SECRET);
  });

  it("asks whether anyone ELSE holds the address, leaving this row out", async () => {
    await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(h.agentByEmail).toHaveBeenCalledWith("owner@willow.example", { agentId: 41 });
  });

  it("refuses to renew an address a signed-in member elsewhere has been given since", async () => {
    h.agentByEmail.mockResolvedValue({
      ...tenantInvite,
      clerkUserId: "user_member",
      inviteExpiresAt: null,
      inviteTokenHash: null,
    } satisfies Agent);
    const to = await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(to).toContain("/admin?error=");
    // Names no other workspace.
    expect(to).not.toContain("Rival");
    expect(h.withdraw).not.toHaveBeenCalled();
    expect(h.renew).not.toHaveBeenCalled();
    expect(h.invite).not.toHaveBeenCalled();
  });

  it("withdraws a tenant's teammate invite to the address, recorded first, then renews", async () => {
    const order: string[] = [];
    h.agentByEmail.mockResolvedValueOnce(tenantInvite).mockResolvedValueOnce(null);
    h.record.mockImplementation(async () => {
      order.push("record");
    });
    h.withdraw.mockImplementation(async () => {
      order.push("withdraw");
      return tenantInvite;
    });
    h.renew.mockImplementation(async () => {
      order.push("renew");
      return renewed;
    });
    const to = await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(order).toEqual(["record", "withdraw", "renew"]);
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "invite_withdrawn",
        actorAdminId: 1,
        targetId: 9,
        targetLabel: "Rival Café",
      }),
    );
    expect(h.withdraw).toHaveBeenCalledWith(77);
    expect(to).toContain("emailed=1");
  });

  it("sends nothing when there is no invite left to renew", async () => {
    h.renew.mockResolvedValue(null);
    const to = await landing(resendInviteAction(form({ workspaceId: "27" })));
    expect(to).toContain("/admin?error=");
    expect(h.invite).not.toHaveBeenCalled();
  });
});

describe("New account", () => {
  const fields = { name: "Willow", email: "owner@willow.example" };

  beforeEach(() => {
    h.provision.mockResolvedValue({
      workspace,
      agent: pending,
      inviteSecret: SECRET,
    } satisfies Awaited<ReturnType<typeof import("@/lib/workspace").provisionWorkspace>>);
  });

  it("with Beta tester ticked, creates it on the beta, records that, and says so in the invite", async () => {
    const to = await landing(createClientAction(form({ ...fields, plan: "beta" })));
    expect(h.provision).toHaveBeenCalledWith(expect.objectContaining({ plan: "beta" }));
    expect(h.invite).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "client", plan: "beta" }),
    );
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "workspace_created",
        detail: "owner owner@willow.example, beta tester",
      }),
    );
    expect(to).toContain("emailed=1");
  });

  it.each([
    ["left unticked", fields],
    ["sent a paid plan the form does not offer", { ...fields, plan: "business" }],
  ])("%s, starts on the trial", async (_, sent) => {
    await landing(createClientAction(form(sent)));
    expect(h.provision).toHaveBeenCalledWith(expect.objectContaining({ plan: "trial" }));
    expect(h.invite).toHaveBeenCalledWith(expect.objectContaining({ plan: "trial" }));
  });
});
