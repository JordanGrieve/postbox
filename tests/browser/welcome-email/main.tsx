/*
  The welcome email screen, hydrated, for tests/welcome-email-keyboard.test.ts.

  The real WelcomeEmailForm inside the markup the route puts round it
  (app/(dashboard)/layout.tsx's main#main, the page's .pbm-page), with the
  stylesheets the route loads. The navigation column is left out: MailNav is
  covered by tests/dashboard-views-render.test.tsx.

  /api/welcome is answered here, in the page, so the screen can be driven
  with no server, no login and no database:

    ?refuse=1     every save is refused, as the server refuses one about no field
    ?noaddress=1  the workspace has no postal address, so it cannot switch on
    ?theme=dark   the palette, set before the first paint

  window.__harness.hold() makes the next answers wait until release(), so a
  test can look at a control WHILE it is busy rather than guess a delay.
*/
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
// In the page's order, because the order decides ties between sheets: the
// layouts' sheets, then the imports as page.tsx writes them. The form comes
// first there and brings the product editor's own sheet with it, then
// settings.css and newsletter.css. Until 5 Dec 2026 the editor brought
// newsletter.css itself, so settings.css loaded last. This file once put the
// sheets first, and showed a gap above the no-address warning that the page
// did not have (4 Dec 2026). The gap test measures both orders.
import "@/app/globals.css";
import "@/app/mail.css";
import WelcomeEmailForm from "@/app/(dashboard)/newsletters/welcome/WelcomeEmailForm";
import "@/app/settings.css";
import "@/app/newsletter.css";
import { DEFAULT_TEMPLATE_KEY } from "@/lib/newsletter";

const query = new URLSearchParams(location.search);
const refuse = query.get("refuse") === "1";
const noAddress = query.get("noaddress") === "1";

export type Harness = {
  /** Every request the form made, as "METHOD url". */
  calls: string[];
  hold(): void;
  release(): void;
};

let held: Promise<void> | null = null;
let releaseHeld = () => {};
const harness: Harness = {
  calls: [],
  hold() {
    held = new Promise((resolve) => {
      releaseHeld = resolve;
    });
  },
  release() {
    releaseHeld();
    held = null;
  },
};
(window as unknown as { __harness: Harness }).__harness = harness;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  harness.calls.push(`${init?.method ?? "GET"} ${url}`);
  if (held) await held;
  if (url.endsWith("/api/welcome/test")) {
    return json({ sent: true, to: "hello@opendoorbakery.co.uk" });
  }
  if (refuse) {
    // A refusal about no one field: those about a field never reach here.
    return json({ error: "Select a client workspace first." }, 400);
  }
  return json({ ok: true });
};

const props = {
  initial: {
    enabled: true,
    subject: "Thanks for subscribing to {company}",
    body: "Hi {first_name},\n\nThanks for signing up — you're on the list.\n\nThanks again,\n{company}",
    templateKey: DEFAULT_TEMPLATE_KEY,
    heroImageUrl: null,
    heroImageAlt: null,
    products: [],
  },
  hasPostalAddress: !noAddress,
  workspaceName: "Open Door Bakery",
  legalName: "Open Door Bakery Ltd",
  postalAddress: noAddress ? null : "12 Mill Lane\nStroud\nGL5 1AB",
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: null,
  viewerEmail: "hello@opendoorbakery.co.uk",
  fromAddress: "replies@postbox.help",
} satisfies ComponentProps<typeof WelcomeEmailForm>;

// React puts its event listeners on the element it renders into, so NVDA
// reads this harness's main area as "main landmark, clickable". The product
// hydrates on the document (next/dist/client/app-index.js), which no screen
// reader calls clickable. Measured with NVDA 2026.3 on 4 Dec 2026.
createRoot(document.getElementById("root")!).render(<WelcomeEmailForm {...props} />);
