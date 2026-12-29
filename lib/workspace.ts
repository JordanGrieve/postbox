import { cache } from "react";
import { cookies, headers } from "next/headers";
import { auth, currentUser } from "@clerk/nextjs/server";
import { and, desc, eq, like, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { workspaces, agents, type Workspace, type Agent } from "@/db/schema";
import { INBOUND_DOMAIN, OPEN_SIGNUP } from "./config";
import { forwardedIp } from "./http";
import { rateLimitDurable } from "./rate-limit-store";
import { verifiedPrimaryEmail } from "./clerk-email";
import {
  INVITE_PREFIX,
  inviteExpiry,
  isInviteExpired,
  isPlaceholderClerkId,
} from "./invite-expiry";
import { INVITE_COOKIE, inviteSecretMatches, newInviteSecret } from "./invite-link";

/**
 * Self-serve workspaces one address may create per hour.
 *
 * Five, not one. A legitimate person creates a single workspace, so any number
 * above one is slack rather than permission — and slack matters because an
 * office, a university or a phone network can put many unrelated people behind
 * one address. A limit that fires on the second honest signup from a shared
 * connection would be a support problem forever, to stop an attacker who is
 * only inconvenienced by it.
 */
const SIGNUPS_PER_IP_PER_HOUR = 5;

/**
 * Placeholder clerkUserId prefixes for agents whose human hasn't signed in yet.
 *  - SEED_…   demo workspaces created by db/seed scripts
 *  - INVITE_… client workspaces created by an admin from /admin
 * A signer whose email matches a placeholder agent claims that workspace on
 * first login (see resolveWorkspace). Never claimed by email mismatch, and an
 * INVITE_ row only within its 48 hours (lib/invite-expiry.ts) and only by the
 * browser that opened its email's link (lib/invite-link.ts).
 */
export { INVITE_PREFIX, isPlaceholderClerkId };

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "workspace"
  );
}

export function generateApiKey(): string {
  return `cli_${randomHex(16)}`;
}

/** A fresh INVITE_ placeholder for an agent row nobody has signed in to yet. */
export function inviteToken(): string {
  return `${INVITE_PREFIX}${randomHex(8)}`;
}

/**
 * Everything a new teammate invite row needs: a placeholder id, 48 hours to
 * claim it, and the hash of the secret its email will carry. The secret comes
 * back for that email and is stored nowhere. (provisionWorkspace writes the
 * same three for an owner's invite.)
 */
export function freshInvite(): {
  row: { clerkUserId: string; inviteExpiresAt: Date; inviteTokenHash: string };
  secret: string;
} {
  const { secret, hash } = newInviteSecret();
  return {
    row: { clerkUserId: inviteToken(), inviteExpiresAt: inviteExpiry(), inviteTokenHash: hash },
    secret,
  };
}

/**
 * The Clerk id to write on a workspace's first agent row when an operator
 * creates it from /admin.
 *
 * Until 13 Oct 2026 an admin's email was refused outright ("That email
 * belongs to a Postbox admin"), on the theory that an admin cannot also be a
 * client. Jordan runs his own businesses on the product, so that theory was
 * wrong: an operator can own a workspace. What stays true is that they are
 * never ROUTED as a client — resolveViewer recognises an admin first, by
 * Clerk id, and they reach their own workspace the way they reach any other,
 * by acting within it from the console with an audit row. The agent row is
 * membership (notifications go to it, the owner's name is on it), not a
 * sign-in path.
 *
 * So: an admin who has already signed in gets their real Clerk id on the row
 * straight away, which is why the console will not show their own workspace
 * as "Awaiting sign-in" forever. An admin who has never signed in gets an
 * INVITE_ placeholder like any client, and resolveViewer claims it for them
 * on their first sign-in (claimInviteForEmail), where a client's invite is
 * claimed by resolveWorkspace. Anybody else: an invite.
 */
export function ownerClerkId(
  admin: { clerkUserId: string | null } | null,
): string {
  return admin?.clerkUserId ?? inviteToken();
}

