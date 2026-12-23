"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq, and } from "drizzle-orm";
import { db } from "@/db";
import { agents } from "@/db/schema";
import { resolveViewer } from "@/lib/viewer";
import { recordOperatorAction } from "@/lib/operator-actions";
import { getAgentByEmail } from "@/lib/data";
import { freshInvite, renewInvite } from "@/lib/workspace";
import { INVITE_TTL_HOURS } from "@/lib/invite-expiry";
import { sendInviteEmail } from "@/lib/email";
import { checkOutbound } from "@/lib/outbound-gate-store";
import { EMAIL_FROM_ADDRESS } from "@/lib/config";
import { checkInvite, checkRevoke, seatLimit } from "@/lib/team";
import { addInviteWithinSeats } from "@/lib/team-store";
import { getWorkspaceEntitlement } from "@/lib/billing-query";
import { seatsForPlan } from "@/lib/pricing";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { listTeam } from "./queries";

/**
 * Team management for a CLIENT workspace.
 *
 * ── SERVER ACTIONS ARE UNTRUSTED POST ENDPOINTS ──
 * Same discipline as app/(admin)/admin/actions.ts: every action re-resolves the
 * viewer and re-reads the team from the database before deciding anything.
 * Nothing is trusted from the form except the email string and the target id,
 * and the target id is checked against the caller's OWN team — so an id
 * belonging to another workspace finds no match and deletes nothing.
 *
 * ── THE INVITE IS CLAIMED BY EMAIL AND LINK ──
 * lib/workspace.ts matches a placeholder row by verified address on first
 * sign-in, and since 28 Nov 2026 also needs the secret from the link in the
 * invite email (lib/invite-link.ts), so a typo no longer hands a stranger a
 * client's customer mail on its own. The rules that guard the address live
 * in lib/team.ts, where they are tested. It can be claimed for 48 hours
 * (lib/invite-expiry.ts); inviting the same address again renews it with a
 * new link, and the old link stops working.
 */

/*
 * ── INVITES ARE RATE LIMITED, PER WORKSPACE ──
 * Every invite, and every re-send, emails an address the tenant typed, from
 * our domain, with the tenant's own business name in the subject. Seats cap
 * how many people can be on the team at once, not how many invitations go
 * out: invite, remove, invite again was a loop with no end. Twenty in twelve
 * hours is two full Business teams' worth plus every typo, and a ceiling on
 * what one workspace can make us send to strangers.
 *
 * Durable (lib/rate-limit-store.ts), because the in-memory limiter is per
 * serverless instance and so no limit at all. Twelve hours sits well inside
 * the 24 hours after which pruneRateLimits deletes a window.
 */
const TEAM_INVITES_PER_WINDOW = 20;
const TEAM_INVITE_WINDOW_MS = 12 * 60 * 60_000;

/** What the client's access log says when an invite wrote nothing. */
const NOT_ADDED = {
  // They do hold an invite, just not from this press.
  already: (email) => `Team: the second invite to ${email} was not needed; they were already invited`,
  full: (email) => `Team: ${email} was not invited after all (the team was full)`,
  busy: (email) => `Team: ${email} was not invited after all (too many invites at once)`,
} satisfies Record<
  Exclude<Awaited<ReturnType<typeof addInviteWithinSeats>>, "added">,
  (email: string) => string
>;

/** The caller's workspace and their own agent row, or a redirect. */
async function requireClient() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  return viewer;
}

// Reads live in ./queries.ts, NOT here. Every export from a "use server"
// module is a callable POST endpoint, so an exported read taking a workspace
// id would be a public read of any tenant’s team. See that file.
const readTeam = listTeam;

function back(error?: string, notice?: string): never {
  const params = new URLSearchParams();
  if (error) params.set("error", error);
  if (notice) params.set("notice", notice);
  const qs = params.toString();
  revalidatePath("/settings/team");
  redirect(qs ? `/settings/team?${qs}` : "/settings/team");
}

export async function inviteTeammateAction(formData: FormData): Promise<void> {
  const viewer = await requireClient();
  const team = await readTeam(viewer.workspace!.id);
  await inviteAddress(viewer, team, String(formData.get("email") ?? ""));
}

