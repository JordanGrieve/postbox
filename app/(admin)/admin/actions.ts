"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdminRow, ADMIN_WS_COOKIE } from "@/lib/viewer";
import { recordAdminAction } from "@/lib/admin-audit";
import { parseId } from "@/lib/ids";
import { addAdmin, findAdminByEmail, getAdminById, removeAdmin } from "@/lib/admin";
import {
  ADMIN_IMP_COOKIE,
  endImpersonation,
  endOpenSessionsForAdmin,
  endOpenSessionsForWorkspace,
  startImpersonation,
} from "@/lib/impersonation";
import {
  getAgentByEmail,
  getWorkspaceById,
  deleteWorkspace,
  getPendingAgent,
  rotateWorkspaceApiKey,
  setSignupConfirmation,
} from "@/lib/data";
import {
  provisionWorkspace,
  generateApiKey,
  ownerClerkId,
  renewInvite,
  withdrawTeammateInvite,
} from "@/lib/workspace";
import { deleteWorkspaceFiles } from "@/lib/attachment-store";
import { forgetAtProvider } from "@/lib/sending-domain-store";
import { isWithdrawableInvite } from "@/lib/invite-expiry";
import type { Admin } from "@/db/schema";
import { getBugReport, markBugReportFixed, reopenBugReport } from "@/lib/bug-reports";
import { sendInviteEmail } from "@/lib/email";
import { EMAIL_FROM_ADDRESS } from "@/lib/config";
import { isValidEmail } from "@/lib/http";
import {
  decideAccessRequest,
  getAccessRequest,
  linkAccessRequestWorkspace,
  MAX_BUSINESS_NAME,
  reopenAccessRequest,
} from "@/lib/access-requests";
import {
  PAUSE_REASON_MAX,
  pauseWorkspaceSending,
  resumeWorkspaceSending,
} from "@/lib/sending-pause";
import { extendedTrialStart, isTrialExtension, trialEndsAt } from "@/lib/trial";
import { compPlan, returnToTrial, setTrialStart } from "@/lib/trial-controls";
import { GRANTABLE } from "@/lib/pricing";
import { formatDate } from "@/lib/utc-time";

const REQUESTS = "/admin?section=requests";

function requestsError(message: string): never {
  redirect(`${REQUESTS}&error=${encodeURIComponent(message)}`);
}

/**
 * One address, one workspace — as the operator applies it (28 Nov 2026).
 *
 * getAgentByEmail finds whoever holds an address in ANY workspace: a
 * signed-in member, a demo seed, or an invite still in its 48 hours. A
 * tenant's teammate invite counted, so any tenant could stop the operator
 * creating a workspace for somebody, approving their request, or renewing
 * their invite, simply by inviting the address first. Now such an invite is
 * withdrawn: recorded first and fail-closed ("invite_withdrawn", naming the
 * workspace whose invite it was), then deleted. Anything else still holds the
 * address and the caller refuses as before — isWithdrawableInvite says why an
 * owner's invite is not withdrawn.
 *
 * The refusals stay in the callers and name no other workspace. They are
 * shown only to operators, but the rule for tenants (lib/team.ts) is that
 * where an address is held is not theirs to learn, and the console keeps it.
 *
 * True when the address is free. Not exported: every export of a "use
 * server" file is a public endpoint, and this trusts its arguments.
 */
async function freeAddressForOperator(
  email: string,
  actor: Admin,
  why: string,
  except: { agentId?: number } = {},
): Promise<boolean> {
  // Rounds rather than one pass, for an address held twice (which
  // getAgentByEmail exists to prevent). Bounded, so a row that keeps coming
  // back cannot loop. A withdrawal that finds the invite claimed meanwhile
  // deletes nothing, and the next round sees the new member and refuses.
  for (let round = 0; round < 3; round++) {
    const holder = await getAgentByEmail(email, except);
    if (!holder) return true;
    if (!isWithdrawableInvite(holder)) return false;
    const holderWorkspace = await getWorkspaceById(holder.workspaceId);
    await recordAdminAction({
      action: "invite_withdrawn",
      actorAdminId: actor.id,
      actorEmail: actor.email,
      targetId: holder.workspaceId,
      targetLabel: holderWorkspace?.name ?? null,
      detail: `teammate invite to ${email}, withdrawn ${why}`,
    });
    await withdrawTeammateInvite(holder.id);
  }
  return (await getAgentByEmail(email, except)) === null;
}

