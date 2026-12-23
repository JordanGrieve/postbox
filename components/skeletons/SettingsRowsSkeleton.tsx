import { Fragment } from "react";
import "../../app/skeleton.css";

/**
 * The skeleton for a settings page built as read-then-Change rows: Your
 * business, Auto-reply, Website & email and Billing (20 Nov 2026 designs).
 *
 * Wears the real classes from settings.css — .stg-wrap, .stg-head,
 * .stg-biz-group, .stg-biz-heading, .stg-biz and its rows — so the title, the
 * group headings, the row dividers and the Change column land exactly where
 * the page will, and nothing jumps when it swaps in.
 *
 * Laid out in GROUPS because the pages are: until 21 Nov 2026 this drew one
 * flat list, so on every page but Your business the headings ("Getting
 * messages in", "Your plan", …) appeared from nowhere and pushed the rows
 * down. A group with no `heading` is a bare list (Your business has one).
 *
 * ── WORDS, NOT WIDTHS (10 Dec 2026) ──
 * It took bar widths, so a subtitle that wraps to two lines was drawn as one
 * and every row below it dropped 21px when the page arrived. Each bar is now
 * the page's own words painted over, so it wraps where they do, at every
 * width. Where the words are the client's, they are an example of them.
 */
export type SkeletonRow = {
  /** Left out where the page keeps it for screen readers (Close workspace). */
  label?: string;
  value: string;
  note?: string;
  /** The words on its button; left out where the row has none. */
  action?: string;
  /** Opens in place (SettingRow), which also keeps a line for "Saved." */
  edits?: boolean;
};

export type SkeletonGroup = {
  /** The group's h2; left out for a list with no heading. */
  heading?: string;
  rows: readonly SkeletonRow[];
  /** A link under the rows (Auto-reply's "Preview what customers get"). */
  more?: string;
};

export default function SettingsRowsSkeleton({
  label,
  title,
  sub,
  groups,
  status,
  children,
}: {
  label: string;
  title: string;
  sub: string;
  groups: readonly SkeletonGroup[];
  /** Auto-reply's on/off card, which sits above the first group. */
  status?: { title: string; sub: string; action: string };
  /** Drawn above the groups: Billing's plan cards. */
  children?: React.ReactNode;
}) {
  return (
    <div className="stg-wrap pbk" role="status" aria-busy="true" aria-label={label}>
      <header className="stg-head" aria-hidden>
        <div className="stg-title pbk-text pbk-words">{title}</div>
        <div className="stg-sub pbk-text pbk-words">{sub}</div>
      </header>

      {status && (
        <div className="stg-biz-status" aria-hidden>
          <span className="stg-biz-status-dot pbk-fill" />
          <div className="stg-biz-status-text">
            <div className="stg-biz-status-title pbk-text pbk-words">{status.title}</div>
            <div className="stg-biz-status-sub pbk-text pbk-words">{status.sub}</div>
          </div>
          <span className="stg-button pbk-fill">{status.action}</span>
        </div>
      )}

      {children}

      {groups.map((g, gi) => {
        const list = (
          <div className="stg-biz" aria-hidden>
            {g.rows.map((r, i) => (
              <div className="stg-biz-row" key={i}>
                {r.label && <div className="stg-biz-label pbk-text pbk-words">{r.label}</div>}
                <div className="stg-biz-body">
                  <span className="stg-biz-value pbk-text pbk-words">{r.value}</span>
                  {r.note && (
                    <span className="stg-biz-note stg-biz-note--quiet pbk-text pbk-words">{r.note}</span>
                  )}
                  {/* SettingRow's "Saved." line: empty, but the body's gap
                      is above it, so a row that edits is 4px taller. */}
                  {r.edits && <span className="stg-biz-saved" />}
                </div>
                {r.action && (
                  <div className="stg-biz-side">
                    <span className="stg-button stg-button--tertiary pbk-fill">{r.action}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        );
        // The page puts a bare list straight into .stg-wrap; so does this.
        if (!g.heading) return <Fragment key={gi}>{list}</Fragment>;
        return (
          <div className="stg-biz-group" key={gi}>
            <div className="stg-biz-heading pbk-text pbk-words" aria-hidden>
              {g.heading}
            </div>
            {list}
            {g.more && (
              <span className="stg-button stg-button--tertiary stg-biz-flush pbk-fill" aria-hidden>
                {g.more}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
