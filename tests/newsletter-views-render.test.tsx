import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// See tests/mail-views-render.test.tsx for why this stand-in exists.
vi.mock("next/navigation", () => ({
  usePathname: () => "/newsletters/write",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    prefetch: () => {},
  }),
  useParams: () => ({}),
  // Throws rather than returning: a fixture that lands the page in a state it
  // redirects out of must fail loudly, not write an empty harness page.
  redirect: (to: string) => {
    throw new Error(`unexpected redirect to ${to}`);
  },
}));

/*
  ── THE ROUTE, NOT THE COMPONENT ON ITS OWN ──
  Until 2 Dec 2026 this rendered <Composer> directly and left showRail at its
  default, true. The only route that mounts it, /newsletters/write, passes
  showRail={false}: the list moved to the /newsletters overview on 19 Nov.
  So every sweep of this harness measured a campaign rail production never
  draws, reported its second h1 as a defect production does not have, and
  never saw the "← Newsletters" link production does have.

  The page is a server component that reads its own data, so it is awaited
  here with the data layer stood in for (AGENTS.md: "A prop-driven component
  is not required"). Whatever it hands the composer is then what the route
  hands it, and the two cannot drift apart again.
*/
const h = vi.hoisted(() => ({
  resolveViewer: vi.fn(),
  listCampaigns: vi.fn(),
  getWelcomeEmail: vi.fn(),
}));

vi.mock("@/lib/viewer", () => ({
  resolveViewer: h.resolveViewer,
}));
// The page reads the Clerk user to key the composer's kept drafts
// (lib/use-local-draft.ts). Mocked whole, so the real module — and the
// server-only guard it pulls in — never loads (AGENTS.md, the homepage note).
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "user_harness" }),
}));
vi.mock("@/lib/campaign-send", async () => ({
  ...(await vi.importActual<typeof import("@/lib/campaign-send")>("@/lib/campaign-send")),
  listCampaigns: h.listCampaigns,
}));
vi.mock("@/lib/welcome-store", async () => ({
  ...(await vi.importActual<typeof import("@/lib/welcome-store")>("@/lib/welcome-store")),
  getWelcomeEmail: h.getWelcomeEmail,
}));

import { writeFileSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import WriteNewsletterPage from "../app/(dashboard)/newsletters/write/page";
import type { CampaignSummary } from "../lib/campaign-send";
import type { getWelcomeEmail } from "../lib/welcome-store";
import type { Viewer } from "../lib/viewer";
import type { Workspace } from "../db/schema";

/**
 * The newsletter composer renders.
 *
 * The board goal is "Open Door Bakery sends one real newsletter", and this is
 * the screen that has to happen on. It is also the most stateful thing in the
 * product, and it had never been rendered outside a browser session with a
 * login and a workspace.
 *
 *   NEWSLETTER_HARNESS_OUT=$PWD/public/_nh npx vitest run tests/newsletter-views-render
 *
 * ── THE FIXTURE IS THE BLOCKED WORKSPACE ──
 * postalAddress is null, which is the state that REFUSES a send: CAN-SPAM
 * requires a physical postal address in every commercial message, and
 * lib/newsletter.ts treats null-or-blank as a hard stop rather than rendering
 * an empty line. So the interesting fixture is not a campaign ready to go out,
 * it is the one that cannot, with the warning that explains why — which is
 * exactly the state Open Door Bakery is in.
 */

const OUT = process.env.NEWSLETTER_HARNESS_OUT;

const at = (h: number) => new Date(Date.UTC(2026, 8, 6, 11, 20) - h * 3600_000);

/*
 * What listCampaigns hands the page. The page maps each row to the
 * composer's DTO (dates to ISO strings), and that mapping runs here; the
 * composer keeps them in state but draws none of them on this route, since
 * the list that showed them is the rail, and the rail is off.
 *
 * Every one has `listId: null`, because lists were retired on 11 Sep 2026
 * and no row can have one any more. Two fixtures carried
 * `listId: 1, listName: "Everyone"` until then, and the audience panel bug
 * that keyed off `listId === null` hid behind them (AGENTS.md: "Fixtures
 * invent impossible states as readily as wrong ones").
 */
const campaigns = [
  {
    id: 1,
    name: "Christmas orders are open",
    subject: "Christmas orders are open — order by the 12th",
    status: "draft",
    listId: null,
    listName: null,
    recipientCount: 118,
    scheduledAt: null,
    sentAt: null,
    createdAt: at(30),
    updatedAt: at(4),
  },
  {
    // A long name and nothing queued to send to.
    id: 2,
    name: "A newsletter with a considerably longer name than the column expects",
    subject: "",
    status: "draft",
    listId: null,
    listName: null,
    recipientCount: 0,
    scheduledAt: null,
    sentAt: null,
    createdAt: at(320),
    updatedAt: at(300),
  },
  {
    id: 3,
    name: "September specials",
    subject: "This month at the bakery",
    status: "sent",
    listId: null,
    listName: null,
    recipientCount: 104,
    scheduledAt: null,
    sentAt: at(700),
    createdAt: at(720),
    updatedAt: at(700),
  },
] satisfies CampaignSummary[];

/** A new workspace: none of the optional business details filled in. */
const WORKSPACE = {
  id: 3,
  name: "Open Door Bakery",
  apiKey: "cli_abc123",
  inboundEmail: "open-door-bakery-k3f9@inbound.postbox.help",
  sendingEmail: "hello@opendoorbakery.co.uk",
  senderEmail: null,
  accent: "light",
  legalName: null,
  postalAddress: null,
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: null,
  plan: "trial",
  trialStartedAt: at(100),
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  subscriptionStatus: null,
  currentPeriodEnd: null,
  requireSignupConfirmation: false,
  sendingPausedAt: null,
  sendingPausedReason: null,
  setupAskedAt: null,
  siteBuilder: null,
  createdAt: at(2000),
} satisfies Workspace;

/*
  Two views, not three. "composer-empty" (no campaigns at all) went on
  2 Dec 2026: with the rail off, the route never shows the campaign list, so
  it rendered byte for byte what "composer" does and every sweep of it
  measured the same page twice.
*/
const views: Record<string, Workspace> = {
  // The blocked state: no postal address, so a send is refused.
  composer: WORKSPACE,
  // Everything supplied, so the refusal copy is out of the way.
  "composer-ready": {
    ...WORKSPACE,
    legalName: "Open Door Bakery Ltd",
    postalAddress: "12 Mill Lane\nStroud\nGL5 1AB",
    brandAccentHex: "#b5651d",
    brandSignOff: "Thanks, Emma",
    brandLogo: null,
  },
};

/** /newsletters/write for one workspace, as the route renders it. */
async function writePage(workspace: Workspace) {
  h.resolveViewer.mockResolvedValue({
    isAdmin: false,
    email: "hello@opendoorbakery.co.uk",
    workspace,
    agentEmail: "hello@opendoorbakery.co.uk",
    agentRole: "owner",
  } satisfies Viewer);
  h.listCampaigns.mockResolvedValue(campaigns satisfies CampaignSummary[]);
  // Never saved a welcome email, so the page falls back to DEFAULT_WELCOME.
  h.getWelcomeEmail.mockResolvedValue(null satisfies Awaited<ReturnType<typeof getWelcomeEmail>>);
  return renderToStaticMarkup(await WriteNewsletterPage({ searchParams: Promise.resolve({}) }));
}

/*
  The route returns its own `.pbm-page pb-scroll` wrapper, so this adds only
  the dashboard layout's `.pb-shell.pbm`. Not the layout's MailNav column or
  its <main id="main">, which no harness draws: at 1280 the composer here is
  262px wider than in the product, so a line-length reading at that width
  overstates it.
*/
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
<link rel="stylesheet" href="./draft-conflict.css">
<link rel="stylesheet" href="./newsletter.css">
</head><body><div class="pb-shell pbm">${body}</div>
<script src="./audit.js"></script></body></html>`;
}

describe("the newsletter composer renders", () => {
  for (const [name, workspace] of Object.entries(views)) {
    it(name, async () => {
      const html = await writePage(workspace);
      expect(html.length, `${name} rendered nothing`).toBeGreaterThan(400);
    });
  }

  it("is the route's composer: no rail, a way back, one h1", async () => {
    const html = await writePage(views.composer!);
    expect(html).toContain('data-rail="off"');
    expect(html).toMatch(/<a class="stg-button stg-button--secondary" href="\/newsletters">← Newsletters<\/a>/);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain('<div class="pbm-page pb-scroll">');
    // It read its own data, for this workspace, rather than being handed it.
    expect(h.listCampaigns).toHaveBeenLastCalledWith(WORKSPACE.id);
    expect(h.getWelcomeEmail).toHaveBeenLastCalledWith(WORKSPACE.id);
  });

  it("the not-editable note puts the status mid-sentence in lower case", () => {
    // 22 Nov 2026 mobile journey test: "This campaign is Sent and can no
    // longer be edited" — the status label dropped in as-is. The composer only
    // reaches this state after loading a sent campaign in the browser, so the
    // sentence is read from source; SchedulePanel already lowercases its own.
    const src = readFileSync(
      join(process.cwd(), "app/(dashboard)/newsletters/Composer.tsx"),
      "utf8",
    );
    const at = src.indexOf("and can no");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at - 120, at)).toContain("STATUS_LABELS[draft.status].toLowerCase()");
  });

  it("headings step down one level at a time from the h1", async () => {
    // 22 Nov 2026 desktop journey test: the card titles were h3 directly
    // under the page's h1 — "Start from", "The email" — skipping h2.
    const levels = [...(await writePage(views.composer!)).matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i++) {
      expect(levels[i], `heading ${i} after h${levels[i - 1]}`).toBeLessThanOrEqual(levels[i - 1] + 1);
    }
  });

  it("the Preheader label reads as two words to a screen reader", async () => {
    // 22 Nov 2026: JSX dropped the line break between "Preheader" and its
    // optional tag, so the field's accessible name was "Preheaderoptional".
    expect(await writePage(views.composer!)).toMatch(/Preheader <span class="nl-optional"/);
  });

  it("the composer has an h1 (it had none until 22 Nov 2026)", async () => {
    expect(await writePage(views.composer!)).toMatch(/<h1 class="nl-title"/);
  });

  it("the blocked workspace reaches the markup", async () => {
    // The canary: a composer that lost the workspace it was handed would pass
    // every length assertion above. The rail that used to carry this canary
    // (a campaign's name) is not on the route.
    const blocked = await writePage(views.composer!);
    const ready = await writePage(views["composer-ready"]!);
    expect(blocked).toContain("Open Door Bakery");
    expect(ready).toContain("Thanks, Emma");
    expect(ready).not.toBe(blocked);
  });

  it("writes the browser harness when asked", async () => {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    for (const src of [
      "app/globals.css",
      "app/mail.css",
      "app/newsletter.css",
      // The composer's kept-draft question (components/DraftConflict.tsx).
      "components/draft-conflict.css",
      // The product rows (components/newsletter/ProductsHeroEditor.tsx). The
      // links put it and draft-conflict.css before newsletter.css, the
      // order the route loads them in: the composer brings both, then
      // write/page.tsx imports newsletter.css.
      "components/newsletter/products-hero-editor.css",
    ]) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));
    for (const [name, workspace] of Object.entries(views)) {
      writeFileSync(join(OUT, `${name}.html`), page(name, await writePage(workspace)), "utf8");
    }
  });
});
