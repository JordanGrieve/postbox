/**
 * Widths only — every height is inherited from mail.css. Varied on purpose so
 * the pane reads as a stack of messages rather than a table.
 */
const CARDS = [
  { name: 118, time: 30, preview: "64%", from: 92 },
  { name: 146, time: 38, preview: "83%", from: 104 },
  { name: 96, time: 34, preview: "58%", from: 92 },
  { name: 132, time: 30, preview: "76%", from: 118 },
  { name: 108, time: 42, preview: "61%", from: 92 },
  { name: 152, time: 32, preview: "80%", from: 104 },
];

/**
 * The inbox list's cards, waiting: MailListSkeleton's, and MessageList's
 * the moment a tab is tapped. Goes inside .pbm-list-scroll, under a .pbk;
 * the page that renders it imports app/skeleton.css, since components/ does
 * not import from app/ (tests/import-direction.test.ts).
 */
export default function MailCardsSkeleton() {
  return CARDS.map((c, i) => (
    <div className="pbm-card" key={i} aria-hidden>
      <div className="pbm-card-top">
        <span className="pbm-card-name pbk-text pbk-text--fixed" style={{ width: c.name }}>
          &nbsp;
        </span>
        <span className="pbm-card-time pbk-text pbk-text--fixed" style={{ width: c.time }}>
          &nbsp;
        </span>
      </div>
      {/* Two lines in ONE preview, as the real one clamps to. Two previews
          had its margin twice, and made every card 4px too tall. */}
      <div className="pbm-card-preview">
        <span className="pbk-text" style={{ width: "92%" }}>
          &nbsp;
        </span>
        <span className="pbk-text" style={{ width: c.preview }}>
          &nbsp;
        </span>
      </div>
      <div className="pbm-card-from pbk-text" style={{ width: c.from }}>
        &nbsp;
      </div>
    </div>
  ));
}