/**
 * Approve a request for access from /no-access: create the requester's
 * workspace on their own login, and email them.
 *
 * The workspace's agent row carries the requester's real Clerk id rather than
 * an INVITE_ placeholder. They are already signed up, so there is nothing to
 * claim: the next page they load finds their workspace and sends them to the
 * inbox.
 *
 * Logged first and fail-closed, like createClientAction, and as the same
 * action ("workspace_created") because that is what it does. Then the
 * request is moved out of pending only if it is still pending, so a
 * double-click or a second operator cannot create two workspaces. If creating
 * the workspace fails after that, the request goes back to pending rather
 * than reading as approved with nothing behind it.
 */
export async function approveAccessRequestAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("requestId"));
  if (id === null) requestsError("Invalid request.");

  // The operator may correct the name before approving; it starts as what the
  // requester typed.
  const name = String(formData.get("name") ?? "").trim();
  if (!name) requestsError("A business name is required.");
  if (name.length > MAX_BUSINESS_NAME) {
    requestsError(`Keep the business name under ${MAX_BUSINESS_NAME} characters.`);
  }

  const request = await getAccessRequest(id);
  if (!request || request.status !== "pending") {
    requestsError("That request has already been dealt with.");
  }
  // One email, one workspace — the rule createClientAction keeps. They may
  // have been invited by hand since asking. A tenant's teammate invite to the
  // address is withdrawn rather than allowed to block this, and an expired
  // one never counted (freeAddressForOperator).
  if (
    !(await freeAddressForOperator(
      request.email,
      actor,
      `to approve access request #${request.id}`,
    ))
  ) {
    requestsError(
      `${request.email} is already linked to a workspace. Decline the request instead.`,
    );
  }

  await recordAdminAction({
    action: "workspace_created",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetLabel: name,
    detail: `owner ${request.email}, from access request #${request.id}`,
  });

  const decided = await decideAccessRequest(id, "approved", actor.id);
  if (!decided) requestsError("That request has already been dealt with.");

  let workspaceId: number;
  try {
    const created = await provisionWorkspace({
      name,
      ownerEmail: request.email,
      clerkUserId: request.clerkUserId,
    });
    workspaceId = created.workspace.id;
  } catch (err) {
    await reopenAccessRequest(id);
    throw err;
  }
  await linkAccessRequestWorkspace(id, workspaceId);

  // Best effort, as for an invite: the workspace exists either way, and the
  // banner says whether they were told. No link secret: the workspace is on
  // their own login, so there is no invite to claim and the button is the inbox.
  const email = await sendInviteEmail({
    to: request.email,
    businessName: name,
    from: EMAIL_FROM_ADDRESS,
    inviterEmail: actor.email,
    kind: "approved",
  });

  revalidatePath("/admin");
  redirect(
    `${REQUESTS}&approved=${encodeURIComponent(name)}&emailed=${email.sent ? "1" : "0"}`,
  );
}

/**
 * Turn a request down. Nothing is deleted: the request stays, marked
 * declined, and the requester's /no-access page says it was not approved
 * instead of offering the form again. No email is sent.
 */
export async function declineAccessRequestAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("requestId"));
  if (id === null) requestsError("Invalid request.");

  const request = await getAccessRequest(id);
  if (!request || request.status !== "pending") {
    requestsError("That request has already been dealt with.");
  }

  await recordAdminAction({
    action: "access_request_declined",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetLabel: request.email,
    detail: `${request.businessName}, access request #${request.id}`,
  });

  const decided = await decideAccessRequest(id, "declined", actor.id);
  if (!decided) requestsError("That request has already been dealt with.");

  revalidatePath("/admin");
  redirect(`${REQUESTS}&declined=${encodeURIComponent(request.email)}`);
}