/**
 * Claims a placeholder agent (admin invite or demo seed) prepared for this
 * email, writing the real Clerk id on it. Returns the claimed row, or null
 * when nothing was waiting. Email must match: a stranger can never claim
 * someone else's invite or the demo data.
 *
 * An INVITE_ row is claimable only until its invite_expires_at (48 hours from
 * when it was sent or resent, lib/invite-expiry.ts), and only with `secret`:
 * the secret from the link in its email, which app/invite/[secret]/route.ts
 * left in a cookie on this device (lib/invite-link.ts). The address proves who
 * signed up; the secret proves they opened the invite. Missing, wrong, or from
 * an older email of a renewed invite: this returns null and the caller sends
 * the person to /no-access, which tells them to open their newest invite email
 * on this device. A SEED_ demo row needs neither.
 *
 * `operator` is for one caller only, lib/viewer.ts claiming an operator's own
 * workspace on their first sign-in. It skips the expiry AND the secret: the
 * address is already their credential for the whole console, no invite email
 * is ever sent to them (createClientAction), and nothing else would ever claim
 * that row.
 *
 * The UPDATE repeats every condition the match relied on, so a link is
 * claimed once: a second tab racing the first, or a renewal landing between
 * the read and the write, finds nothing to update. It clears the hash, which
 * the database insists on (agents_invite_token_only_on_invites).
 *
 * The first person to claim a workspace also starts its trial: see
 * startTrialAtFirstSignIn.
 */
export async function claimInviteForEmail(
  email: string,
  clerkUserId: string,
  { secret = null, operator = false }: { secret?: string | null; operator?: boolean } = {},
): Promise<Agent | null> {
  const candidates = await db
    .select()
    .from(agents)
    .where(
      sql`lower(${agents.email}) = ${email} AND (${or(
        like(agents.clerkUserId, "SEED_%"),
        and(
          like(agents.clerkUserId, `${INVITE_PREFIX}%`),
          operator ? undefined : sql`${agents.inviteExpiresAt} > now()`,
        ),
      )})`,
    )
    // One address holds one workspace (getAgentByEmail), so there is normally
    // one row here. A few, so a stray second row cannot hide the one this
    // browser's secret belongs to.
    .limit(5);
  const needsSecret = (row: Agent) => !operator && row.clerkUserId.startsWith(INVITE_PREFIX);
  const invited = candidates.find(
    (row) => !needsSecret(row) || inviteSecretMatches(secret, row.inviteTokenHash),
  );
  if (!invited) return null;
  const [claimed] = await db
    .update(agents)
    .set({ clerkUserId, email, inviteExpiresAt: null, inviteTokenHash: null })
    .where(
      and(
        eq(agents.id, invited.id),
        eq(agents.clerkUserId, invited.clerkUserId),
        needsSecret(invited)
          ? sql`${agents.inviteTokenHash} = ${invited.inviteTokenHash} AND ${agents.inviteExpiresAt} > now()`
          : undefined,
      ),
    )
    .returning();
  if (!claimed) return null;

  // Best effort. The claim is what lets them in, and it has happened; a
  // failure here costs the workspace its trial restart, not its owner.
  try {
    await startTrialAtFirstSignIn(claimed);
  } catch (err) {
    console.error(
      "[workspace] claimed agent %d but could not restart the trial of workspace %d:",
      claimed.id,
      claimed.workspaceId,
      err,
    );
  }
  // After the trial decision, never before: the trial restart is for the
  // OWNER's invite, and a teammate made owner here must not count as one.
  try {
    const adopted = await adoptOwnerlessWorkspace(claimed);
    if (adopted) return adopted;
  } catch (err) {
    console.error(
      "[workspace] claimed agent %d but could not check workspace %d for an owner:",
      claimed.id,
      claimed.workspaceId,
      err,
    );
  }
  return claimed;
}

/**
 * Make the person who just signed in the owner of a workspace that has none.
 *
 * A workspace loses its owner when that person's Clerk login is deleted and
 * nobody else had signed in yet to inherit it (lib/clerk-sync.ts promotes the
 * earliest signed-in member when there is one). The next teammate to claim an
 * invite then arrives as a member of a workspace in which nobody can remove
 * anyone. Every condition is in the UPDATE, so a workspace that has an owner
 * — signed in or still an invite — is left alone. Returns the updated row, or
 * null when nothing changed.
 */
