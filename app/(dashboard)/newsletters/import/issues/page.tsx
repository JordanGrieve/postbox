import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveViewer } from "@/lib/viewer";
import IssuesImportFlow from "./IssuesImportFlow";
import "../../../../settings.css";
import "../../../../newsletter.css";
import "../../../../subscribers.css";

export const metadata = { title: "Import past newsletters" };

/**
 * /newsletters/import/issues — a client's back catalogue from the tool they
 * used before (lib/newsletter-import.ts). Reached from the Newsletters rail.
 * Imported issues appear in the rail marked "Imported": readable, duplicable,
 * never sent.
 */
export default async function ImportIssuesPage() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");

  return (
    <div className="pbm-page pb-scroll">
      <div className="nw">
        <header className="nw-head">
          <Link prefetch={false} className="stg-button stg-button--secondary nw-back" href="/newsletters">
            ← Newsletters
          </Link>
          <div className="nw-head-row">
            <div className="nw-head-text">
              <h1 className="nw-title">Import past newsletters</h1>
              <p className="nw-sub">
                From Substack, Mailchimp or Beehiiv. They appear in your list as imported, ready to read or reuse. Text
                comes across; pictures and formatting do not.
              </p>
            </div>
          </div>
        </header>
        <IssuesImportFlow />
      </div>
    </div>
  );
}