const BUGS = "/admin?section=bugs";

/** Bug reports pane: an open report is dealt with. Audited, like a decline. */
export async function markBugReportFixedAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("reportId"));
  if (id === null) redirect(`${BUGS}&error=${encodeURIComponent("Invalid report.")}`);

  const report = await getBugReport(id);
  if (!report || report.status !== "open") {
    redirect(`${BUGS}&error=${encodeURIComponent("That report has already been marked fixed.")}`);
  }

  await recordAdminAction({
    action: "bug_report_fixed",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetLabel: report.reporterEmail,
    detail: `bug report #${report.id}`,
  });
  await markBugReportFixed(id, actor.id);

  revalidatePath("/admin");
  redirect(BUGS);
}

/** Bug reports pane: undo a "Mark fixed" pressed too soon. */
export async function reopenBugReportAction(formData: FormData): Promise<void> {
  await requireAdminRow();
  const id = parseId(formData.get("reportId"));
  if (id === null) redirect(`${BUGS}&error=${encodeURIComponent("Invalid report.")}`);
  await reopenBugReport(id);
  revalidatePath("/admin");
  redirect(BUGS);
}

/**
 * Server Actions run as untrusted POST endpoints, so every one re-checks the
 * caller is an admin via requireAdmin() before doing anything.
 */

const IMP_COOKIE_OPTS = {
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  // These two cookies gate entry into a client's data. Off in development so
  // http://localhost still works; on everywhere else, so they are never sent
  // over plaintext.
  secure: process.env.NODE_ENV === "production",
} as const;

/**
 * Pick a client to work within, and open the audit record for doing so.
 *
 * The order matters: the impersonation_sessions row is written FIRST and the
 * cookies only afterwards. If the audit write fails we bail out without
 * setting anything, because an operator inside a client workspace with no row
 * naming them is the exact situation this exists to prevent. It fails closed —
 * but only on the recording, never on the permission: who may impersonate is
 * unchanged.
 */
