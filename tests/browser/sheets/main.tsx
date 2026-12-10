/*
  The two bottom sheets and the menu drawer, for tests/sheets-browser.test.ts.

  components/Modal.tsx and components/mail/ContactRail.tsx are the real ones.
  The impersonation pill and the drawer are their markup only: both components
  need the server, and what is tested about them is the stylesheet.

    ?show=rail    the contact sheet, open
    ?show=drawer  the phone menu, open
    (neither)     a page with a button that opens a long modal
*/
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "@/app/globals.css";
import "@/app/mail.css";
import "@/app/(admin)/impersonation-banner.css";
import "@/components/trial-banner.css";
import ModalButton from "@/components/ModalButton";
import ContactRail from "@/components/mail/ContactRail";

const show = new URLSearchParams(location.search).get("show");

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

createRoot(document.getElementById("root")!).render(
  <>
    <div className="pbi-banner">
      <button type="button" className="pbi-stop">Stop</button>
    </div>
    <div className="pbt-slot" />
    <div className="pb-shell pbm">
      <div className="pb-sidebar" data-open={show === "drawer"}>
        <a href="#main">Inbox</a>
      </div>
      {show === "drawer" && <div className="pb-scrim" />}
      <main className="pb-main pbm-main" id="main">
        <div className="pbm-page">
          <h1>Page</h1>
          <ModalButton label="Open it" title="A long one" closeLabel="Close a long one">
            {Array.from({ length: 40 }, (_, i) => (
              <p key={i}>Line {i + 1}</p>
            ))}
          </ModalButton>
          {show === "rail" && <Rail />}
        </div>
      </main>
    </div>
  </>,
);
