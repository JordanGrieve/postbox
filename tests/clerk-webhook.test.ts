import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { Agent } from "@/db/schema";
import type { EmailSync, RemovedClerkUser } from "@/lib/clerk-sync";

/**
 * POST /api/webhooks/clerk (28 Nov 2026).
 *
 * Before it, a deleted Clerk login kept its agent row — still sent every
 * new-ticket notification, its address still refused by every other
 * workspace — and an address changed in Clerk never reached the row.
 *
 * The route is signed with Svix like the Resend webhooks and uses the same
 * verifier (lib/svix.ts), so these requests are signed for real rather than
 * the verifier being stubbed: a test that mocked the check could not notice
 * the check being skipped.
 */

const SECRET = `whsec_${Buffer.from("clerk-webhook-test-secret").toString("base64")}`;

function signed(payload: unknown, secret = SECRET): Request {
  const body = JSON.stringify(payload);
  const id = "msg_2abc";
  const ts = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const sig = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  return new Request("https://postbox.test/api/webhooks/clerk", {
    method: "POST",
    headers: { "svix-id": id, "svix-timestamp": ts, "svix-signature": `v1,${sig}` },
    body,
  });
}

const sync = vi.hoisted(() => ({ remove: vi.fn(), syncEmail: vi.fn(), currentEmail: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/clerk-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/clerk-sync")>()),
  removeClerkUser: sync.remove,
  syncClerkUserEmail: sync.syncEmail,
  currentVerifiedEmail: sync.currentEmail,
}));
type CurrentEmail = Awaited<ReturnType<typeof import("@/lib/clerk-sync").currentVerifiedEmail>>;

const { POST } = await import("@/app/api/webhooks/clerk/route");

const userUpdated = (status: string, address = "New@Bakery.example") => ({
  type: "user.updated",
  data: {
    id: "user_2abc",
    primary_email_address_id: "idn_primary",
    email_addresses: [
      { id: "idn_old", email_address: "old@bakery.example", verification: { status: "verified" } },
      { id: "idn_primary", email_address: address, verification: { status } },
    ],
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", SECRET);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  sync.remove.mockResolvedValue({
    workspaceId: 3,
    promotedOwner: false,
    noMembersLeft: false,
    adminUnlinked: false,
  } satisfies RemovedClerkUser);
  sync.syncEmail.mockResolvedValue("updated" satisfies EmailSync);
  // What Clerk holds now: the same address the event carries, unless a test
  // says otherwise.
  sync.currentEmail.mockResolvedValue("new@bakery.example" satisfies CurrentEmail);
});
afterEach(() => vi.unstubAllEnvs());

describe("who may call it", () => {
  it("fails closed with 503 when no signing secret is set, before reading", async () => {
    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", "");
    const req = signed({ type: "user.deleted", data: { id: "user_2abc" } });
    const text = vi.spyOn(req, "text");
    const res = await POST(req);
    expect(res.status).toBe(503);
    expect(text).not.toHaveBeenCalled();
    expect(sync.remove).not.toHaveBeenCalled();
  });

  it("refuses a request signed with any other secret", async () => {
    const other = `whsec_${Buffer.from("somebody-else").toString("base64")}`;
    const res = await POST(signed({ type: "user.deleted", data: { id: "user_2abc" } }, other));
    expect(res.status).toBe(400);
    expect(sync.remove).not.toHaveBeenCalled();
  });
});

describe("user.deleted", () => {
  it("removes that user's agent rows", async () => {
    const res = await POST(signed({ type: "user.deleted", data: { id: "user_2abc", deleted: true } }));
    expect(res.status).toBe(200);
    expect(sync.remove).toHaveBeenCalledWith("user_2abc");
  });

  it("is retried when the removal fails", async () => {
    sync.remove.mockRejectedValue(new Error("connection reset"));
    const res = await POST(signed({ type: "user.deleted", data: { id: "user_2abc" } }));
    expect(res.status).toBe(500);
  });
});

describe("user.updated", () => {
  it("syncs a verified primary address, lower-cased", async () => {
    const res = await POST(signed(userUpdated("verified")));
    expect(res.status).toBe(200);
    expect(sync.syncEmail).toHaveBeenCalledWith("user_2abc", "new@bakery.example");
  });

  it("never writes an unverified one", async () => {
    // The row's address is where notifications and invites go.
    const res = await POST(signed(userUpdated("unverified")));
    expect(res.status).toBe(200);
    expect(sync.syncEmail).not.toHaveBeenCalled();
  });

  it("writes the address Clerk holds now, not the one a late event carries", async () => {
    // Svix does not promise order: an older user.updated retried after a
    // newer one must not put the old address back (review, 28 Nov 2026).
    sync.currentEmail.mockResolvedValue("newest@bakery.example" satisfies CurrentEmail);
    const res = await POST(signed(userUpdated("verified", "older@bakery.example")));
    expect(res.status).toBe(200);
    expect(sync.currentEmail).toHaveBeenCalledWith("user_2abc");
    expect(sync.syncEmail).toHaveBeenCalledWith("user_2abc", "newest@bakery.example");
  });

  it("leaves a user Clerk no longer has to user.deleted", async () => {
    sync.currentEmail.mockResolvedValue("gone" satisfies CurrentEmail);
    const res = await POST(signed(userUpdated("verified")));
    expect(res.status).toBe(200);
    expect(sync.syncEmail).not.toHaveBeenCalled();
  });

  it("is retried when Clerk cannot be read", async () => {
    sync.currentEmail.mockRejectedValue(new Error("Clerk 502"));
    const res = await POST(signed(userUpdated("verified")));
    expect(res.status).toBe(500);
    expect(sync.syncEmail).not.toHaveBeenCalled();
  });
});