export async function selectWorkspaceAction(formData: FormData): Promise<void> {
  const admin = await requireAdminRow();
  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");

  // Optional and free-text. Empty stays empty — a blank reason is recorded as
  // "none given", not padded out with a plausible one.
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);

  let sessionId: number;
  try {
    sessionId = await startImpersonation({ admin, workspace, reason });
  } catch {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Couldn't open the access record, so you were not let in. Impersonation is only permitted when it can be logged — try again.",
      )}`,
    );
  }

  const store = await cookies();
  store.set(ADMIN_WS_COOKIE, String(id), IMP_COOKIE_OPTS);
  store.set(ADMIN_IMP_COOKIE, String(sessionId), IMP_COOKIE_OPTS);
  redirect("/inbox");
}

/**
 * Leave the client workspace and close the audit row. Called from the banner
 * that sits over the tenant dashboard, so this is the one exit an operator can
 * always reach from wherever they are.
 *
 * endOpenSessionsForAdmin runs as well as endImpersonation: it sweeps up rows
 * left open by an earlier abandoned visit in another browser or tab, which the
 * cookie alone knows nothing about.
 */
export async function stopImpersonatingAction(): Promise<void> {
  const admin = await requireAdminRow();

  const store = await cookies();
  const sessionId = parseId(store.get(ADMIN_IMP_COOKIE)?.value);
  if (sessionId !== null) {
    // Only this operator's own session, whatever the cookie says.
    await endImpersonation(sessionId, admin.id, "stopped");
  }
  await endOpenSessionsForAdmin(admin.id, "stopped");

  store.delete(ADMIN_WS_COOKIE);
  store.delete(ADMIN_IMP_COOKIE);
  redirect("/admin?section=access");
}

/**
 * Onboard a new client: create their workspace now with a pending INVITE_
 * agent. When someone signs up with the matching email, resolveWorkspace
 * connects them to this workspace (instead of provisioning a blank one).
 *
 * Ticking "Beta tester" creates it on the beta plan (29 Dec 2026), so the
 * invite sent below states the beta's terms and not the trial's.
 */
export async function createClientAction(formData: FormData): Promise<void> {
  // The row, not just the email: an audit entry has to name a specific
  // operator id rather than whatever address was on the session.
  const actor = await requireAdminRow();
  const adminEmail = actor.email;

  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const plan = formData.get("plan") === "beta" ? "beta" : "trial";

  if (!name) redirect("/admin?error=Client name is required.");
  if (!isValidEmail(email)) redirect("/admin?error=A valid client email is required.");

  // One email = one workspace. An admin's email is allowed — an operator can
  // run their own business on the product — and gets their real Clerk id on
  // the row when they have one, so the console never shows their own
  // workspace as awaiting a sign-in that already happened. See ownerClerkId.
  // A tenant's teammate invite to the address is withdrawn, and an expired
  // one never counted (freeAddressForOperator).
  if (!(await freeAddressForOperator(email, actor, `so it could own ${name}`))) {
    redirect("/admin?error=That email is already linked to a workspace.");
  }
  const ownerAdmin = await findAdminByEmail(email);

  /*
    Logged BEFORE the mutation and fail-closed — see lib/admin-audit.ts. For a
    creation the asymmetry barely matters; it is written this way so all four
    actions read the same, because the one where it matters enormously is the
    delete below and a log with two different conventions is one somebody
    reasons about wrongly under pressure.
  */
  await recordAdminAction({
    action: "workspace_created",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetLabel: name,
    detail: plan === "beta" ? `owner ${email}, beta tester` : `owner ${email}`,
  });

  const { inviteSecret } = await provisionWorkspace({
    name,
    ownerEmail: email,
    clerkUserId: ownerClerkId(ownerAdmin),
    plan,
  });

  // An operator who owns the workspace is already in the console; an
  // invitation to sign up would tell them to do something they have done.
  // (Their row is claimed without a link: claimInviteForEmail's `operator`.)
  if (ownerAdmin) {
    revalidatePath("/admin");
    redirect(`/admin?created=${encodeURIComponent(name)}&self=1`);
  }
  // Not an admin, so ownerClerkId gave an INVITE_ id and provisionWorkspace
  // made its secret. Unreachable otherwise; said loudly if it ever is.
  if (!inviteSecret) throw new Error("[admin] a client invite was created without a link");

  // Best-effort invite email — the workspace exists either way, and the
  // banner tells the admin whether the client was emailed. Its button is the
  // only copy of the link's secret; Resend invite makes a new one.
  const invite = await sendInviteEmail({
    to: email,
    businessName: name,
    from: EMAIL_FROM_ADDRESS,
    inviterEmail: adminEmail,
    kind: "client",
    secret: inviteSecret,
    plan,
  });

  revalidatePath("/admin");
  redirect(
    `/admin?created=${encodeURIComponent(name)}&emailed=${invite.sent ? "1" : "0"}`,
  );
}

/**
 * Remove a fellow admin. You can never remove yourself — which also
 * guarantees at least one admin always remains.
 */
export async function removeAdminAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();
  const selfEmail = actor.email;

  const id = parseId(formData.get("adminId"));
  if (id === null) redirect("/admin?error=Invalid admin.");

  const target = await getAdminById(id);
  if (!target) redirect("/admin?error=That admin no longer exists.");
  if (target.email === selfEmail) {
    redirect("/admin?error=You can't remove your own admin access.");
  }

  // They may be sitting inside a client right now. Their access ends with this
  // click, so the audit row has to end here too — a moment later the admins row
  // is gone and nothing points at their open session any more. The log rows
  // survive the delete (admin_id goes null, admin_email is frozen).
  await recordAdminAction({
    action: "admin_revoked",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: target.id,
    targetLabel: target.email,
  });

  await endOpenSessionsForAdmin(id, "admin_removed");
  await removeAdmin(id);
  revalidatePath("/admin");
  redirect(`/admin?removed=${encodeURIComponent(target.email)}`);
}

/**
 * Re-send the sign-up invitation for a client who hasn't joined yet, with a
 * fresh 48 hours to claim it (lib/invite-expiry.ts) and a new link — which is
 * also how an expired one is brought back, and how an invite sent before
 * links carried a secret gets one. The previous email's link stops working.
 */
export async function resendInviteAction(formData: FormData): Promise<void> {
  // The row, not just the email: withdrawing a tenant's invite is recorded
  // against a specific operator.
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");

  const pending = await getPendingAgent(id);
  if (!pending) {
    redirect("/admin?error=That client has already signed in — nothing to resend.");
  }

  // While it was expired the address was free, so somebody else may have
  // been given it since. Renewing this one too would put two claimable rows
  // on one address, and the first sign-in would pick between them. A
  // tenant's teammate invite is withdrawn instead (freeAddressForOperator).
  if (
    !(await freeAddressForOperator(
      pending.email,
      actor,
      `to renew its invite to own ${workspace.name}`,
      { agentId: pending.id },
    ))
  ) {
    redirect(
      "/admin?error=That email is now linked to another workspace, so this invite can't be renewed.",
    );
  }
  const renewed = await renewInvite(pending.id, id);
  // Claimed since getPendingAgent, or a SEED_ demo row: nothing to send.
  if (!renewed) {
    redirect("/admin?error=That workspace has no invite to resend.");
  }

  const invite = await sendInviteEmail({
    to: pending.email,
    businessName: workspace.name,
    from: EMAIL_FROM_ADDRESS,
    inviterEmail: actor.email,
    kind: "client",
    secret: renewed.secret,
    plan: workspace.plan,
  });

  redirect(
    `/admin?created=${encodeURIComponent(workspace.name)}&emailed=${invite.sent ? "1" : "0"}`,
  );
}

/**
 * Permanently delete a client workspace — double-confirmed: the admin must
 * first click Delete (opens the confirm panel), then type the workspace's
 * exact name. Everything in it (tickets, messages, contacts, agents) is
 * erased by cascade, and its bug reports and its people's access requests
 * with it (deleteWorkspace). The client's login itself remains in Clerk; if
 * they sign in again they'd start a fresh blank workspace.
 */
export async function deleteClientAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  const confirmName = String(formData.get("confirmName") ?? "").trim();
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");

  // Second confirmation: the typed name must match exactly.
  if (confirmName !== workspace.name) {
    redirect(
      `/admin?delete=${id}&error=${encodeURIComponent(
        "The name you typed didn't match — nothing was deleted.",
      )}`,
    );
  }

  /*
    The row this whole table exists for. Written BEFORE the delete and
    fail-closed, because deleteWorkspace cascades away every ticket, message,
    label and subscriber this client had, and once it has run there is no
    workspace row left to name.

    targetLabel is a snapshot for that reason, and admin_actions deliberately
    has NO foreign key to workspaces — the cascade this schema uses elsewhere
    would delete the record OF the deletion, which is precisely the entry
    somebody would come looking for.
  */
  await recordAdminAction({
    action: "workspace_deleted",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail: workspace.inboundEmail,
  });

  // Before the delete, not after: the audit rows' workspace_id is "set null"
  // so they outlive the workspace, and once it is null there is nothing left
  // to match an open session on.
  await endOpenSessionsForWorkspace(id, "workspace_deleted");

  const deleted = await deleteWorkspace(id);
  // The files on its conversations, which are not in the database. Never throws.
  if (deleted) await deleteWorkspaceFiles(id);
  // Its own domain, out of our Resend account too. This never throws.
  if (deleted?.sendingDomainId) await forgetAtProvider(deleted.sendingDomainId);

  // If any admin was acting inside this workspace, clear the selection.
  const store = await cookies();
  if (store.get(ADMIN_WS_COOKIE)?.value === String(id)) {
    store.delete(ADMIN_WS_COOKIE);
    store.delete(ADMIN_IMP_COOKIE);
  }

  revalidatePath("/admin");
  redirect(`/admin?deleted=${encodeURIComponent(workspace.name)}`);
}

/**
 * Replace a client's public ingestion key.
 *
 * ── WHY THIS IS HERE AND NOT ON THE CLIENT'S OWN PAGE ──
 * It was on the Install page: one button, no role check, offered to every team
 * member a client invites, and irreversible. What it costs is their live
 * contact form, which goes on posting to a dead key until somebody edits their
 * website — the failure the ingestion route calls "THE bakery case", which ran
 * for six weeks before anyone noticed. What it protects is close to nothing:
 * the key authorises POSTing a ticket or a signup, cannot read a single row,
 * and ships in the client's own page source by design.
 *
 * So it is a repair for abuse we can see and they cannot, and the re-install
 * afterwards has to be arranged by someone who knows it is coming. Jordan,
 * 14 Sep 2026: "this should be our call, no? not theirs."
 *
 * The new key goes back in the redirect on purpose. It is not a secret — it is
 * about to be pasted into a public web page — and the operator needs to hand
 * it to whoever is doing the re-install.
 */
export async function rotateKeyAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");

  // Same shape of confirmation as the delete: the name, typed. Both actions
  // break something at the client's end that they did not ask for, and this is
  // the one that looks harmless in a list of buttons.
  const confirmName = String(formData.get("confirmName") ?? "").trim();
  if (confirmName !== workspace.name) {
    redirect(
      `/admin?rotate=${id}&error=${encodeURIComponent(
        "The name you typed didn't match — the key was not changed.",
      )}`,
    );
  }

  const updated = await rotateWorkspaceApiKey(workspace.id, generateApiKey());
  if (!updated) redirect("/admin?error=That workspace no longer exists.");

  /*
    Recorded AFTER the rotation, unlike the delete above, and the difference is
    deliberate: a delete destroys the row the record names, so it has to be
    written while there is still something to name. Here the workspace survives
    and the thing worth recording is that the key actually changed — logging an
    intention that then failed would put a rotation in the log that never
    happened, and send somebody hunting for a re-install nobody needs.

    The old key is not stored. It is dead, it identifies nothing, and writing
    it down would only make the log a list of keys.
  */
  await recordAdminAction({
    action: "workspace_key_rotated",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail: `new key ${updated.apiKey}`,
  });

  revalidatePath("/admin");
  redirect(
    `/admin?account=${workspace.id}&rotated=${encodeURIComponent(
      workspace.name,
    )}&key=${encodeURIComponent(updated.apiKey)}`,
  );
}

/**
 * Switch a client between single and double opt-in for newsletter signups.
 *
 * ── WHY AN OPERATOR AND NOT THE CLIENT ──
 * Single opt-in is the default and it is what a client wants: no confirmation
 * click, so nobody is lost between the form and their inbox. What it risks is
 * not theirs. Campaigns for every workspace without its own address leave under
 * one sending domain, and all of them through one mail account, so a list
 * filling with typos, bots and addresses a stranger typed produces the bounces
 * and complaints that degrade delivery for everybody else. The party that pays
 * is the platform, so the switch belongs to the platform.
 *
 * No typed confirmation. Unlike the rotate and the delete this breaks nothing
 * and is reversible in one click, in both directions — and a confirmation
 * ritual on a harmless control is how people learn to type past the ones that
 * matter.
 */
export async function setOptInAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");

  // The checkbox's value, read as the state being MOVED TO rather than as a
  // toggle. A form that posts "flip it" races itself: two clicks on a slow
  // connection land as two flips and the operator gets back what they started
  // with, having been told twice that it changed.
  const required = String(formData.get("required") ?? "") === "1";

  const updated = await setSignupConfirmation(workspace.id, required);
  if (!updated) redirect("/admin?error=That workspace no longer exists.");

  // After the write, like the rotation: what is worth recording is that the
  // setting actually moved. Both states are named in the detail, because "off"
  // alone reads differently depending on what somebody assumes the default is.
  await recordAdminAction({
    action: "workspace_optin_changed",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail: required
      ? "signups now require a confirmation link (double opt-in)"
      : "signups now subscribe immediately (single opt-in)",
  });

  revalidatePath("/admin");
  redirect(`/admin?account=${workspace.id}&optin=${required ? "double" : "single"}`);
}

// ── Sending pause ────────────────────────────────────────────────

/**
 * The reason a pause or resume form carried, or a redirect saying it is
 * required. Required both ways: a pause nobody explained is one nobody can
 * safely lift, and a resume nobody explained is one nobody can account for.
 */
function requiredReason(formData: FormData, id: number): string {
  const reason = String(formData.get("reason") ?? "").trim();
  if (!reason) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Say why. The reason is recorded in the action log with your name.",
      )}`,
    );
  }
  return reason.slice(0, PAUSE_REASON_MAX);
}

