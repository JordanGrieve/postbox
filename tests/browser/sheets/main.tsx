/*
  The two bottom sheets, the menu drawer and the bars at the top of a phone,
  for tests/sheets-browser.test.ts.

  components/Modal.tsx and components/mail/ContactRail.tsx are the real ones,
  and so is the measurer inside the trial banner. The impersonation pill, the
  drawer, the top bar and the conversation header are their markup only: those
  components need the server, and what is tested about them is the stylesheet.

    ?show=rail    the contact sheet, open
    ?show=drawer  the phone menu, open
    ?show=list    the top bar under a long trial banner and the pill
    ?show=thread  a conversation's header under the same two
    (neither)     a page with a button that opens a long modal
*/
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "@/app/globals.css";
import "@/app/mail.css";
import "@/app/(admin)/impersonation-banner.css";
import "@/components/trial-banner.css";
import { Button } from "@/components/Button";
import ModalButton from "@/components/ModalButton";
import TrialBannerMeasure from "@/components/TrialBannerMeasure";
import ContactRail from "@/components/mail/ContactRail";

const show = new URLSearchParams(location.search).get("show");
const bars = show === "list" || show === "thread";

function Rail() {
  const [state, setState] = useState<"open" | "closed">("open");
  return (
    <ContactRail
      contact={{
        name: "Lesley Calder",
        email: "lesley@example.com",
        ticketCount: 2,
        firstSeenIso: "2026-11-01T10:00:00Z",
      }}
      state={state}
      onClose={() => setState("closed")}
    />
  );
}

function TopBar() {
  return (
    <header className="pb-topbar pbm-topbar" data-thread={show === "thread" || undefined}>
      <button type="button" className="pbm-burger" aria-label="Open navigation">
        &#9776;
      </button>
      <div className="pbm-topbar-text">
        <div className="pbm-topbar-name">Postbox</div>
        <div className="pbm-topbar-sub">viewing as admin</div>
      </div>
    </header>
  );
}

function ThreadHead() {
  return (
    <section className="pbm-thread">
      <header className="pbm-thread-head">
        <a href="#list" className="pbm-icon-btn pbm-back" aria-label="Back to the list">
          &#8249;
        </a>
        <div className="pbm-thread-who">
          <h1 className="pbm-thread-name">lesley.calder.orders@example.com</h1>
          <p className="pbm-thread-email">lesley.calder.orders@example.com</p>
        </div>
        <div className="pbm-thread-actions">
          <Button variant="secondary">Mark as done</Button>
          <button type="button" className="pbm-icon-btn" aria-label="Show details">
            &#8942;
          </button>
        </div>
      </header>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <>
    <div className="pbi-banner">
      {bars && (
        <details className="pbi-disclosure">
          <summary className="pbi-summary">
            <span className="pbi-stripe" aria-hidden />
            <span className="pbi-name">Postbox</span>
            <span className="pbi-chev" aria-hidden />
          </summary>
        </details>
      )}
      <button type="button" className="pbi-stop">Stop</button>
    </div>
    {bars ? (
      <div className="pbt-slot" data-tone="block">
        <div className="pbt-banner" role="status">
          <span className="pbt-text">
            Your free trial has ended. Choose a plan to start sending newsletters again.
            <span className="pbt-reassure">
              Your inbox is working normally and nothing has been deleted.
            </span>
          </span>
          <Button>Choose a plan</Button>
        </div>
        <TrialBannerMeasure />
      </div>
    ) : (
      <div className="pbt-slot" />
    )}
    <div className="pb-shell pbm">
      <div className="pb-sidebar" data-open={show === "drawer"}>
        <a href="#main">Inbox</a>
      </div>
      {show === "drawer" && <div className="pb-scrim" />}
      {bars && <TopBar />}
      <main className="pb-main pbm-main" id="main">
        {show === "thread" ? (
          <ThreadHead />
        ) : (
          <div className="pbm-page">
            <h1>Page</h1>
            <ModalButton label="Open it" title="A long one" closeLabel="Close a long one">
              {Array.from({ length: 40 }, (_, i) => (
                <p key={i}>Line {i + 1}</p>
              ))}
            </ModalButton>
            {show === "rail" && <Rail />}
          </div>
        )}
      </main>
    </div>
  </>,
);
