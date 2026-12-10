import "server-only";
import { ButtonLink } from "@/components/Button";
import { listCampaignRows } from "@/lib/campaign-send";
import { welcomeEmailEnabled } from "@/lib/welcome-store";
import { outboundStatus } from "@/lib/outbound-gate-store";
import { welcomeHeldNote } from "@/lib/outbound-gate";
import { STATUS_LABELS } from "./composer-model";
import { formatDay } from "./format-day";

/** Everything the Newsletters tab shows, in one go. */
export async function readNewsletters(workspaceId: number) {
  const [campaigns, welcomeSends, welcomeGate] = await Promise.all([
    listCampaignRows(workspaceId),
    welcomeEmailEnabled(workspaceId),
    // Whether a welcome would go out right now, without spending a slot of
    // the day's count. Since 28 Nov 2026 it stops for billing, a pause or a
    // trial's spent day (lib/outbound-gate.ts), and "Sent automatically"
    // beside a welcome that is being skipped is the silence that rule exists
    // to end.
    outboundStatus(workspaceId, "welcome"),
  ]);
  return { campaigns, welcomeSends, welcomeGate };
}

/** The Newsletters tab on /newsletters: the welcome email, then each one. */
export default async function NewsletterRows({
  data,
}: {
  /** Started by the page, so it runs beside the tiles' read. */
  data: ReturnType<typeof readNewsletters>;
}) {
  const { campaigns, welcomeSends, welcomeGate } = await data;

  return (
    <ul className="nl-ov-list" aria-label="Newsletters">
      {/*
        The welcome newsletter, pinned first. Not a campaign — it goes
        to one person at the moment they subscribe — but this is where
        a client looks for "the emails my newsletter sends" (Jordan,
        14 Sep 2026), and it sends to real customers unedited.
      */}
      <li className="nl-ov-row">
        <div className="nl-ov-row-text">
          <p className="nl-ov-row-name">Welcome email</p>
          <p className="nl-ov-row-meta">
            {!welcomeSends
              ? "Off — nobody gets a welcome email"
              : welcomeGate.ok
                ? "Sent automatically when someone signs up"
                : welcomeHeldNote(welcomeGate.refusal)}
          </p>
        </div>
        <ButtonLink
          variant="secondary"
          href="/newsletters/welcome"
          className="nl-ov-act"
          aria-label="Edit the welcome email"
        >
          Edit
        </ButtonLink>
      </li>
      {campaigns.map((c) => {
        const draft = c.status === "draft";
        return (
          <li key={c.id} className="nl-ov-row">
            <div className="nl-ov-row-text">
              <p className="nl-ov-row-name">{c.name || "Untitled"}</p>
              <p className="nl-ov-row-meta">
                {c.status === "imported"
                  ? // From the old tool: it went out, but not to anybody counted here.
                    c.sentAt
                    ? `Sent ${formatDay(c.sentAt)}, before Postbox`
                    : "Sent before Postbox"
                  : c.sentAt
                  ? `Sent ${formatDay(c.sentAt)} to ${c.recipientCount.toLocaleString()} ${
                      c.recipientCount === 1 ? "person" : "people"
                    }`
                  : draft
                    ? "Not sent yet"
                    : STATUS_LABELS[c.status]}
              </p>
            </div>
            {(!c.sentAt || c.status === "imported") && (
              <span className="nl-status" data-status={c.status}>
                {STATUS_LABELS[c.status]}
              </span>
            )}
            <ButtonLink
              variant="secondary"
              href={`/newsletters/write?id=${c.id}`}
              className="nl-ov-act"
              // 2.4.9: "View" and "Keep writing" alone do not say which.
              aria-label={`${draft ? "Keep writing" : "View"} ${c.name || "Untitled"}`}
            >
              {draft ? "Keep writing" : "View"}
            </ButtonLink>
          </li>
        );
      })}
      {campaigns.length === 0 && (
        <li className="nl-ov-empty">
          No newsletters yet. Write one and it appears here.
        </li>
      )}
    </ul>
  );
}
