import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Same stand-in as tests/mail-views-render.test.tsx — see the note there.
// SettingsBackLink reads the pathname and draws nothing on a section's own
// page. /settings/install is a second page of Website & email, so the
// "install" view shows it.
vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/install",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    prefetch: () => {},
  }),
  useParams: () => ({}),
}));

import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import ThemePicker from "../app/(dashboard)/settings/ThemePicker";
import SettingsBackLink from "../app/(dashboard)/settings/SettingsBackLink";
import BusinessDetails from "../app/(dashboard)/settings/BusinessDetails";
import WelcomeEmailForm from "../app/(dashboard)/newsletters/welcome/WelcomeEmailForm";
import { DEFAULT_WELCOME } from "../lib/welcome-store";
import AutoReplyDetails from "../app/(dashboard)/settings/auto-reply/AutoReplyDetails";
import InstallView from "../components/InstallView";
import InstallLoading from "../app/(dashboard)/settings/install/loading";
import { DEFAULT_CONFIG } from "../lib/auto-reply";
import { LOGO_PAPER } from "../lib/brand-logo";
import type { LogoGround } from "../db/schema";
import type { SendingDomainView } from "../lib/sending-domain";
import SendingDetails from "../app/(dashboard)/settings/website/SendingDetails";
import { SettingsHeader } from "../app/(dashboard)/settings/rows";
import { foundFirst, sendingDomain } from "./sending-domain-view";

/**
 * Every settings view renders.
 *
 * The third of these harnesses, after the admin console and the mail views,
 * and app/settings.css is the largest stylesheet in the product — 2,454 lines
 * behind a login, which is a lot of surface nothing was rendering.
 *
 * Set SETTINGS_HARNESS_OUT to write the browser harness:
 *
 *   SETTINGS_HARNESS_OUT=$PWD/public/_sh npx vitest run tests/settings-views-render
 *
 * then open /_sh/general.html?theme=dark and call __selftest(), __overflow(),
 * __contrast() and __targets(). The theme is set before the first paint rather
 * than switched afterwards — see the note in tests/mail-views-render.test.tsx
 * about why switching at runtime produced numbers that were not true.
 *
 * ── THE FIXTURES ARE THE UNCONFIGURED WORKSPACE ──
 * Nulls where a real workspace has nulls: no legal name, no postal address, no
 * brand accent. That is the state Open Door Bakery is actually in, it is the
 * state the empty-state and warning copy is written for, and it is the one a
 * fixture full of tidy values would never show.
 */

const OUT = process.env.SETTINGS_HARNESS_OUT;

/** Two bars on the background painted into a stored logo, at its full size. */
const logo = (ground: LogoGround, fill: string) => ({
  url:
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 216 66"><path fill="${LOGO_PAPER[ground]}" d="M0 0h216v66H0z"/><path fill="${fill}" d="M12 16h192v10H12zM12 32h120v18H12z"/></svg>`,
    ),
  width: 216,
  height: 66,
});

/** Website & email's Sending group, under the page's own header. */
const sending = (stored: SendingDomainView | null, { name = "Open Door Bakery", mayAdd = true } = {}) => (
  <>
    <SettingsHeader title="Website & email" sub="How messages get to you, and where your emails come from." />
    <SendingDetails name={name} postboxAddress="replies@postbox.help" mayAdd={mayAdd} stored={stored} />
  </>
);

