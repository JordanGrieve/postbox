import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { Agent, Workspace } from "@/db/schema";

/**
 * Invites expire after 48 hours (28 Nov 2026).
 *
 * An invite is an agents row with an INVITE_ placeholder id, claimed by the
 * first verified sign-in with a matching address. It used to be claimable
 * for ever. What has to hold now:
 *
 *  - past its 48 hours it claims nothing, so its addressee lands on
 *    /no-access like anybody else;
 *  - it stops holding its address, so it cannot block a new invite or an
 *    access-request approval elsewhere;
 *  - a resend gives it a fresh window;
 *  - the first person to claim a workspace restarts its trial, and nobody
 *    after them does.
 *
 * There is no database in this suite (tests/stubs/db.ts), so statements are
 * captured from a fake `db` and rendered through Drizzle's own PgDialect —
 * the SQL these assertions read is the SQL Postgres would be sent.
 */

const dialect = new PgDialect();
const render = (q: unknown) => dialect.sqlToQuery(q as SQL);

const db = vi.hoisted(() => {
  const selectWheres: unknown[] = [];
  const updateWheres: unknown[] = [];
  const selectResults: unknown[][] = [];
  const limit = vi.fn(async () => selectResults.shift() ?? []);
  const orderBy = vi.fn(() => ({ limit }));
  const where = vi.fn((w: unknown) => {
    selectWheres.push(w);
    return { limit, orderBy };
  });
  const innerJoin = vi.fn(() => ({ where }));
  const from = vi.fn(() => ({ where, innerJoin }));
  const select = vi.fn(() => ({ from }));
  const returning = vi.fn(async (): Promise<unknown[]> => []);
  const set = vi.fn(() => ({
    where: (w: unknown) => {
      updateWheres.push(w);
      return { returning };
    },
  }));
  const update = vi.fn(() => ({ set }));
  const values = vi.fn(() => ({ returning }));
  const insert = vi.fn(() => ({ values }));
  const deleteWheres: unknown[] = [];
  const del = vi.fn(() => ({
    where: (w: unknown) => {
      deleteWheres.push(w);
      return { returning };
    },
  }));
  const execute = vi.fn<(query: unknown) => Promise<{ rows: unknown[] }>>(async () => ({
    rows: [],
  }));
  return {
    selectWheres,
    updateWheres,
    deleteWheres,
    selectResults,
    select,
    update,
    set,
    returning,
    insert,
    values,
    del,
    execute,
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({
  db: {
    select: db.select,
    update: db.update,
    insert: db.insert,
    delete: db.del,
    execute: db.execute,
  },
}));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), currentUser: vi.fn() }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: vi.fn() }));

const { INVITE_TTL_HOURS, inviteExpiry, isInviteExpired, isWithdrawableInvite, INVITE_PREFIX } =
  await import("@/lib/invite-expiry");
const {
  claimInviteForEmail,
  findInviteFor,
  provisionWorkspace,
  renewInvite,
  withdrawTeammateInvite,
} = await import("@/lib/workspace");
const { getAgentByEmail, getPendingAgent } = await import("@/lib/data");
const { hashInviteSecret } = await import("@/lib/invite-link");

const HOUR = 60 * 60 * 1000;
/** The secret in the invite email's link, and what the row stores for it. */
const SECRET = "ab".repeat(32);
const HASH = hashInviteSecret(SECRET);

beforeEach(() => {
  vi.clearAllMocks();
  db.selectWheres.length = 0;
  db.updateWheres.length = 0;
  db.deleteWheres.length = 0;
  db.selectResults.length = 0;
  // Reset, not just cleared: a test that refuses a claim leaves its queued
  // UPDATE result unconsumed, and clearAllMocks keeps the once-queue.
  db.returning.mockReset();
  db.returning.mockResolvedValue([]);
  db.execute.mockResolvedValue({ rows: [] });
});

