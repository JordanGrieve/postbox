import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveViewer } from "@/lib/viewer";
import { listCampaigns } from "@/lib/campaign-send";
import { DEFAULT_WELCOME, getWelcomeEmail } from "@/lib/welcome-store";
import { outboundStatus } from "@/lib/outbound-gate-store";
import { welcomeHeldNote } from "@/lib/outbound-gate";
import { listSubscriberPage, parseStatus, statusCounts } from "../subscribers/queries";
import People from "./People";
import { STATUS_LABELS } from "./composer-model";
import "../../newsletter.css";

export const metadata = { title: "Newsletter" };

/**
 * /newsletters — the overview, from Jordan's mockup (19 Nov 2026).
 *
 * What a client comes here to see, in the order they look for it: what this
 * is for, how many people signed up, when the last one went out, then either
 * the newsletters (the default tab) or the people (?tab=people). Writing one
 * is a button at the top that opens /newsletters/write; "Keep writing" and
 * "View" open a campaign there.
 *
 * The People tab is the subscriber list that was /subscribers and its own
 * row in the navigation ("we are removing subscribers and moving it into
 * there"); /subscribers redirects here.
 *
 * Server-rendered, both tabs: they are links, so each has its own URL and
 * survives a refresh and the back button.
 */
export default async function NewslettersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; status?: string; page?: string }>;
}) {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const workspace = viewer.workspace;

  const { tab, status: statusParam, page: pageParam } = await searchParams;
  const onPeople = tab === "people";
  const status = parseStatus(statusParam);
  const page = Math.max(1, Math.floor(Number(pageParam)) || 1);

  const [campaigns, welcome, counts, people, welcomeGate] = await Promise.all([
    listCampaigns(workspace.id),
    getWelcomeEmail(workspace.id),
    statusCounts(workspace.id),
    // Only on the People tab: the Newsletters tab does not show anyone.
    onPeople ? listSubscriberPage(workspace.id, status, page) : null,
    // Whether a welcome would go out right now, without spending a slot of
    // the day's count. Since 28 Nov 2026 it stops for billing, a pause or a
    // trial's spent day (lib/outbound-gate.ts), and "Sent automatically"
    // beside a welcome that is being skipped is the silence that rule exists
    // to end.
    outboundStatus(workspace.id, "welcome"),
  ]);
  const welcomeSends = welcome ? welcome.enabled : DEFAULT_WELCOME.enabled;

  // The newest SENT campaign, for the "Last newsletter" tile.
  const lastSent = campaigns
    .filter((c) => c.sentAt !== null)
    .reduce<Date | null>(
      (latest, c) => (latest === null || c.sentAt! > latest ? c.sentAt! : latest),
      null,
    );

  return (
    <div className="pbm-page pb-scroll">
      <div className="nl-overview">
        <header className="nl-ov-head">
          <div>
            <h1 className="nl-ov-title">Newsletter</h1>
            <p className="nl-ov-sub">
              Send news and offers to people who signed up on your website.
            </p>
          </div>
          <div className="nl-ov-head-acts">
            <Link prefetch={false} href="/newsletters/import/issues" className="stg-button stg-button--secondary">
              Import past newsletters
            </Link>
            <Link prefetch={false} href="/newsletters/write" className="stg-button">
              Write a newsletter
            </Link>
          </div>
        </header>

        <div className="nl-ov-tiles">
          <div className="nl-ov-tile">
            <p className="nl-ov-tile-label">People signed up</p>
            <p className="nl-ov-tile-value">{counts.subscribed.toLocaleString()}</p>
          </div>
          <div className="nl-ov-tile">
            <p className="nl-ov-tile-label">Last newsletter</p>
            <p className="nl-ov-tile-value">
              {lastSent ? formatDay(lastSent) : "None yet"}
            </p>
          </div>
        </div>

        {/* Links, not buttons: each tab is its own URL. The inbox's segmented
            tabs (.pbm-tabs in mail.css), so both pages switch the same way. */}
        <nav className="pbm-tabs nl-ov-tabs" aria-label="Newsletter">
          <Link prefetch={false}
            href="/newsletters"
            className="pbm-tab"
            data-on={!onPeople || undefined}
            aria-current={!onPeople ? "page" : undefined}
          >
            Newsletters
          </Link>
          <Link prefetch={false}
            href="/newsletters?tab=people"
            className="pbm-tab"
            data-on={onPeople || undefined}
            aria-current={onPeople ? "page" : undefined}
          >
            People
            <span className="pbm-tab-count">{counts.subscribed.toLocaleString()}</span>
          </Link>
        </nav>

        {people ? (
          <People
            workspaceName={workspace.name}
            counts={counts}
            rows={people.rows}
            hasMore={people.hasMore}
            status={status}
            page={page}
          />
        ) : (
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
              <Link prefetch={false}
                href="/newsletters/welcome"
                className="stg-button stg-button--secondary nl-ov-act"
                aria-label="Edit the welcome email"
              >
                Edit
              </Link>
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
                  <Link prefetch={false}
                    href={`/newsletters/write?id=${c.id}`}
                    className="stg-button stg-button--secondary nl-ov-act"
                    // 2.4.9: "View" and "Keep writing" alone do not say which.
                    aria-label={`${draft ? "Keep writing" : "View"} ${c.name || "Untitled"}`}
                  >
                    {draft ? "Keep writing" : "View"}
                  </Link>
                </li>
              );
            })}
            {campaigns.length === 0 && (
              <li className="nl-ov-empty">
                No newsletters yet. Write one and it appears here.
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * "3 Nov", or "3 Nov 2025" outside this year. Formatted on the server, in
 * UK English, which is every workspace today; a date with no time of day
 * carries no timezone risk worth a client island.
 */
function formatDay(d: Date): string {
  const sameYear = d.getUTCFullYear() === new Date().getUTCFullYear();
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "Europe/London",
  });
}