async function adoptOwnerlessWorkspace(claimed: Agent): Promise<Agent | null> {
  if (claimed.role === "owner") return null;
  const [row] = await db
    .update(agents)
    .set({ role: "owner" })
    .where(
      and(
        eq(agents.id, claimed.id),
        sql`NOT EXISTS (
          SELECT 1 FROM agents o
          WHERE o.workspace_id = ${claimed.workspaceId}
            AND o.role = 'owner'
            AND o.id <> ${claimed.id}
        )`,
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Restart a workspace's trial when the first real person signs in to it.
 *
 * trialStartedAt defaults to the moment the ROW was created, which for an
 * operator-created client is when the operator set it up — so a workspace
 * prepared in December for a client starting in January spent January's
 * trial before anybody had seen it. The trial is for the client to use, so it
 * starts when the first of them can.
 *
 * Only while it is still a trial that has never met Stripe, and only for the
 * FIRST member: every condition is in the WHERE, so a teammate claiming an
 * invite later finds a signed-in colleague already there and changes
 * nothing. `claimed` itself is excluded by id: its UPDATE has already
 * committed, so it now carries a real Clerk id and would otherwise count as
 * the colleague who got there first.
 *
 * Access-request approvals never come through here: they create the
 * workspace on the requester's own login, at the moment they can use it.
 *
 * GREATEST, not now(): an operator can extend a trial from the console before
 * anybody has signed in (lib/trial-controls.ts moves trial_started_at
 * forward). Overwriting that with now() would quietly take back days the
 * operator granted. The later of the two never shortens a trial.
 *
 * Only for the OWNER's invite — the one an operator creates with the
 * workspace. "Nobody else has signed in" is also true after the only member's
 * Clerk login is deleted (lib/clerk-sync.ts removes the row), and a
 * teammate's invite claimed then would hand an expired trial a fresh one.
 */
async function startTrialAtFirstSignIn(claimed: Agent): Promise<void> {
  if (claimed.role !== "owner") return;
  await db.execute(sql`
    UPDATE workspaces
    SET trial_started_at = GREATEST(trial_started_at, now())
    WHERE id = ${claimed.workspaceId}
      AND plan = 'trial'
      AND stripe_customer_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM agents
        WHERE agents.workspace_id = ${claimed.workspaceId}
          AND agents.id <> ${claimed.id}
          AND agents.clerk_user_id NOT LIKE 'INVITE\\_%'
          AND agents.clerk_user_id NOT LIKE 'SEED\\_%'
      )
  `);
}

/**
 * Give a pending invite a fresh 48 hours and a new link secret. Returns the
 * row and the secret for the email, or null when it is not an unclaimed
 * invite in this workspace (already signed in to, removed, or somebody
 * else's) — the workspace predicate is in the UPDATE, as on every mutating
 * statement that takes an id from a form. The previous email's link stops
 * working: its hash has been replaced.
 */
export async function renewInvite(
  agentId: number,
  workspaceId: number,
): Promise<{ agent: Agent; secret: string } | null> {
  const { secret, hash } = newInviteSecret();
  const [renewed] = await db
    .update(agents)
    .set({ inviteExpiresAt: inviteExpiry(), inviteTokenHash: hash })
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.workspaceId, workspaceId),
        like(agents.clerkUserId, `${INVITE_PREFIX}%`),
      ),
    )
    .returning();
  return renewed ? { agent: renewed, secret } : null;
}

/**
 * Withdraw another workspace's unclaimed TEAMMATE invite so an operator can
 * give the address a workspace of its own (app/(admin)/admin/actions.ts).
 * Every condition is in the DELETE: still an invite (claimed meanwhile means
 * a real member, which nothing withdraws) and still a member's, never an
 * owner's (isWithdrawableInvite says why). Returns the row, or null when it
 * no longer qualifies.
 */
export async function withdrawTeammateInvite(agentId: number): Promise<Agent | null> {
  const [gone] = await db
    .delete(agents)
    .where(
      and(
        eq(agents.id, agentId),
        like(agents.clerkUserId, `${INVITE_PREFIX}%`),
        eq(agents.role, "member"),
      ),
    )
    .returning();
  return gone ?? null;
}

/**
 * What /no-access should say about an invite to this address, or null when
 * there is none.
 *
 *  - "open_link": an invite in date, with a link. The person signed in
 *    without the secret on this device — the link was opened on the phone and
 *    the sign-up done on the laptop, or it came from an older email of an
 *    invite since renewed. Opening the newest email's link here claims it.
 *  - "expired": past its 48 hours, or sent before links carried a secret
 *    (migration 0035 marks those expired). Only a new invite will do.
 *
 * Without this a late invitee reads "tell us your business", asks for a
 * workspace of their own, and an operator approving it creates a second
 * business instead of putting them in the team that invited them. The
 * address is their own verified one, so naming the business that invited it
 * tells them nothing they were not sent.
 */
