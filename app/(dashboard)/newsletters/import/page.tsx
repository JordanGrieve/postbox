import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveViewer } from "@/lib/viewer";
import ImportFlow from "./ImportFlow";
import "../../../settings.css";
import "../../../newsletter.css";
import "../../../subscribers.css";

export const metadata = { title: "Import subscribers" };

/**
 * /newsletters/import — bring an existing newsletter list across.
 *
 * Reached from the People tab. Jordan, Nov 2026: "if they have an existing
 * newsletter and they're coming to us, how do we get all their newsletter
 * emails onto ours?" Upload, see what would happen to every row, correct the
 * columns, say where the list came from and vouch for the consent, import.
 *
 * Everything that decides anything happens on the server
 * (app/api/subscribers/import, lib/subscriber-import.ts); the flow is a
 * client island only because it holds the chosen file between the check and
 * the import.
 */
export default async function ImportSubscribersPage() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");

  return (
    <div className="pbm-page pb-scroll">
      <div className="nw">
        <header className="nw-head">
          <Link prefetch={false} className="stg-button stg-button--secondary nw-back" href="/newsletters?tab=people">
            ← People
          </Link>
          <div className="nw-head-row">
            <div className="nw-head-text">
              <h1 className="nw-title">Import subscribers</h1>
              <p className="nw-sub">From Mailchimp, Substack, Shopify, Kit or any CSV file. A ZIP export works as it is.</p>
            </div>
          </div>
        </header>
        <ImportFlow />
      </div>
    </div>
  );
}