describe("currentVerifiedEmail", () => {
  it("reads the current primary address, lower-cased, only if verified; 404 is gone", async () => {
    const { currentVerifiedEmail } =
      await vi.importActual<typeof import("@/lib/clerk-sync")>("@/lib/clerk-sync");
    const user = (status: string) => async () => ({
      primaryEmailAddress: { emailAddress: " Now@Bakery.example ", verification: { status } },
    });
    expect(await currentVerifiedEmail("user_2abc", user("verified"))).toBe("now@bakery.example");
    expect(await currentVerifiedEmail("user_2abc", user("unverified"))).toBeNull();
    const notFound = Object.assign(new Error("not found"), { status: 404 });
    expect(await currentVerifiedEmail("user_2abc", async () => Promise.reject(notFound))).toBe("gone");
    await expect(
      currentVerifiedEmail("user_2abc", async () => Promise.reject(new Error("Clerk 502"))),
    ).rejects.toThrow("Clerk 502");
  });
});

it("acknowledges an event it does not handle, without acting", async () => {
  const res = await POST(signed({ type: "session.created", data: { id: "sess_1" } }));
  expect(res.status).toBe(200);
  expect(sync.remove).not.toHaveBeenCalled();
  expect(sync.syncEmail).not.toHaveBeenCalled();
});

/*
 * The statements themselves, captured and rendered through Drizzle's own
 * dialect: there is no database in this suite.
 */
describe("what removing a user changes", () => {
  const dialect = new PgDialect();
  const flat = (q: unknown) => dialect.sqlToQuery(q as SQL).sql.replace(/\s+/g, " ");

  // A plain value, not vi.hoisted (3 Dec 2026): no hoisted vi.mock factory
  // reads these, only the vi.doMock calls below (which run in order) and the
  // tests. Vitest 5 refuses a vi.hoisted call below the top level.
  const db = {
    execute: vi.fn(),
    returning: vi.fn(),
    agentByEmail: vi.fn(),
    set: vi.fn(),
  };

  async function realSync() {
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    vi.doMock("@/db", () => ({
      db: {
        execute: db.execute,
        update: () => ({ set: (v: unknown) => (db.set(v), { where: () => ({ returning: db.returning }) }) }),
      },
    }));
    vi.doMock("@/lib/data", () => ({ getAgentByEmail: db.agentByEmail }));
    return vi.importActual<typeof import("@/lib/clerk-sync")>("@/lib/clerk-sync");
  }

  it("deletes their agent row, hands ownership to a signed-in member, keeps the workspace", async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ workspace_id: 3, promoted_owner: true, no_members_left: false }] })
      .mockResolvedValueOnce({ rows: [] });
    const { removeClerkUser } = await realSync();
    expect(await removeClerkUser("user_2abc")).toEqual({
      workspaceId: 3,
      promotedOwner: true,
      noMembersLeft: false,
      adminUnlinked: false,
    });
    const removal = flat(db.execute.mock.calls[0]![0]);
    expect(removal).toMatch(/DELETE FROM agents WHERE clerk_user_id = \$1/);
    // The heir has signed in: never a pending invite or a demo seed.
    expect(removal).toMatch(/heir AS \(.*NOT LIKE 'INVITE\\_%'.*NOT LIKE 'SEED\\_%'.*LIMIT 1 \)/);
    expect(removal).toContain("UPDATE agents SET role = 'owner'");
    // Nothing else is deleted: not the workspace, not its data.
    expect(removal.match(/DELETE FROM/g)).toHaveLength(1);
    expect(removal).not.toMatch(/workspaces|tickets|contacts|subscribers/);
  });

  it("unlinks an operator's admin row rather than deleting it", async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] });
    const { removeClerkUser } = await realSync();
    const removed = await removeClerkUser("user_op");
    expect(removed).toEqual({
      workspaceId: null,
      promotedOwner: false,
      noMembersLeft: false,
      adminUnlinked: true,
    });
    const admins = flat(db.execute.mock.calls[1]![0]);
    expect(admins).toMatch(/UPDATE admins SET clerk_user_id = NULL WHERE clerk_user_id = \$1/);
    expect(admins).not.toContain("DELETE");
  });

  it("does not sync an address another row holds", async () => {
    db.agentByEmail.mockResolvedValue({ id: 9 } satisfies Partial<Agent> as Agent);
    const { syncClerkUserEmail } = await realSync();
    expect(await syncClerkUserEmail("user_2abc", "taken@bakery.example")).toBe("taken");
    // Asked with this user's own rows left out, so they do not collide with themselves.
    expect(db.agentByEmail).toHaveBeenCalledWith("taken@bakery.example", { clerkUserId: "user_2abc" });
    expect(db.set).not.toHaveBeenCalled();
  });

  it("writes a free address onto their row", async () => {
    db.agentByEmail.mockResolvedValue(null);
    db.returning.mockResolvedValue([{ id: 4 }]);
    const { syncClerkUserEmail } = await realSync();
    expect(await syncClerkUserEmail("user_2abc", "new@bakery.example")).toBe("updated");
    expect(db.set).toHaveBeenCalledWith({ email: "new@bakery.example" });
  });
});