/**
 * Stop ALL outbound mail from one workspace: replies, acknowledgements,
 * welcome and confirmation emails, test sends, campaigns (Send now and the
 * sweep) and team invites. Enforced in checkOutbound
 * (lib/outbound-gate-store.ts), which every send path asks. Inbound mail and
 * form submissions keep arriving — the client loses the ability to send, never
 * their customers' enquiries.
 *
 * Until this existed, the only answer to a tenant abusing the shared sending
 * reputation was deleting the workspace, which deleted those enquiries too.
 *
 * No typed name, unlike the delete and the key rotation: it breaks nothing
 * that Resume does not restore, and the required reason is the pause for
 * thought. Recorded BEFORE the write and fail-closed, so a client's sending
 * cannot stop without a row naming who stopped it.
 */
export async function pauseSendingAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");
  if (workspace.sendingPausedAt) {
    redirect(`/admin?account=${id}&error=${encodeURIComponent("Sending is already paused.")}`);
  }
  const reason = requiredReason(formData, id);

  await recordAdminAction({
    action: "workspace_sending_paused",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail: reason,
  });

  const paused = await pauseWorkspaceSending(workspace.id, reason);
  if (!paused) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Nothing changed: sending was already paused, or the workspace has gone.",
      )}`,
    );
  }

  revalidatePath("/admin");
  redirect(`/admin?account=${id}&paused=${encodeURIComponent(workspace.name)}`);
}

/** Lift a pause. Recorded first, with its reason, like the pause. */
export async function resumeSendingAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");
  if (!workspace.sendingPausedAt) {
    redirect(`/admin?account=${id}&error=${encodeURIComponent("Sending is not paused.")}`);
  }
  const reason = requiredReason(formData, id);

  await recordAdminAction({
    action: "workspace_sending_resumed",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail: reason,
  });

  const resumed = await resumeWorkspaceSending(workspace.id);
  if (!resumed) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Nothing changed: sending was not paused, or the workspace has gone.",
      )}`,
    );
  }

  revalidatePath("/admin");
  redirect(`/admin?account=${id}&resumed=${encodeURIComponent(workspace.name)}`);
}