/**
 * "Resend invite" on a pending row. Takes the row's id, checked against the
 * caller's OWN team like revoke, and sends that address down exactly the
 * invite path above — where an address already pending here is a renewal.
 */
export async function resendTeammateInviteAction(formData: FormData): Promise<void> {
  const viewer = await requireClient();
  const team = await readTeam(viewer.workspace!.id);
  const targetId = Number(formData.get("agentId"));
  const target = team.find((m) => m.id === targetId && m.pending);
  if (!Number.isInteger(targetId) || !target) {
    back("That invite has changed since this page loaded. Try again.");
  }
  await inviteAddress(viewer, team, target.email);
}

/**
 * The one invite path: a new address gets a new row, an address already
 * pending on this team gets its 48 hours renewed, and either way the email
 * goes out. Not exported — every export of a "use server" file is a public
 * endpoint, and this one trusts its arguments.
 */
async function inviteAddress(
  viewer: Awaited<ReturnType<typeof requireClient>>,
  team: Awaited<ReturnType<typeof readTeam>>,
  raw: string,
): Promise<void> {
  const workspace = viewer.workspace!;
  const address = raw.trim().toLowerCase();

  // Does anybody hold this address ANYWHERE? Asked across all workspaces on
  // purpose: the claim matches by email, so the same address in two
  // workspaces means the first sign-in claims whichever row the query returns
  // first. An expired invite holds nothing (getAgentByEmail), and this team's
  // own pending row is left out, because inviting that person again is a
  // renewal rather than a duplicate.
  const ownPending = team.find(
    (m) => m.pending && m.email.trim().toLowerCase() === address,
  );
  const existing = await getAgentByEmail(
    address,
    ownPending ? { agentId: ownPending.id } : {},
  );

  // Seats come from the PLAN, not from a single global constant. The pricing
  // page sells 1 / 3 / 10 people, so a Starter customer inviting nine
  // colleagues would be a promise on the page taking money that the code
  // taking it does not keep.
  const seats = await planSeatsFor(workspace.id);

  const check = checkInvite({
    email: raw,
    team,
    existingAnywhere: existing !== null,
    planSeats: seats.allowed,
    upgradeTo: seats.upgradeTo,
  });
  if (!check.ok) back(check.error);

  // Counted only once the invite is valid, so a typo the form refused does
  // not spend the allowance.
  const allowed = await rateLimitDurable(`team-invite:ws:${workspace.id}`, {
    max: TEAM_INVITES_PER_WINDOW,
    windowMs: TEAM_INVITE_WINDOW_MS,
  });
  if (!allowed.ok) {
    back("Too many invites have been sent from this workspace recently. Try again later.");
  }

  // A Postbox operator inviting someone as the client is recorded first, or
  // refused (lib/operator-actions.ts). Operators cannot remove anyone:
  // checkRevoke allows only the owner, and an operator is never on the team.
  const unrecorded = await recordOperatorAction(
    "operator_settings_changed",
    check.renew === undefined
      ? `Team: invited ${check.email}`
      : `Team: re-sent the invite to ${check.email}`,
  );
  if (unrecorded) back(unrecorded);

  // The link's secret goes into this one email and nowhere else; the row keeps
  // only its hash. A renewal replaces it, so an older email's link stops working.
  let secret: string;
  if (check.renew === undefined) {
    const invite = freshInvite();
    // Counted again inside the insert: two invites sent together could both
    // pass the check above and both take the last seat (lib/team-store.ts).
    const added = await addInviteWithinSeats({
      workspaceId: workspace.id,
      email: check.email,
      limit: seatLimit(seats.allowed),
      invite: invite.row,
    });
    if (added !== "added") {
      // The access log already says "invited", because the record is written
      // before the act (lib/operator-actions.ts). Say what happened. If
      // this line cannot be written, the refusal below still stands.
      await recordOperatorAction("operator_settings_changed", NOT_ADDED[added](check.email));
    }
    if (added === "already") {
      back(undefined, `${check.email} was invited a moment ago. If the email doesn’t arrive, press Resend invite.`);
    }
    if (added === "full") {
      back("Somebody else was invited at the same moment, and your team is now full. Remove somebody first.");
    }
    if (added === "busy") back("That invite wasn’t added. Try again.");
    secret = invite.secret;
  } else {
    const renewed = await renewInvite(check.renew, workspace.id);
    // Signed in, or removed, since the page loaded.
    if (!renewed) back("That invite has changed since this page loaded. Try again.");
    secret = renewed.secret;
  }

  // Postbox may have paused this workspace's sending (lib/outbound-gate-store.ts).
  // The row still stands, as for a failed email, and the notice says why no
  // email went.
  const gate = await checkOutbound(workspace.id, "team_invite");
  if (!gate.ok) {
    back(undefined, `Added ${check.email}, but no invite email was sent. ${gate.message}`);
  }

  // Best effort, and the invite stands either way — the row IS the invite, so
  // a failed email means "resend it", not "the person was not invited". Said
  // plainly in the notice rather than reported as success.
  const sent = await sendInviteEmail({
    to: check.email,
    businessName: workspace.name,
    from: EMAIL_FROM_ADDRESS,
    inviterEmail: viewer.email,
    // Their own copy, not the owner's "Set up your inbox" (28 Nov 2026).
    kind: "teammate",
    secret,
  }).catch((err) => {
    // The error only: the arguments hold the link's secret.
    console.error("[team] invite email failed:", err);
    return { sent: false } as const;
  });

  // On a failed email there is no "tell them to sign up" fallback any more:
  // without the link in the email, signing up claims nothing.
  back(
    undefined,
    sent.sent
      ? `${check.renew === undefined ? "Invited" : "Sent a new invite to"} ${check.email}. They'll get an email with a link to sign in, which works for ${INVITE_TTL_HOURS} hours.`
      : `Added ${check.email}, but the invite email couldn't be sent, so they can't join yet. Press Resend invite to try again.`,
  );
}