const views: Record<string, React.ReactElement> = {
  "sending-none": sending(null),
  "sending-trial": sending(null, { mayAdd: false }),
  "sending-waiting": sending(sendingDomain({ records: foundFirst(1) })),
  "sending-waiting-connect": sending(sendingDomain({ dnsProvider: "godaddy" })),
  // Reloaded before the provider had answered with any.
  "sending-no-records": sending(sendingDomain({ records: [] })),
  "sending-working": sending(sendingDomain({ status: "verified", records: foundFirst(4), workedBefore: true })),
  "sending-stopped": sending(sendingDomain({ status: "failed", records: foundFirst(2), workedBefore: true })),
  "sending-never-found": sending(sendingDomain({ status: "failed" })),
  // The longest a name and an address are likely to be, at 320px too.
  "sending-long": sending(
    sendingDomain({
      address: "customer.service.and.orders@the-open-door-bakery-of-stroud.example.com",
      domain: "the-open-door-bakery-of-stroud.example.com",
    }),
    { name: "The Open Door Bakery, Coffee House and Garden Room of Stroud" },
  ),
  themes: <ThemePicker value="dark" />,
  // Your business, read mode. Nothing optional filled in — the state every new
  // workspace is in, and the one that shows the postal-address warning.
  "business-empty": (
    <BusinessDetails
      name="Open Door Bakery"
      legalName={null}
      postalAddress={null}
      brandAccentHex={null}
      brandSignOff={null}
      brandLogo={null}
      theme="light"
    />
  ),
  "business-filled": (
    <BusinessDetails
      name="Open Door Bakery"
      legalName="Open Door Bakery Ltd"
      postalAddress={"12 Mill Lane\nStroud\nGloucestershire\nGL5 1AB"}
      brandAccentHex="#1f5c3d"
      brandSignOff="— Emma, Open Door Bakery"
      brandLogo={{ light: logo("light", "#1f5c3d"), dark: logo("dark", "#ffffff") }}
      theme="dark"
    />
  ),
  // Both states. Without a postal address the toggle is disabled and the
  // screen says why — that is the state every new workspace is in, and the
  // one an accessibility sweep is most likely to find a disabled-control
  // contrast problem in.
  "welcome-blocked": (
    <WelcomeEmailForm
      initial={DEFAULT_WELCOME}
      hasPostalAddress={false}
      workspaceName="Open Door Bakery"
      legalName={null}
      postalAddress={null}
      brandAccentHex={null}
      brandSignOff={null}
      brandLogo={null}
      viewerEmail="hello@opendoorbakery.co.uk"
      fromAddress="replies@postbox.help"
    />
  ),
  "welcome-on": (
    <WelcomeEmailForm
      initial={{ ...DEFAULT_WELCOME, enabled: true }}
      hasPostalAddress
      workspaceName="Open Door Bakery"
      legalName="Open Door Bakery Ltd"
      postalAddress={"12 Mill Lane\nStroud\nGL5 1AB"}
      brandAccentHex={null}
      brandSignOff={null}
      brandLogo={null}
      viewerEmail="hello@opendoorbakery.co.uk"
      fromAddress="replies@postbox.help"
    />
  ),
  /*
    The welcome with everything in it — a photograph, three products, the
    client's own accent.

    This surface exists because the welcome is the ONE email in the product
    that sends with nobody watching: no draft, no send button, no preview
    anybody is obliged to look at. Every other email has a human between the
    template and the recipient. So the richest version of it needs to be
    renderable here, where the probes can measure it, rather than first
    appearing in a stranger's inbox.
  */
  "welcome-rich": (
    <WelcomeEmailForm
      initial={{
        ...DEFAULT_WELCOME,
        enabled: true,
        heroImageUrl: "https://opendoorbakery.co.uk/img/counter.jpg",
        heroImageAlt: "The counter on a Saturday morning, trays still steaming",
        products: [
          {
            name: "Sourdough loaf",
            price: "4.20",
            imageUrl: "https://opendoorbakery.co.uk/img/sourdough.jpg",
            url: "https://opendoorbakery.co.uk/shop/sourdough",
          },
          {
            name: "Cinnamon bun",
            price: "2 for 5",
            imageUrl: null,
            url: null,
          },
        ],
      }}
      hasPostalAddress
      workspaceName="Open Door Bakery"
      legalName="Open Door Bakery Ltd"
      postalAddress={"12 Mill Lane\nStroud\nGL5 1AB"}
      brandAccentHex="#7a4a2b"
      brandSignOff="See you Saturday,\nAda"
      brandLogo={null}
      viewerEmail="hello@opendoorbakery.co.uk"
      fromAddress="replies@postbox.help"
    />
  ),
  "auto-reply-off": (
    <AutoReplyDetails initialConfig={DEFAULT_CONFIG} workspaceName="Open Door Bakery" />
  ),
  // On, held until opening, with a closed-hours message written. The old
  // fixture had delay "5min", which the route refuses — an impossible state.
  "auto-reply-on": (
    <AutoReplyDetails
      initialConfig={{
        ...DEFAULT_CONFIG,
        enabled: true,
        scheduleMode: "business_hours",
        skipIfTeammateReplied: false,
      }}
      workspaceName="Open Door Bakery"
    />
  ),
  // With the back link above it, as settings/layout.tsx draws it.
  install: (
    <>
    <SettingsBackLink />
    <InstallView
      apiKey="cli_abc123def456"
      inboundEmail="bakery@inbound.postbox.help"
      replyFrom="Open Door Bakery <replies@postbox.help>"
      workspaceName="Open Door Bakery"
      appUrl="https://postbox.help"
      subscribeEndpoint="https://postbox.help/api/subscribe/cli_abc123def456"
      hostedSignupUrl="https://postbox.help/s/cli_abc123def456"
      honeypotFields={["company_website", "fax_number"]}
      requireSignupConfirmation={false}
      siteBuilder={null}
    />
    </>
  ),
  /*
    The skeleton, beside the thing it stands in for.

    A loading state is the one surface nobody can look at on the live site —
    it is gone before the eye lands on it, and a browser pane driven by tooling
    never commits the swap at all (AGENTS.md: "a skeleton will pass every check
    you have"). So it drifted: it drew a 760px centred column for months after
    Install went full width, and five sections after one was deleted.

    Rendering it here means the two can be opened side by side at the same
    width, which is the only way that difference is visible.
  */
  "install-loading": <InstallLoading />,
};

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script>
  var t = new URLSearchParams(location.search).get("theme");
  if (t) document.documentElement.setAttribute("data-theme", t);
