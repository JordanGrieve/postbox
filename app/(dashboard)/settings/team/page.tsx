import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveViewer } from "@/lib/viewer";
import { sortTeam, seatLimit } from "@/lib/team";
import { getWorkspaceEntitlement } from "@/lib/billing-query";
import { seatsForPlan } from "@/lib/pricing";
import { initials } from "@/lib/tickets";
import {
  inviteTeammateAction,
  resendTeammateInviteAction,
  revokeTeammateAction,
} from "./actions";
import { listTeam } from "./queries";
import InviteMember from "./InviteMember";
import { Button } from "@/components/Button";
import ConfirmButton from "@/components/ConfirmButton";
import { InfoRow, RowGroup, RowLink } from "../rows";

export const metadata = { title: "Team · Settings" };

/**
 * Who else can get into this workspace.
 *
 * ── WHY IT LOOKS LIKE A WARNING ──
 * There is ONE role distinction and it is narrow: only the owner can remove
 * people. Everything else an invite grants is total access — read every
 * customer message, reply as the business, change the settings, send campaigns.
 * It was claimed by EMAIL MATCH alone, so a mistyped address handed a stranger
 * the inbox. Since 28 Nov 2026 the claim also needs the secret in the invite
 * email's link (lib/invite-link.ts) — which a stranger at a mistyped address
 * still receives. So the warning stands.
 *
 * A screen that presented that as a tidy "+ Add member" would be lying by
 * omission. The consequence is stated next to the field, before the button.
 *
 * Server Component with plain form posts: no client JavaScript, so it works the
 * same way the rest of Settings does and needs no hydration to be usable.
 */
