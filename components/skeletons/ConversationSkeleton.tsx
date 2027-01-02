/**
 * An open conversation, waiting: the messages and, beside them, the contact's
 * details. Two panes, siblings of the list, as Thread.tsx draws them.
 *
 * One component for the two places it shows, the @thread slot's loading.tsx
 * and the cold load's (dashboard)/loading.tsx. It was written out in both
 * until 10 Dec 2026, and every change to the conversation had to be made
 * twice.
 *
 *  · the rail is `data-rail="auto"`, the same state Thread mounts it in, so
 *    it is a column on a wide screen and absent below it. Hardcoding "open"
 *    would put it across the thread on a tablet;
 *  · the thread pane carries no `data-hide-mobile`: on a phone the thread IS
 *    the screen while a ticket is open, and the list is the pane that hides.
 *
 * The route that renders it imports app/skeleton.css, since components/ does
 * not import from app/ (tests/import-direction.test.ts).
 */
export default function ConversationSkeleton() {
  return (
    <>
      <ThreadSkeleton />
      <RailSkeleton />
    </>
  );
}

/**
 * A bubble is a solid block in the real UI too, so it is drawn as one block
 * rather than as three stacked bars. The newlines are what give it its real
 * height: .pbm-bubble is `white-space: pre-wrap`, so each one is a genuine
 * 13.5px/1.55 line box.
 */
const NBSP = " ";
// px on the BUBBLE, not % on the wrap: the bubble has its own max-width, so a
// wide wrap left an outbound bubble short of the right edge, under a caption
// that reached it. The wrap now shrinks to the bubble, as the real one does.
const BUBBLES: { out: boolean; lines: number; width: number }[] = [
  { out: false, lines: 3, width: 420 },
  { out: true, lines: 2, width: 340 },
  { out: false, lines: 2, width: 460 },
  { out: true, lines: 4, width: 380 },
];

function ThreadSkeleton() {
  return (
    <section
      className="pbm-thread pbk"
      role="status" aria-busy="true"
      aria-label="Loading conversation"
    >
      <header className="pbm-thread-head" aria-hidden>
        {/* The phone's back button; .pbm-back hides it on desktop. */}
        <span className="pbm-icon-btn pbm-back pbk-fill" />
        <div className="pbm-thread-who">
          <p className="pbm-thread-name pbk-text" style={{ width: 168, maxWidth: "100%" }}>
            &nbsp;
          </p>
          <p className="pbm-thread-email pbk-text" style={{ width: 208, maxWidth: "100%" }}>
            &nbsp;
          </p>
        </div>
        {/* Mark as done, then Details: the header's two controls since the
            simple inbox (18 Nov 2026). */}
        <div className="pbm-thread-actions">
          <span className="stg-button stg-button--secondary pbk-fill">
            <span style={{ width: 15 }} />
            Mark as done
          </span>
          <span className="pbm-icon-btn pbk-fill" />
        </div>
      </header>

      {/* No subject row: the thread dropped it on 19 Nov 2026 (Thread.tsx). */}
      <div className="pbm-transcript pb-scroll" aria-hidden>
        <div className="pbm-transcript-list">
          {BUBBLES.map((b, i) => (
            <div key={i} className="pbm-bubble-row" data-out={b.out || undefined}>
              <div className="pbm-bubble-wrap">
                {/* Who and when sit ABOVE the bubble, as in Thread.tsx. */}
                <p
                  className="pbm-bubble-meta pbk-text"
                  style={{ width: 132, marginLeft: b.out ? "auto" : undefined }}
                >
                  &nbsp;
                </p>
                <div className="pbm-bubble pbk-fill" style={{ width: b.width, maxWidth: "100%" }}>
                  {Array.from({ length: b.lines }, () => NBSP).join("\n")}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* The reply card is real chrome, not data, but it arrives with the
          rest of the pane, so its box is reserved here or the transcript would
          jump when it lands: the "Reply to …" label, the 72px writing box,
          then the note, Attach files and Send along its foot (Thread.tsx,
          19 Nov 2026, 2 Jan 2027). */}
      <div className="pbm-composer-wrap" aria-hidden>
        <div className="pbm-composer pbm-reply-card">
          <span className="pbm-reply-label pbk-text pbk-words">Reply to them</span>
          <div className="pbm-composer-input" />
          <div className="pbm-reply-foot">
            {/* Painted in a span: the paragraph itself is the flexible half
                of the row, so a bar on it would always be full width. */}
            <p className="pbm-composer-foot">
              <span className="pbk-text pbk-words">
                Sends as Your business and moves this to Done. If they write back, it comes back to To reply.
              </span>
            </p>
            <span className="stg-button stg-button--tertiary">
              <span className="pbk-text pbk-words">
                <span style={{ display: "inline-block", width: 24 }} />
                Attach files
              </span>
            </span>
            <span className="stg-button pbk-fill">
              Send
              <span style={{ width: 15 }} />
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

function RailSkeleton() {
  return (
    <aside
      className="pbm-rail pbk"
      data-rail="auto"
      aria-busy="true"
      aria-label="Loading contact details"
    >
      <div className="pbm-rail-head" aria-hidden>
        <span className="pbm-rail-title pbk-text" style={{ width: 92 }}>
          &nbsp;
        </span>
        <span className="pbm-rail-close pbk-fill" />
      </div>

      <div className="pbm-rail-card" aria-hidden>
        {/* The two label/value pairs ContactRail renders. */}
        {[
          ["First got in touch", "3 September 2026"],
          ["Conversations with you", "12"],
        ].map(([label, value]) => (
          <div key={label}>
            <p className="pbm-rail-label pbk-text pbk-words">{label}</p>
            <p className="pbm-rail-value pbk-text pbk-words">{value}</p>
          </div>
        ))}
      </div>

      <span className="pbm-rail-title pbm-rail-title--sub pbk-text pbk-words" aria-hidden>
        Notes
      </span>
      {/* ContactNotes: the add-note box first, then the list, which for most
          customers is the "nothing noted yet" paragraph. */}
      <div className="pbn-form" aria-hidden>
        {/* A textarea of two rows. */}
        <div className="pbn-input pbk-fill" style={{ whiteSpace: "pre" }}>
          {[NBSP, NBSP].join("\n")}
        </div>
      </div>
      <p className="pbm-rail-void pbk-text" aria-hidden>
        Nothing noted about this customer yet. Anything you write here — a dietary requirement, what they usually
        order, what was agreed on a call — is for your team only. The customer never sees it.
      </p>
    </aside>
  );
}