describe("the rule", () => {
  const now = new Date("2026-12-04T17:00:00Z");

  it("is 48 hours, from when the invite was sent", () => {
    expect(INVITE_TTL_HOURS).toBe(48);
    expect(inviteExpiry(now).getTime() - now.getTime()).toBe(48 * HOUR);
  });

  it("expires only an INVITE_ row, and only once its time has passed", () => {
    const invite = (h: number) => ({
      clerkUserId: `${INVITE_PREFIX}abc`,
      inviteExpiresAt: new Date(now.getTime() + h * HOUR),
    });
    expect(isInviteExpired(invite(1), now)).toBe(false);
    expect(isInviteExpired(invite(0), now)).toBe(true);
    expect(isInviteExpired(invite(-1), now)).toBe(true);
    // A signed-in member, and a demo seed, are not invites.
    expect(isInviteExpired({ clerkUserId: "user_2abc", inviteExpiresAt: null }, now)).toBe(false);
    expect(isInviteExpired({ clerkUserId: "SEED_PLACEHOLDER", inviteExpiresAt: null }, now)).toBe(
      false,
    );
  });

  it("treats an invite with no expiry as expired, failing closed", () => {
    // Matches the claim, where NULL > now() is never true.
    expect(isInviteExpired({ clerkUserId: `${INVITE_PREFIX}abc`, inviteExpiresAt: null }, now)).toBe(
      true,
    );
  });
});