</script>
<link rel="stylesheet" href="./globals.css">
<link rel="stylesheet" href="./mail.css">
<link rel="stylesheet" href="./products-hero-editor.css">
<link rel="stylesheet" href="./settings.css">
<link rel="stylesheet" href="./newsletter.css">
<link rel="stylesheet" href="./skeleton.css">
</head><body><div class="pb-shell pbm"><div class="pbm-page pb-scroll"><div class="stg-wrap">${body}</div></div></div>
<script src="./audit.js"></script></body></html>`;
}

describe("every settings view renders", () => {
  for (const [name, node] of Object.entries(views)) {
    it(name, () => {
      const html = renderToStaticMarkup(node);
      expect(html.length, `${name} rendered nothing`).toBeGreaterThan(200);
    });
  }

  it("Setup steps links back to Website & email", () => {
    const html = renderToStaticMarkup(<SettingsBackLink />);
    expect(html).toContain('href="/settings/website"');
    expect(html).toContain("Website &amp; email");
  });

  it("the unconfigured state actually reaches the markup", () => {
    // The canary: a form that dropped its warning would satisfy every length
    // assertion above, and the warning is the whole reason this fixture is
    // the empty one.
    const html = renderToStaticMarkup(views["business-empty"]!);
    expect(html).toContain("Open Door Bakery");
    expect(html).toContain("Not added yet");
    expect(html).toContain("You’ll need this before you send a newsletter.");
  });

  it("writes the browser harness when asked", () => {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    for (const src of [
      "app/globals.css",
      "app/mail.css",
      "app/settings.css",
      // The welcome form's route sheet; the product editor it shares with
      // the composer brings its own rows' sheet, next.
      "app/newsletter.css",
      "components/newsletter/products-hero-editor.css",
      // The install skeleton is a surface here too, and .pbk-* lives in this one.
      "app/skeleton.css",
    ]) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));
    for (const [name, node] of Object.entries(views)) {
      writeFileSync(join(OUT, `${name}.html`), page(name, renderToStaticMarkup(node)), "utf8");
    }
  });
});