// ── Trial and plan ───────────────────────────────────────────────

/**
 * Give a trial more days, or restart it today. Moves trialStartedAt; see
 * extendedTrialStart in lib/trial.ts for why, and for what it does to the
 * trial's ticket ceiling.
 *
 * Recorded before the write, fail-closed, with the old and new end dates in
 * the detail — "extended the trial" says nothing anyone can check later.
 */
export async function extendTrialAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");
  if (workspace.plan !== "trial") {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Only a workspace on the trial can have its trial extended.",
      )}`,
    );
  }

  const extension = isTrialExtension(String(formData.get("extension") ?? ""));
  if (extension === null) {
    redirect(`/admin?account=${id}&error=${encodeURIComponent("Pick how long to extend it by.")}`);
  }

  const now = new Date();
  const was = trialEndsAt(workspace.trialStartedAt);
  const start = extendedTrialStart(workspace.trialStartedAt, extension, now);
  const ends = trialEndsAt(start);

  await recordAdminAction({
    action: "workspace_trial_extended",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail:
      (extension === "restart" ? "restarted today" : `+${extension} days`) +
      `; trial now ends ${formatDate(ends)} (was ${formatDate(was)})`,
  });

  const updated = await setTrialStart(workspace.id, start);
  if (!updated) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Nothing changed: the workspace is no longer on the trial.",
      )}`,
    );
  }

  revalidatePath("/admin");
  redirect(
    `/admin?account=${id}&extended=${encodeURIComponent(workspace.name)}&ends=${encodeURIComponent(
      formatDate(ends),
    )}`,
  );
}