export async function revokeTeammateAction(formData: FormData): Promise<void> {
  const viewer = await requireClient();
  const workspace = viewer.workspace!;

  const targetId = Number(formData.get("agentId"));
  if (!Number.isInteger(targetId)) back("That person isn’t on your team.");

  const team = await readTeam(workspace.id);
  const self = team.find(
    (m) => m.email.toLowerCase() === viewer.email.toLowerCase(),
  );

  const check = checkRevoke({
    targetId,
    // -1 when the viewer has no agent row of their own — an operator inside a
    // client workspace by impersonation. They are not on the team, so the
    // "can't remove yourself" rule cannot apply to them, and the remaining
    // rules still do.
    selfId: self?.id ?? -1,
    team,
  });
  if (!check.ok) back(check.error);

  // The workspace predicate is INSIDE the delete, not a check above it. Same
  // rule as every other mutating statement here: a check-then-write can be
  // raced, and this one deletes access to customer data.
  const removed = await db
    .delete(agents)
    .where(and(eq(agents.id, targetId), eq(agents.workspaceId, workspace.id)))
    .returning({ email: agents.email });

  if (removed.length === 0) back("That person isn’t on your team.");

  console.info(
    "[team] %s removed agent %d from workspace %d",
    self ? `agent ${self.id}` : "an operator",
    targetId,
    workspace.id,
  );
  back(undefined, `Removed ${removed[0].email}.`);
}



/**
 * Seats this workspace's plan allows, and the next plan up if there is one.
 *
 * A workspace on trial gets TRIAL_SEATS (3, lib/pricing.ts), enough to try a
 * shared inbox as a team. A comped workspace gets whatever plan it was comped
 * onto, which for everything predating billing is Business.
 *
 * Returns null seats when entitlement cannot be resolved, which seatLimit()
 * reads as "fall back to the absolute ceiling". Failing open is deliberate: a
 * broken lookup should not stop a paying customer adding their own staff.
 */
async function planSeatsFor(workspaceId: number): Promise<{
  allowed: number | null;
  upgradeTo: { name: string; seats: number } | null;
}> {
  const e = await getWorkspaceEntitlement(workspaceId);
  if (!e) return { allowed: null, upgradeTo: null };
  return seatsForPlan(e.plan);
}