export async function findInviteFor(
  email: string,
): Promise<{ workspaceName: string; state: "open_link" | "expired" } | null> {
  const rows = await db
    .select({
      workspaceName: workspaces.name,
      clerkUserId: agents.clerkUserId,
      inviteExpiresAt: agents.inviteExpiresAt,
      inviteTokenHash: agents.inviteTokenHash,
    })
    .from(agents)
    .innerJoin(workspaces, eq(workspaces.id, agents.workspaceId))
    .where(
      sql`lower(${agents.email}) = ${email.trim().toLowerCase()} AND ${like(
        agents.clerkUserId,
        `${INVITE_PREFIX}%`,
      )}`,
    )
    .orderBy(desc(agents.id))
    .limit(5);
  if (rows.length === 0) return null;
  const now = new Date();
  const live = rows.find((r) => r.inviteTokenHash !== null && !isInviteExpired(r, now));
  return live
    ? { workspaceName: live.workspaceName, state: "open_link" }
    : { workspaceName: rows[0].workspaceName, state: "expired" };
}

export type ResolvedWorkspace = { workspace: Workspace; agent: Agent };

/**
 * Creates a workspace + its first agent row. Used by self-serve sign-up (real
 * clerkUserId) and by the admin "add client" flow (INVITE_… placeholder that
 * the client claims on first sign-in).
 *
 * For an INVITE_ owner it also writes the hash of a link secret and returns
 * the secret as `inviteSecret`, for the invite email; null otherwise.
 *
 * `plan` is the trial unless the console's New account form says beta tester
 * (29 Dec 2026). A paid plan is never set here: that is Stripe's, or compPlan's.
 */
export async function provisionWorkspace(input: {
  name: string;
  ownerEmail: string;
  clerkUserId: string;
  plan?: "trial" | "beta";
}): Promise<ResolvedWorkspace & { inviteSecret: string | null }> {
  const base = slugify(input.name);
  const inboundEmail = `${base}-${randomHex(3)}@${INBOUND_DOMAIN}`;
  const email = input.ownerEmail.trim().toLowerCase();
  const invite = input.clerkUserId.startsWith(INVITE_PREFIX) ? newInviteSecret() : null;

  const [workspace] = await db
    .insert(workspaces)
    .values({
      name: input.name,
      apiKey: generateApiKey(),
      inboundEmail,
      sendingEmail: email,
      accent: "terracotta",
      plan: input.plan ?? "trial",
    })
    .returning();

  const [agent] = await db
    .insert(agents)
    .values({
      workspaceId: workspace.id,
      clerkUserId: input.clerkUserId,
      email,
      /*
        The owner, said explicitly. The column defaults to 'member' so a
        stray invite cannot mint a second owner, and migration 0011 made the
        earliest row of each EXISTING workspace the owner — but nothing did
        it for workspaces created after, so from then on every new workspace
        had no owner, and checkRevoke (owner only) let nobody remove anyone.
      */
      role: "owner",
      // Claimable for 48 hours, through its email's link, when it is an
      // invite; both null when somebody's real login is already on it
      // (self-serve, an approved request, an operator who has signed in).
      inviteExpiresAt: invite ? inviteExpiry() : null,
      inviteTokenHash: invite?.hash ?? null,
    })
    .returning();

  // No starter labels since 19 Nov 2026: labels left the interface with the
  // simple inbox, so seeding rows nothing can show would only add clutter.

  return { workspace, agent, inviteSecret: invite?.secret ?? null };
}

/**
 * Returns the workspace for the signed-in user, or null when they have none
 * and may not create one (invite-only mode).
 *
 * Onboarding logic, in order:
 *  1. Existing agent → their workspace.
 *  2. A placeholder agent (admin invite or demo seed) whose email matches the
 *     signer's email → claim that workspace. Email must match: a stranger can
 *     never claim someone else's invite or the demo data. An invite past its
 *     48 hours matches nothing, so its addressee falls through to 3.
 *  3. Otherwise: OPEN_SIGNUP=true → provision a fresh workspace (self-serve);
 *     default → null (invite-only — the caller shows /no-access).
 *
 * Throws if there is no authenticated user (callers run behind auth).
 */