describe("claiming an invite", () => {
  const invited = {
    id: 7,
    workspaceId: 3,
    clerkUserId: `${INVITE_PREFIX}abc`,
    email: "owner@bakery.example",
    role: "owner",
    inviteExpiresAt: new Date(Date.now() + HOUR),
    inviteTokenHash: HASH,
  } satisfies Agent;
  const claimed = {
    ...invited,
    clerkUserId: "user_new",
    inviteExpiresAt: null,
    inviteTokenHash: null,
  } satisfies Agent;

  it("only matches an INVITE_ row whose expiry is still ahead", async () => {
    db.selectResults.push([]);
    expect(await claimInviteForEmail("owner@bakery.example", "user_new", { secret: SECRET })).toBeNull();
    const { sql } = render(db.selectWheres[0]);
    // The expiry sits INSIDE the invite branch, ANDed with the INVITE_ match;
    // a demo SEED_ row stays claimable without one.
    expect(sql).toMatch(
      /"agents"\."clerk_user_id" like \$\d+ and "agents"\."invite_expires_at" > now\(\)/,
    );
    expect(sql).toMatch(/"agents"\."clerk_user_id" like \$\d+ or \(/);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("skips the expiry only for an operator's own workspace", async () => {
    db.selectResults.push([]);
    await claimInviteForEmail("owner@bakery.example", "user_new", { operator: true });
    expect(render(db.selectWheres[0]).sql).not.toContain("invite_expires_at");
  });

  it("clears the expiry AND the link's hash on the claimed row", async () => {
    db.selectResults.push([invited]);
    db.returning.mockResolvedValueOnce([claimed]);
    await claimInviteForEmail("owner@bakery.example", "user_new", { secret: SECRET });
    expect(db.set).toHaveBeenCalledWith({
      clerkUserId: "user_new",
      email: "owner@bakery.example",
      inviteExpiresAt: null,
      inviteTokenHash: null,
    });
  });
});

/*
  The link secret (28 Nov 2026). The verified address proves who signed up;
  the secret from the invite email's link proves they opened it. Both, or
  nothing is claimed.
*/
describe("an invite needs the secret from its link", () => {
  const invited = {
    id: 7,
    workspaceId: 3,
    clerkUserId: `${INVITE_PREFIX}abc`,
    email: "owner@bakery.example",
    role: "owner",
    inviteExpiresAt: new Date(Date.now() + HOUR),
    inviteTokenHash: HASH,
  } satisfies Agent;
  const claimed = { ...invited, clerkUserId: "user_new", inviteExpiresAt: null, inviteTokenHash: null } satisfies Agent;

  it.each([
    ["no secret at all (signed up on another device)", null],
    ["a wrong secret", "cd".repeat(32)],
    ["the hash itself, presented as the secret", HASH],
    ["junk", "not-a-secret"],
  ])("claims nothing with %s", async (_label, secret) => {
    db.selectResults.push([invited]);
    db.returning.mockResolvedValueOnce([claimed]);
    expect(await claimInviteForEmail("owner@bakery.example", "user_new", { secret })).toBeNull();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("claims nothing for an invite sent before links carried a secret", async () => {
    // No hash: nobody holds a secret for it, so no secret can match.
    db.selectResults.push([{ ...invited, inviteTokenHash: null } satisfies Agent]);
    expect(await claimInviteForEmail("owner@bakery.example", "user_new", { secret: SECRET })).toBeNull();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("claims with the right secret, and the UPDATE re-checks the hash and the expiry (one use)", async () => {
    db.selectResults.push([invited]);
    db.returning.mockResolvedValueOnce([claimed]);
    expect(await claimInviteForEmail("owner@bakery.example", "user_new", { secret: SECRET })).toEqual(claimed);
    const { sql, params } = render(db.updateWheres[0]);
    // The same placeholder, the same hash, still in date: a second tab racing
    // this one, or a renewal landing in between, updates nothing.
    // (An AND-only raw fragment: and() adds no brackets, and needs none.)
    expect(sql).toBe(
      `("agents"."id" = $1 and "agents"."clerk_user_id" = $2 and "agents"."invite_token_hash" = $3 AND "agents"."invite_expires_at" > now())`,
    );
    expect(params).toEqual([7, `${INVITE_PREFIX}abc`, HASH]);
  });

  it("finds the row the secret belongs to among several for one address", async () => {
    const other = { ...invited, id: 8, inviteTokenHash: hashInviteSecret("ef".repeat(32)) } satisfies Agent;
    db.selectResults.push([other, invited]);
    db.returning.mockResolvedValueOnce([claimed]);
    await claimInviteForEmail("owner@bakery.example", "user_new", { secret: SECRET });
    expect(render(db.updateWheres[0]).params[0]).toBe(7);
  });

  it("needs no secret for a SEED_ demo row, as before", async () => {
    const seed = { ...invited, clerkUserId: "SEED_PLACEHOLDER", inviteExpiresAt: null, inviteTokenHash: null } satisfies Agent;
    db.selectResults.push([seed]);
    db.returning.mockResolvedValueOnce([{ ...seed, clerkUserId: "user_new" }]);
    await claimInviteForEmail("owner@bakery.example", "user_new");
    const { sql } = render(db.updateWheres[0]);
    expect(sql).not.toContain("invite_token_hash");
  });

  it("needs no secret for an operator's own workspace, which no email is sent for", async () => {
    db.selectResults.push([{ ...invited, inviteTokenHash: null } satisfies Agent]);
    db.returning.mockResolvedValueOnce([claimed]);
    expect(await claimInviteForEmail("owner@bakery.example", "user_new", { operator: true })).toEqual(claimed);
    expect(render(db.updateWheres[0]).sql).not.toContain("invite_token_hash");
  });
});

describe("the trial starts when the first person signs in", () => {
  const invited = {
    id: 7,
    workspaceId: 3,
    clerkUserId: `${INVITE_PREFIX}abc`,
    email: "owner@bakery.example",
    role: "owner",
    inviteExpiresAt: new Date(Date.now() + HOUR),
    inviteTokenHash: HASH,
  } satisfies Agent;
  const claimed = { ...invited, clerkUserId: "user_new", inviteExpiresAt: null, inviteTokenHash: null } satisfies Agent;
  const withLink = { secret: SECRET };

  it("restarts trial_started_at for this workspace, after the claim", async () => {
    db.selectResults.push([invited]);
    db.returning.mockResolvedValueOnce([claimed]);
    await claimInviteForEmail("owner@bakery.example", "user_new", withLink);

    expect(db.execute).toHaveBeenCalledTimes(1);
    const { sql, params } = render(db.execute.mock.calls[0]![0]);
    const flat = sql.replace(/\s+/g, " ");
    // GREATEST keeps a trial an operator extended before anybody signed in:
    // the extension moved trial_started_at forward, and now() would take it
    // back.
    expect(flat).toContain("UPDATE workspaces SET trial_started_at = GREATEST(trial_started_at, now())");
    // Still a trial, never been to Stripe…
    expect(flat).toContain("plan = 'trial'");
    expect(flat).toContain("stripe_customer_id IS NULL");
    // …and nobody else in it has signed in. The claimed row itself is left
    // out: its UPDATE has committed, so it already carries a real id.
    expect(flat).toMatch(/NOT EXISTS \( SELECT 1 FROM agents WHERE agents\.workspace_id = \$\d+ AND agents\.id <> \$\d+/);
    expect(flat).toContain("NOT LIKE 'INVITE\\_%'");
    expect(params).toEqual([3, 3, 7]);
  });

  it("does nothing when nothing was claimed", async () => {
    db.selectResults.push([]);
    await claimInviteForEmail("owner@bakery.example", "user_new", withLink);
    expect(db.execute).not.toHaveBeenCalled();
  });

  /*
    Review, 28 Nov 2026: "nobody else has signed in" is also true after the
    only member's Clerk login is deleted (the webhook removes the row). A
    teammate's invite claimed then would hand an expired trial a fresh one,
    and arrive as a member of a workspace with no owner at all.
  */
  const teammateInvite = {
    ...invited,
    id: 8,
    email: "mate@bakery.example",
    role: "member",
  } satisfies Agent;
  const teammate = {
    ...teammateInvite,
    clerkUserId: "user_mate",
    inviteExpiresAt: null,
    inviteTokenHash: null,
  } satisfies Agent;

  it("never restarts the trial for a teammate's invite", async () => {
    db.selectResults.push([teammateInvite]);
    db.returning.mockResolvedValueOnce([teammate]).mockResolvedValueOnce([]);
    await claimInviteForEmail("mate@bakery.example", "user_mate", withLink);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("makes a teammate the owner of a workspace that has none", async () => {
    db.selectResults.push([teammateInvite]);
    const promoted = { ...teammate, role: "owner" } satisfies Agent;
    db.returning.mockResolvedValueOnce([teammate]).mockResolvedValueOnce([promoted]);
    expect(await claimInviteForEmail("mate@bakery.example", "user_mate", withLink)).toEqual(promoted);
    expect(db.set).toHaveBeenLastCalledWith({ role: "owner" });
    // Made owner AFTER the trial decision, so it does not count as the
    // owner's invite: still no restart.
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("still lets them in if the restart fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.selectResults.push([invited]);
    db.returning.mockResolvedValueOnce([claimed]);
    db.execute.mockRejectedValueOnce(new Error("connection reset"));
    expect(await claimInviteForEmail("owner@bakery.example", "user_new", withLink)).toEqual(claimed);
  });
});

describe("creating a workspace", () => {
  const workspace = { id: 9, name: "Bakery" } satisfies Partial<Workspace> as Workspace;

  async function agentValues(clerkUserId: string) {
    db.returning.mockResolvedValueOnce([workspace]).mockResolvedValueOnce([{ id: 1 }]);
    await provisionWorkspace({ name: "Bakery", ownerEmail: "Owner@Bakery.example", clerkUserId });
    // insert(workspaces) first, then insert(agents): the agent is the latest.
    return (db.values.mock.calls.at(-1) as unknown[])[0] as Record<string, unknown>;
  }

  it("makes its first agent the owner", async () => {
    // Nothing did after migration 0011: every workspace created since had no
    // owner, so checkRevoke (owner only) let nobody remove anybody.
    expect((await agentValues(`${INVITE_PREFIX}abc`)).role).toBe("owner");
    expect((await agentValues("user_2abc")).role).toBe("owner");
  });

  it("starts on the trial, or on the beta when asked", async () => {
    const planWritten = async (plan?: "trial" | "beta") => {
      db.values.mockClear();
      db.returning.mockResolvedValueOnce([workspace]).mockResolvedValueOnce([{ id: 1 }]);
      await provisionWorkspace({
        name: "Bakery",
        ownerEmail: "owner@bakery.example",
        clerkUserId: `${INVITE_PREFIX}abc`,
        plan,
      });
      // insert(workspaces) is the first of the two.
      return ((db.values.mock.calls[0] as unknown[])[0] as Record<string, unknown>).plan;
    };
    expect(await planWritten()).toBe("trial");
    expect(await planWritten("beta")).toBe("beta");
  });

  it("gives an invite 48 hours, and a real login no expiry", async () => {
    const before = Date.now();
    const invite = await agentValues(`${INVITE_PREFIX}abc`);
    const at = (invite.inviteExpiresAt as Date).getTime();
    expect(at).toBeGreaterThanOrEqual(before + 48 * HOUR);
    expect(at).toBeLessThanOrEqual(Date.now() + 48 * HOUR);
    expect((await agentValues("user_2abc")).inviteExpiresAt).toBeNull();
  });

  it("gives an owner's invite a link: the hash on the row, the secret back for the email", async () => {
    db.returning.mockResolvedValueOnce([workspace]).mockResolvedValueOnce([{ id: 1 }]);
    const made = await provisionWorkspace({
      name: "Bakery",
      ownerEmail: "owner@bakery.example",
      clerkUserId: `${INVITE_PREFIX}abc`,
    });
    const row = (db.values.mock.calls.at(-1) as unknown[])[0] as Record<string, unknown>;
    expect(made.inviteSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(row.inviteTokenHash).toBe(hashInviteSecret(made.inviteSecret!));
    // The secret itself is written nowhere.
    expect(JSON.stringify(row)).not.toContain(made.inviteSecret!);
  });

  it("gives a real login no link at all", async () => {
    db.returning.mockResolvedValueOnce([workspace]).mockResolvedValueOnce([{ id: 1 }]);
    const made = await provisionWorkspace({
      name: "Bakery",
      ownerEmail: "owner@bakery.example",
      clerkUserId: "user_2abc",
    });
    const row = (db.values.mock.calls.at(-1) as unknown[])[0] as Record<string, unknown>;
    expect(made.inviteSecret).toBeNull();
    expect(row.inviteTokenHash).toBeNull();
  });
});

describe("an expired invite does not hold its address", () => {
  it("getAgentByEmail counts members, seeds and invites still in date", async () => {
    db.selectResults.push([]);
    expect(await getAgentByEmail("someone@example.com")).toBeNull();
    const { sql } = render(db.selectWheres[0]);
    expect(sql).toContain(
      `("agents"."clerk_user_id" NOT LIKE 'INVITE\\_%' OR "agents"."invite_expires_at" > now())`,
    );
  });

  it("can leave out the row being renewed, or the user being synced", async () => {
    db.selectResults.push([], []);
    await getAgentByEmail("someone@example.com", { agentId: 12 });
    await getAgentByEmail("someone@example.com", { clerkUserId: "user_2abc" });
    const byId = render(db.selectWheres[0]);
    expect(byId.sql).toMatch(/"agents"\."id" <> \$\d+/);
    expect(byId.params).toContain(12);
    const byUser = render(db.selectWheres[1]);
    expect(byUser.sql).toMatch(/"agents"\."clerk_user_id" <> \$\d+/);
    expect(byUser.params).toContain("user_2abc");
  });
});

describe("renewing", () => {
  it("gives a fresh 48 hours to an unclaimed invite in THIS workspace only", async () => {
    const before = Date.now();
    db.returning.mockResolvedValueOnce([{ id: 12 }]);
    await renewInvite(12, 3);
    const set = (db.set.mock.calls[0] as unknown[])[0] as { inviteExpiresAt: Date };
    expect(set.inviteExpiresAt.getTime()).toBeGreaterThanOrEqual(before + 48 * HOUR);
    const { sql, params } = render(db.updateWheres[0]);
    expect(sql).toMatch(/"agents"\."id" = \$\d+ and "agents"\."workspace_id" = \$\d+ and "agents"\."clerk_user_id" like \$\d+/);
    expect(params).toEqual([12, 3, `${INVITE_PREFIX}%`]);
  });

  it("replaces the link: a new hash on the row, its secret back for the email", async () => {
    db.returning.mockResolvedValueOnce([{ id: 12 }]).mockResolvedValueOnce([{ id: 12 }]);
    const first = await renewInvite(12, 3);
    const second = await renewInvite(12, 3);
    const hashes = db.set.mock.calls.map((c) => ((c as unknown[])[0] as { inviteTokenHash: string }).inviteTokenHash);
    expect(hashes[0]).toBe(hashInviteSecret(first!.secret));
    expect(hashes[1]).toBe(hashInviteSecret(second!.secret));
    // Each renewal kills the previous email's link.
    expect(second!.secret).not.toBe(first!.secret);
  });

  it("returns null, and no secret, for a row that is not an unclaimed invite here", async () => {
    db.returning.mockResolvedValueOnce([]);
    expect(await renewInvite(12, 3)).toBeNull();
  });
});

describe("getPendingAgent", () => {
  it("brackets its OR, so it cannot match a seed in another workspace", async () => {
    // `and()` adds no brackets inside a raw fragment, so the old predicate
    // read "workspace = N and invite OR seed".
    db.selectResults.push([]);
    await getPendingAgent(3);
    const { sql } = render(db.selectWheres[0]);
    expect(sql).toMatch(
      /^\("agents"\."workspace_id" = \$1 and \("agents"\."clerk_user_id" LIKE 'INVITE\\_%' OR "agents"\."clerk_user_id" LIKE 'SEED\\_%'\)\)$/,
    );
  });
});

/*
  What /no-access says to somebody whose address has an invite they could not
  claim (28 Nov 2026): open the newest email's link on this device, or ask
  for a new invite.
*/
describe("findInviteFor", () => {
  type Row = { workspaceName: string; clerkUserId: string; inviteExpiresAt: Date | null; inviteTokenHash: string | null };
  const row = (over: Partial<Row>): Row => ({
    workspaceName: "Open Door Bakery",
    clerkUserId: `${INVITE_PREFIX}abc`,
    inviteExpiresAt: new Date(Date.now() + HOUR),
    inviteTokenHash: HASH,
    ...over,
  });

  it("says open the link for an invite in date that has one", async () => {
    db.selectResults.push([row({})]);
    expect(await findInviteFor("Owner@Bakery.example ")).toEqual({
      workspaceName: "Open Door Bakery",
      state: "open_link",
    });
    const { sql, params } = render(db.selectWheres[0]);
    expect(sql).toContain(`lower("agents"."email") = $1`);
    expect(params[0]).toBe("owner@bakery.example");
  });

  it("says expired once its 48 hours have passed", async () => {
    db.selectResults.push([row({ inviteExpiresAt: new Date(Date.now() - HOUR) })]);
    expect((await findInviteFor("owner@bakery.example"))?.state).toBe("expired");
  });

  it("says expired for an invite sent before links carried a secret, which nobody can claim", async () => {
    db.selectResults.push([row({ inviteTokenHash: null })]);
    expect((await findInviteFor("owner@bakery.example"))?.state).toBe("expired");
  });

  it("prefers a live invite over an older expired one", async () => {
    db.selectResults.push([
      row({ workspaceName: "Old", inviteExpiresAt: new Date(Date.now() - HOUR) }),
      row({ workspaceName: "Current" }),
    ]);
    expect(await findInviteFor("owner@bakery.example")).toEqual({
      workspaceName: "Current",
      state: "open_link",
    });
  });

  it("is null with no invite at all", async () => {
    db.selectResults.push([]);
    expect(await findInviteFor("owner@bakery.example")).toBeNull();
  });
});

/*
  Part of letting the operator overrule a tenant's invite (28 Nov 2026): what
  may be withdrawn, and a DELETE that re-checks it.
*/
describe("withdrawing a teammate invite for the operator", () => {
  it("is allowed only for an unclaimed teammate invite", () => {
    expect(isWithdrawableInvite({ clerkUserId: `${INVITE_PREFIX}abc`, role: "member" })).toBe(true);
    // The workspace an operator made for this address, still unclaimed.
    expect(isWithdrawableInvite({ clerkUserId: `${INVITE_PREFIX}abc`, role: "owner" })).toBe(false);
    // Somebody's real access.
    expect(isWithdrawableInvite({ clerkUserId: "user_2abc", role: "member" })).toBe(false);
    expect(isWithdrawableInvite({ clerkUserId: "SEED_PLACEHOLDER", role: "member" })).toBe(false);
  });

  it("deletes only if it is still an invite and still a member's", async () => {
    db.returning.mockResolvedValueOnce([]);
    expect(await withdrawTeammateInvite(55)).toBeNull();
    const { sql, params } = render(db.deleteWheres[0]);
    expect(sql).toBe(
      `("agents"."id" = $1 and "agents"."clerk_user_id" like $2 and "agents"."role" = $3)`,
    );
    expect(params).toEqual([55, `${INVITE_PREFIX}%`, "member"]);
  });
});