export default async function TeamSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const workspace = viewer.workspace;

  const { error, notice } = await searchParams;
  const team = sortTeam(await listTeam(workspace.id));

  /*
   * Derived from the SAME list the server action re-reads, matched by email
   * rather than trusted from anywhere else. This only decides what to render;
   * checkRevoke makes the real decision on every request.
   */
  const viewerIsOwner = team.some(
    (m) =>
      m.role === "owner" &&
      m.email.toLowerCase() === viewer.email.toLowerCase(),
  );
  // Seats follow the PLAN, and a trial has TRIAL_SEATS — the same answer the
  // invite action gets (seatsForPlan), so the button and the server agree.
  const ent = await getWorkspaceEntitlement(workspace.id);
  const seats = ent ? seatsForPlan(ent.plan) : { allowed: null, upgradeTo: null };
  const limit = seatLimit(seats.allowed);
  const nextPlan = seats.upgradeTo;

  // >= not >, and "over" is a state that can be reached WITHOUT inviting
  // anybody: downgrading from Business to Growth leaves eight people in a
  // three-seat plan. Nobody is signed out for that — removing people from a
  // shared inbox because of a billing change is how a support desk loses its
  // staff on a Monday morning. They stay; only new invites are refused.
  const full = team.length >= limit;
  const overLimit = team.length > limit;

  return (
    <div className="stg-wrap">
      <header className="stg-head stg-head--action">
        <h1 className="stg-title">Team</h1>
        {/* Only while a seat is free: a full plan has nothing to add with,
            and says why in the section below instead. */}
        {!full && <InviteMember action={inviteTeammateAction} />}
      </header>

      {error && (
        <p className="stg-identity-warn" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="stg-notice" role="status">
          {notice}
        </p>
      )}

      <section className="stg-section">
        <h2 className="stg-section-title">
          {team.length} {team.length === 1 ? "person" : "people"}
        </h2>
        {/*
          No "only the owner can remove people" notice any more. It was said
          once at the top for members; Jordan on 9 Sep 2026: "these should be
          known, we will have a FAQ thing later. so remove them." The rule
          still holds (checkRevoke refuses anybody else) — it is just not
          explained on this screen.
        */}

        <ul className="stc-list">
          {team.map((m) => {
            const isSelf =
              m.email.toLowerCase() === viewer.email.toLowerCase();
            return (
              <li className="stc-row" key={m.id}>
                <span className="stc-avatar" aria-hidden>
                  {initials(m.email)}
                </span>
                <span className="stc-person">
                  <span className="stc-name">
                    {m.email}
                    {isSelf && <span className="stg-you"> — you</span>}
                    {m.role === "owner" && (
                      <span className="stg-owner"> · Owner</span>
                    )}
                  </span>
                  <span className="stc-email">
                    {m.expired
                      ? "Invite expired"
                      : m.pending
                        ? "Invited — hasn’t signed in yet"
                        : "Has signed in"}
                  </span>
                </span>
                <span className="stc-meta">
                  {/*
                    Renews the invite for 48 hours and sends the email again
                    (checkInvite's renew). Anyone on the team may, as anyone
                    may invite; it counts against the workspace's invite
                    limit like any other.
                  */}
                  {m.pending && (
                    <form action={resendTeammateInviteAction}>
                      <input type="hidden" name="agentId" value={m.id} />
                      <Button
                        variant="secondary"
                        type="submit"
                        aria-label={`Resend invite to ${m.email}`}
                      >
                        Resend invite
                      </Button>
                    </form>
                  )}
                  {/*
                    No button for yourself. Removing your own access is one
                    click from having no way back in, and the recovery path is
                    "email the operator", which is not a feature.

                    No button for the owner either. Everyone here has the same
                    powers — that is said plainly on the invite form — but an
                    invitee being able to delete the person whose business this
                    is was never part of that bargain, and since an invite is
                    claimed by whoever signs in with the address, it is a
                    mis-typed invite away rather than a disgruntled-staff story.

                    checkRevoke refuses both server-side. Hiding the buttons
                    only removes the temptation and the pointless round trip.
                  */}
                  {/*
                    Only the owner. checkRevoke refuses anybody else
                    server-side, so this is not the security boundary — it is
                    there so a member is not shown a button that always fails.
                  */}
                  {viewerIsOwner && !isSelf && m.role !== "owner" && team.length > 1 && (
                    /* Asks first (3.3.6; 28 Nov 2026 review): removing
                       someone signs them out of this workspace at once. */
                    <ConfirmButton
                      label="Remove"
                      ariaLabel={`Remove ${m.email}`}
                      variant="tertiary"
                      title={`Remove ${m.email}?`}
                      confirmText="Remove"
                      closeLabel="Close remove teammate"
                      action={revokeTeammateAction}
                      fields={{ agentId: m.id }}
                    >
                      <p>
                        They lose access to this workspace straight away. You
                        can invite them again later.
                      </p>
                    </ConfirmButton>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      {/*
        The invite form lives in a modal behind "Add new member" at the top
        (InviteMember.tsx) since 17 Nov 2026. This section stays only for a
        full plan, where there is no button and the reason has to be said.
      */}
      {full && (
      <section className="stg-section">
        <h2 className="stg-section-title">Add someone</h2>
          <p className="stg-section-sub">
            {team.length} of {limit} {limit === 1 ? "person" : "people"} on
            your plan.
            {overLimit && (
              <>
                {" "}
                <b>Nobody has been signed out</b>; you can&rsquo;t add anyone
                until you&rsquo;re back within it.
              </>
            )}{" "}
            {nextPlan && nextPlan.seats > limit ? (
              <Link prefetch={false} href="/settings/billing" className="stg-biz-inline">
                Upgrade to {nextPlan.name} for {nextPlan.seats}
              </Link>
            ) : (
              <>Remove somebody to add another.</>
            )}
          </p>
      </section>
      )}

      {/* The other half of "who has access": visits by Postbox staff. Its own
          page, reached from here since the settings tabs went (21 Nov 2026). */}
      <RowGroup title="Postbox access">
        <InfoRow
          label="Access log"
          value="Every time someone from Postbox opened your workspace"
          action={
            <RowLink href="/settings/access-log" label="View the access log">
              View
            </RowLink>
          }
        />
      </RowGroup>
    </div>
  );
}