export const resolveWorkspace = cache(_resolveWorkspace);

async function _resolveWorkspace(): Promise<ResolvedWorkspace | null> {
  const { userId } = await auth();
  if (!userId) throw new Error("Not authenticated");

  // 1. Existing membership.
  const existing = await db
    .select()
    .from(agents)
    .where(eq(agents.clerkUserId, userId))
    .limit(1);

  if (existing.length > 0) {
    const agent = existing[0];
    const [workspace] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, agent.workspaceId))
      .limit(1);
    return { workspace, agent };
  }

  const user = await currentUser();
  // No verified primary address means no identity to match an invite on, and
  // none to put on a new workspace as its sending address. This used to fall
  // back to any address on the account and then to a made-up one, so an
  // unverified address could claim an invite. Null sends them to /no-access.
  const email = verifiedPrimaryEmail(user);
  if (!email) {
    console.warn("[workspace] sign-in with no verified primary email; no access");
    return null;
  }

  // 2. Claim a pending invite (or demo seed) that was prepared for this email.
  // An invite also needs the secret from its email's link, which
  // app/invite/[secret]/route.ts left in a cookie on this device. The cookie
  // is not cleared here (a page render cannot set cookies); once claimed, the
  // hash it matched is gone, so it opens nothing, and it lapses with the
  // invite's 48 hours.
  const secret = (await cookies()).get(INVITE_COOKIE)?.value ?? null;
  const claimed = await claimInviteForEmail(email, userId, { secret });
  if (claimed) {
    const [workspace] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, claimed.workspaceId))
      .limit(1);
    return { workspace, agent: claimed };
  }

  // 3. No invite. Invite-only (default): no workspace — never hand strangers
  // a tenant (it includes sending email from our domain). Self-serve only
  // when explicitly enabled.
  if (!OPEN_SIGNUP) return null;

  /*
    ── RATE LIMIT, SELF-SERVE ONLY ──
    Named on SELF-SERVE 6 as a prerequisite for opening signup, and this is
    what it is protecting: every workspace created here gets an inbound address
    on our domain and the ability to send mail on our reputation. That is the
    thing invite-only was guarding, and flipping OPEN_SIGNUP hands it to
    anybody who can make Clerk accounts.

    ── WHY HERE AND NOT INSIDE provisionWorkspace ──
    provisionWorkspace is also the admin "add client" flow. An operator setting
    up six clients in an afternoon is doing their job, and a limit that counted
    those would fire on the one caller that should never be throttled. So it
    guards the self-serve branch only — the one where the person on the other
    end is a stranger.

    ── FAILING OPEN IS SAFE HERE, UNUSUALLY ──
    rateLimitDurable degrades to allowing the request when the database is
    unreachable, which is a deliberate choice for public forms. That would
    normally be uncomfortable on a creation path, but it costs nothing here:
    the very next thing this function does is INSERT a workspace, so an outage
    that stops the limiter from counting also stops the thing it is counting.

    ── A NULL IP IS NOT A FREE PASS ──
    Everything with no forwarded IP shares one bucket. That is deliberately
    crude: it means a proxy that strips the header throttles all its users
    together, which is worse for them and correct for us. The alternative —
    skipping the limit when the IP is unknown — makes the control removable by
    the attacker, who only has to strip a header.
  */
  const headerBag = await headers();
  const ip = forwardedIp((name) => headerBag.get(name));
  const created = await rateLimitDurable(`signup:ip:${ip ?? "unknown"}`, {
    max: SIGNUPS_PER_IP_PER_HOUR,
    windowMs: 60 * 60_000,
  });
  if (!created.ok) {
    console.warn(`[workspace] self-serve signup rate limited (${ip ? "per IP" : "no client IP"})`);
    /*
      Null, so the caller shows /no-access.

      Not the message this deserves — "try again later" would be truer than
      "no access" — and worth naming rather than leaving to be discovered. It
      is tolerable because a legitimate person creates one workspace and would
      have to make six Clerk accounts from one address within an hour to see
      it. If self-serve ever runs at volume this needs its own screen.
    */
    return null;
  }

  const name =
    user?.firstName || user?.username
      ? `${user?.firstName ?? user?.username}'s workspace`
      : "My workspace";

  const { workspace, agent } = await provisionWorkspace({
    name,
    ownerEmail: email,
    clerkUserId: userId,
  });
  return { workspace, agent };
}