/**
 * Free access: a paid plan with no Stripe subscription, which lib/trial.ts
 * calls comped — entitled to everything, never expiring, nothing owed.
 * Refused while a live subscription exists (stripeSubscriptionId is cleared
 * by the webhook the moment one ends, so non-null means live): comping over
 * it would leave the customer charged for one plan and entitled to another.
 * Also how an already comped workspace moves between paid plans, and how a
 * workspace becomes a beta tester (10 Dec 2026): free too, with limits.
 */
export async function compPlanAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");

  const rawPlan = String(formData.get("plan") ?? "");
  const plan = GRANTABLE.find((p) => p.id === rawPlan);
  if (!plan) redirect(`/admin?account=${id}&error=${encodeURIComponent("Pick a plan to give them.")}`);

  if (workspace.stripeSubscriptionId) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "This workspace has a live Stripe subscription, so its plan follows Stripe. Cancel or change it there first.",
      )}`,
    );
  }
  if (workspace.plan === plan.id) {
    redirect(`/admin?account=${id}&error=${encodeURIComponent(`They are already on ${plan.name}.`)}`);
  }

  await recordAdminAction({
    action: "workspace_plan_comped",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail: `${plan.name}, free, no Stripe subscription (was ${workspace.plan})`,
  });

  const updated = await compPlan(workspace.id, plan.id);
  if (!updated) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Nothing changed: a Stripe subscription appeared on this workspace while you were deciding.",
      )}`,
    );
  }

  revalidatePath("/admin");
  redirect(
    `/admin?account=${id}&comped=${encodeURIComponent(workspace.name)}&plan=${encodeURIComponent(plan.name)}`,
  );
}

