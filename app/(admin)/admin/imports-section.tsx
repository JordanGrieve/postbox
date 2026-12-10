import { formatDateTime } from "@/lib/utc-time";
import { isImportSource, importSourceLabel } from "@/lib/subscriber-import";
import type { SubscriberImportRow } from "@/lib/subscriber-import-store";

/**
 * The console's record of every list a client imported (People tab →
 * Import subscribers), newest first. Read-only.
 *
 * On the Deliverability pane because that is what an imported list puts at
 * risk: one shared sending reputation. An old list's first campaign is the
 * one that bounces, so this is where an operator looks before and after it
 * goes out. Each row is the client's attestation; the detail (the exact
 * sentence, the file's hash) is in subscriber_imports.
 */
export function SubscriberImportsCard({ imports }: { imports: SubscriberImportRow[] }) {
  return (
    <div className="pba-card">
      <div className="pba-card-head">
        <h2 className="pba-card-title">Imported lists</h2>
      </div>
      {imports.length === 0 ? (
        <p className="pba-card-sub" style={{ padding: "0 var(--space-18) var(--space-18)" }}>
          No lists imported yet.
        </p>
      ) : (
        <div className="pba-table">
          <div className="pba-scroll">
            <div className="pba-row pba-row-head">
              <span>When</span>
              <span>Workspace</span>
              <span>Imported</span>
              <span>Skipped</span>
              <span>From</span>
            </div>
            {imports.map((r) => {
              const source =
                r.sourceTool === "other" && r.sourceDetail
                  ? r.sourceDetail
                  : isImportSource(r.sourceTool)
                    ? importSourceLabel(r.sourceTool)
                    : r.sourceTool;
              return (
                <div className="pba-row pba-row-diag" key={r.id}>
                  <span>{formatDateTime(r.createdAt)}</span>
                  <span>{r.workspaceName ?? `#${r.workspaceId}`}</span>
                  <span>
                    {r.failedAt !== null
                      ? `None: stopped by the count check (${r.failureReason ?? "no reason recorded"})`
                      : `${r.importedCount.toLocaleString("en-GB")}${
                          r.completedAt === null
                            ? ` of ${r.newCount.toLocaleString("en-GB")}, did not finish`
                            : ""
                        }`}
                  </span>
                  <span>{r.skipped.toLocaleString("en-GB")}</span>
                  <span>
                    {source}, {r.fileName}, by {r.actorEmail}
                    {r.byOperator ? " (Postbox)" : ""}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
