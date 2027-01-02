/*
  The phone menu over a page longer than the screen, for
  tests/menu-browser.test.ts. components/mail/MailNavShell.tsx is the real one,
  inside the shell app/(dashboard)/layout.tsx builds.

    ?at=/settings  the route the menu thinks it is on
    ?tall          something under the shell makes the document itself long
*/
import { createRoot } from "react-dom/client";
import "@/app/globals.css";
import "@/app/mail.css";
import MailNavShell from "@/components/mail/MailNavShell";

const tall = new URLSearchParams(location.search).has("tall");

createRoot(document.getElementById("root")!).render(
  <>
    <div className="pb-shell pbm">
      <MailNavShell
        workspaceName="Open Door Bakery"
        userLabel="emma@opendoorbakery.example"
        counts={{ inbox: 3, closed: 1 }}
        billing={{ title: "Beta tester", body: "Free while you test.", cta: "See plans", urgent: false }}
        contactEmail="hello@postbox.example"
      />
      <main className="pb-main pbm-main" id="main">
        <div className="pbm-page pb-scroll">
          <h1>Page</h1>
          {Array.from({ length: 60 }, (_, i) => (
            <p key={i}>
              Line {i + 1}
              <span className="stg-sr-only">&nbsp;of sixty</span>
            </p>
          ))}
        </div>
      </main>
    </div>
    {tall && <div style={{ height: 3000 }} />}
  </>,
);