/**
 * End a comp: back to the trial plan, trial clock untouched (returnToTrial in
 * lib/trial-controls.ts says why). Only for a comped workspace or a beta
 * tester; somebody paying leaves through Stripe.
 */
export async function returnToTrialAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();

  const id = parseId(formData.get("workspaceId"));
  if (id === null) redirect("/admin?error=Invalid workspace.");

  const workspace = await getWorkspaceById(id);
  if (!workspace) redirect("/admin?error=That workspace no longer exists.");
  if (workspace.plan === "trial" || workspace.stripeSubscriptionId) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Only a comped workspace or a beta tester can be returned to the trial here.",
      )}`,
    );
  }

  const ends = trialEndsAt(workspace.trialStartedAt);
  await recordAdminAction({
    action: "workspace_returned_to_trial",
    actorAdminId: actor.id,
    actorEmail: actor.email,
    targetId: workspace.id,
    targetLabel: workspace.name,
    detail: `was ${workspace.plan === "beta" ? "a beta tester" : `${workspace.plan}, comped`}; trial ends ${formatDate(ends)}`,
  });

  const updated = await returnToTrial(workspace.id);
  if (!updated) {
    redirect(
      `/admin?account=${id}&error=${encodeURIComponent(
        "Nothing changed: the workspace is already on the trial, or now has a Stripe subscription.",
      )}`,
    );
  }

  revalidatePath("/admin");
  redirect(`/admin?account=${id}&untrialled=${encodeURIComponent(workspace.name)}`);
}

/** Grant super-admin to another email (a collaborator who can help clients). */
export async function addAdminAction(formData: FormData): Promise<void> {
  const actor = await requireAdminRow();
  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();
  if (isValidEmail(email)) {
    // Inside the guard on purpose: an invalid address grants nothing, and
    // logging the attempt would fill the record with typos and bury the
    // entries that actually changed who can reach every client's data.
    await recordAdminAction({
      action: "admin_granted",
      actorAdminId: actor.id,
      actorEmail: actor.email,
      targetLabel: email,
    });
    await addAdmin(email);
  }
  revalidatePath("/admin");
}
