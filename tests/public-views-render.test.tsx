import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

/*
  ── WHY THIS FILE EXISTS WHEN a11y-public-pages.test.tsx ALREADY DOES ──

  That file asserts STRUCTURE from markup: an h1 exists, links have names,
  inputs have labels. It says so itself, and lists what it cannot reach --
  "anything needing layout: overlap, reflow at zoom, tap target sizes".

  Those are exactly the criteria that were failing. Structure is decided by the
  markup; reflow, contrast and target size are decided by the STYLESHEET at a
  given width, and neither can be read off the other.

  A browser could measure them, except that these are the routes where the
  skeleton trap bites hardest: /privacy is 80KB of markup that renders as one
  placeholder bar in a driven pane, because React will not commit a Suspense
  boundary while the document is hidden. Measured on 7 Sep 2026 it reported 28
  visible elements and 7 characters of text -- and came back clean, because a
  placeholder has no text to fail a contrast check.

  So the public pages get the same treatment as the five dashboard harnesses:
  rendered to static HTML, dressed in the real stylesheets, driven with the
  real probes. Static HTML has no Suspense boundary to commit, which is what
  makes it measurable at all.

    PUBLIC_HARNESS_OUT=$PWD/public/_ph npx vitest run tests/public-views-render
*/

// Hoisted: vi.mock's factory runs before every const in the file.
const { authMock } = vi.hoisted(() => ({ authMock: vi.fn() }));

/*
  The homepage was previously written off as unrenderable -- "app/page.tsx
  calls Clerk's auth(), which pulls `server-only` from inside node_modules
  where this project's vitest alias does not reach".

  The diagnosis was right and the conclusion did not follow. vi.mock replaces
  the WHOLE module, so the real @clerk/nextjs/server is never loaded and never
  gets the chance to import server-only. Nothing needs aliasing.

  That matters more than the other four put together: the homepage is the most
  visited page the product has, and it was the only one no automated check
  could see.
*/
vi.mock("@clerk/nextjs/server", () => ({
  auth: authMock,
  currentUser: async () => null,
}));

/*
  redirect() THROWS rather than returning, so a fixture that put a page into a
  state it redirects out of fails loudly instead of writing a blank harness
  page that a later sweep would report as clean.

  The router hooks are here because /no-access wraps itself in Clerk's
  provider, which calls useRouter during render.
*/
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`unexpected redirect to ${to}`);
  },
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  }),
  usePathname: () => "/no-access",
  useSearchParams: () => new URLSearchParams(),
}));

/*
  /no-access is reached by a SIGNED-IN visitor who has neither a workspace nor
  an invite, so the fixture has to be that exact shape: an authenticated viewer
  who is not an admin and owns nothing. Any other combination redirects, and
  the redirect stub above turns that into a loud failure rather than a blank
  page -- which is the point of stubbing it that way.
*/
vi.mock("@/lib/viewer", () => ({
  resolveViewer: async () => ({
    isAdmin: false,
    email: "owner@example.com",
    workspace: null,
  }),
}));

/*
  /no-access also shows the visitor's own request for access, if they sent
  one (21 Nov 2026). The constants are the real ones; only the read is
  stood in for, so each state can be rendered on purpose.
*/
const { latestRequestMock } = vi.hoisted(() => ({ latestRequestMock: vi.fn() }));
vi.mock("@/lib/access-requests", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/access-requests")>()),
  latestAccessRequestFor: latestRequestMock,
}));

/*
  …and, from 28 Nov 2026, whether an invite to their address has expired, or
  is waiting for its link to be opened on this device: the late invitee and
  the one who signed up on another device both land here. Only the read is
  stood in for.
*/
type InviteForAddress = Awaited<ReturnType<typeof import("../lib/workspace").findInviteFor>>;
const { inviteForMock } = vi.hoisted(() => ({
  inviteForMock: vi.fn(async (): Promise<InviteForAddress> => null),
}));
vi.mock("@/lib/workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/workspace")>()),
  findInviteFor: inviteForMock,
}));

/*
  ── SIGN-IN AND SIGN-UP (28 Nov 2026) ──
  Clerk's <SignIn>/<SignUp> load their card from Clerk's servers in the
  browser and render nothing useful as static markup, so they are stood in
  for by a card of the same shape — heading, Google button, email field,
  Continue — painted with the REAL appearance variables from
  lib/clerk-appearance.ts. That is the part this product controls, and it is
  where the dark-mode "Continue" button was white on #8fd4ac. The page
  around the card (its <main>, the lockup, the skip link's target) is real.
  ClerkProvider and everything else in the package stay the real ones.
*/
vi.mock("@clerk/nextjs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@clerk/nextjs")>();
  const React = await import("react");
  const h = React.createElement;
  function card(title: string) {
    return function ClerkCardStandIn({ appearance }: { appearance?: { variables?: Record<string, string>; elements?: { socialButtonsBlockButton?: { "&&&"?: Record<string, string> } } } }) {
      const v = appearance?.variables ?? {};
      const googleBorder = appearance?.elements?.socialButtonsBlockButton?.["&&&"]?.border;
      const button = { minHeight: "44px", width: "100%", borderRadius: v.borderRadius, font: "inherit", fontWeight: 600 };
      return h(
        "div",
        { className: "cl-card", style: { background: v.colorBackground, color: v.colorForeground, borderRadius: "16px", padding: "28px", textAlign: "left", width: "min(400px, 100%)", boxSizing: "border-box" } },
        h("h1", { style: { fontSize: "1.0625rem", margin: "0 0 18px" } }, title),
        h("button", { type: "button", style: { ...button, background: v.colorInput, color: v.colorInputForeground, border: googleBorder } }, "Continue with Google"),
        h(
          "label",
          { style: { display: "grid", gap: "6px", margin: "16px 0", fontSize: "0.8125rem" } },
          "Email address",
          h("input", { type: "email", name: "identifier", autoComplete: "email", style: { minHeight: "44px", background: v.colorInput, color: v.colorInputForeground, border: `1px solid ${v.colorBorder}`, borderRadius: v.borderRadius } }),
        ),
        h("button", { type: "submit", style: { ...button, background: v.colorPrimary, color: v.colorPrimaryForeground, border: "none" } }, "Continue"),
      );
    };
  }
  return { ...real, SignIn: card("Sign in to Postbox"), SignUp: card("Create your account") };
});

/*
  The hosted signup form reads one thing: the workspace behind the key in
  its URL. Only that read is stood in for.
*/
const { workspaceByKeyMock } = vi.hoisted(() => ({ workspaceByKeyMock: vi.fn() }));
vi.mock("@/lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/data")>()),
  getWorkspaceByApiKey: workspaceByKeyMock,
}));

import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import Home from "../app/page";
import Pricing from "../app/pricing/page";
import Contact from "../app/contact/page";
import Privacy from "../app/(legal)/privacy/page";
import Terms from "../app/(legal)/terms/page";
import LegalLayout from "../app/(legal)/layout";
import NoAccess from "../app/no-access/page";
import type { AccessRequest } from "../db/schema";
import { DECLINED_REQUEST_COOLDOWN_DAYS } from "../lib/access-requests";
import NotFound from "../app/not-found";
import GuidePage from "../components/marketing/GuidePage";
import { GUIDES } from "../lib/guides";
import SubscribeLayout from "../app/s/layout";
import CheckInbox from "../app/s/check/page";
import SubscribeDone from "../app/s/done/page";
import UnsubscribeLayout from "../app/u/layout";
import UnsubscribeDone from "../app/u/[token]/done/page";
import SignInPage from "../app/sign-in/[[...sign-in]]/page";
import SignUpPage from "../app/sign-up/[[...sign-up]]/page";
import HostedSignup from "../app/s/[key]/page";
import ConfirmSubscription from "../app/s/confirm/page";
import SubscribeNotFound from "../app/s/not-found";
import ConfirmUnsubscribe from "../app/u/[token]/confirm/page";
import ErrorPage from "../app/error";
import GlobalError from "../app/global-error";
import type { getWorkspaceByApiKey } from "../lib/data";

const OUT = process.env.PUBLIC_HARNESS_OUT;

/** Every stylesheet the public routes import, plus the probes. */
const SHEETS = [
  "app/globals.css",
  "app/home.css",
  "app/auth.css",
  "app/pricing/pricing.css",
  "app/contact/contact.css",
  "app/s/subscribe.css",
  "app/u/unsubscribe.css",
  "app/no-access/no-access.css",
  "components/marketing/feature-bento.css",
  "components/marketing/product-shot.css",
  "components/marketing/marketing-footer.css",
  "components/marketing/guide.css",
];

/*
  The <head> mirrors what the product does, and the reasons are not cosmetic.

  THEME BEFORE FIRST PAINT. Flipping data-theme on a live page produced
  impossible readings -- a card insisting on the dark surface while its own
  computed surface was #ffffff. ThemeApplier sets it in the document head in
  the real app, so the harness does too, from ?theme=.

  NO NEXT/FONT. next/font injects a class and a @font-face at build time,
  neither of which exists here, so the pages would fall back to Times and every
  measurement would be against the wrong metrics. The stack is restated
  literally to match what next/font resolves to.
*/
function page(title: string, body: string, sheets = SHEETS) {
  const links = sheets
    .map((s) => `<link rel="stylesheet" href="./${s.split("/").pop()}">`)
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script>
  var t = new URLSearchParams(location.search).get("theme");
  if (t) document.documentElement.setAttribute("data-theme", t);
</script>
${links}
<style>
  body { margin: 0; font-family: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif; }
</style>
</head><body>${body}
<script src="./audit.js"></script></body></html>`;
}

type Rendered = [name: string, html: string];

const rendered: Rendered[] = [];

/*
  Some of these pages are async server components and some are plain sync
  functions, which is a detail of each page rather than something this file
  gets to decide.

  The first draft papered over it with `as () => Promise<JSX.Element>` on the
  sync ones, and tsc rejected the cast outright — correctly, since Element and
  Promise<Element> do not overlap. Casting is what AGENTS.md warns about, and
  the compiler had the right answer: `await` accepts both, so nothing needs
  asserting. Widening the PARAMETER is honest where casting the value is not.
*/
async function render(
  node: React.JSX.Element | Promise<React.JSX.Element>,
): Promise<string> {
  return renderToStaticMarkup(await node);
}

function record(name: string, html: string) {
  rendered.push([name, html]);
  return html;
}

describe("the pages a stranger can reach render, and can be measured", () => {
  it("the homepage, with sign-up closed — the state that ships today", async () => {
    authMock.mockResolvedValue({ userId: null });
    const html = renderToStaticMarkup(await Home());
    record("home", html);
    // Canaries: a page that lost its hero would still be long enough.
    expect(html).toContain("Postbox");
    expect(html.length).toBeGreaterThan(4000);
    expect(html).toContain('id="newsletters"');
  });

  it("pricing", async () => {
    const html = record("pricing", await render(Pricing()));
    expect(html.length).toBeGreaterThan(2000);
  });

  it("contact", async () => {
    const html = record("contact", await render(Contact()));
    expect(html.length).toBeGreaterThan(1000);
  });

  it("every guide page (lib/guides.ts)", () => {
    for (const g of GUIDES) {
      const name = `guide${g.path.split("/").join("-")}`;
      const html = record(name, renderToStaticMarkup(<GuidePage guide={g} />));
      // React escapes an apostrophe in text.
      const escaped = (s: string) => s.split("'").join("&#x27;");
      expect(html).toContain(escaped(g.h1));
      // The answer is the first paragraph on the page: what gets quoted.
      const answerAt = html.indexOf(escaped(g.answer.slice(0, 40)));
      expect(answerAt).toBeGreaterThan(0);
      expect(answerAt).toBeLessThan(html.indexOf("<h2"));
      expect(html.length).toBeGreaterThan(3000);
    }
  });

  it("privacy and terms, inside the layout that gives them their <main>", async () => {
    for (const [name, Page] of [
      ["privacy", Privacy],
      ["terms", Terms],
    ] as const) {
      const html = record(
        name,
        renderToStaticMarkup(<LegalLayout>{await Page()}</LegalLayout>),
      );
      expect(html.length).toBeGreaterThan(3000);
    }
  });

  /*
    The pages a CLIENT'S CUSTOMER sees — not our user, and the only Postbox
    screens most of them will ever look at.

    They matter more than their size suggests. Somebody confirming a bakery
    newsletter has no account, no support channel and no reason to persevere:
    if the page is unreadable they simply leave, and the client loses the
    subscriber rather than us. They are also the only surfaces here reached
    from an email client, so they get opened on a phone far more than anything
    else in the product.
  */
  it("the subscribe and unsubscribe pages a client's customer lands on", async () => {
    record(
      "s-check",
      renderToStaticMarkup(
        <SubscribeLayout>
          {await CheckInbox({ searchParams: Promise.resolve({}) })}
        </SubscribeLayout>,
      ),
    );
    record(
      "s-done",
      renderToStaticMarkup(<SubscribeLayout>{await SubscribeDone()}</SubscribeLayout>),
    );
    record(
      "u-done",
      renderToStaticMarkup(<UnsubscribeLayout>{await UnsubscribeDone()}</UnsubscribeLayout>),
    );
    for (const name of ["s-check", "s-done", "u-done"]) {
      expect(rendered.find(([n]) => n === name)![1].length).toBeGreaterThan(300);
    }
  });

  it("the two dead ends a signed-in stranger can hit", async () => {
    authMock.mockResolvedValue({ userId: "user_stranger" });
    latestRequestMock.mockResolvedValue(null);
    const html = record(
      "no-access",
      await render(NoAccess({ searchParams: Promise.resolve({}) })),
    );
    // The way out of the dead end: the request form, labelled.
    expect(html).toContain("Send request");
    expect(html).toContain('name="businessName"');
    expect(html).toContain("Business name");
    record("not-found", await render(<NotFound />));
    expect(rendered.find(([n]) => n === "not-found")![1].length).toBeGreaterThan(300);
  });

  it("/no-access in each state of a request for access", async () => {
    authMock.mockResolvedValue({ userId: "user_stranger" });
    const request = {
      id: 7,
      clerkUserId: "user_stranger",
      email: "owner@example.com",
      businessName: "Open Door Bakery",
      message: "We get about ten emails a day.",
      status: "pending",
      createdAt: new Date("2026-11-21T10:00:00Z"),
      decidedAt: null,
      decidedByAdminId: null,
      workspaceId: null,
    } satisfies AccessRequest;

    latestRequestMock.mockResolvedValue(null);
    const withError = record(
      "no-access-error",
      await render(NoAccess({ searchParams: Promise.resolve({ error: "Add your business name." }) })),
    );
    expect(withError).toContain('role="alert"');
    expect(withError).toContain("Add your business name.");

    latestRequestMock.mockResolvedValue(request);
    const pending = record(
      "no-access-pending",
      await render(NoAccess({ searchParams: Promise.resolve({}) })),
    );
    expect(pending).toContain("Request sent");
    expect(pending).toContain("Open Door Bakery");
    // Asked already: no second form.
    expect(pending).not.toContain("Send request");

    // Decided now, so the decline is inside its cooldown whatever day this runs.
    latestRequestMock.mockResolvedValue({
      ...request,
      status: "declined",
      decidedAt: new Date(),
      decidedByAdminId: 1,
    } satisfies AccessRequest);
    const declined = record(
      "no-access-declined",
      await render(NoAccess({ searchParams: Promise.resolve({}) })),
    );
    expect(declined).toContain("Request not approved");
    expect(declined).not.toContain("Send request");

    // A decline older than the cooldown no longer stands: the form is back.
    latestRequestMock.mockResolvedValue({
      ...request,
      status: "declined",
      decidedAt: new Date(Date.now() - (DECLINED_REQUEST_COOLDOWN_DAYS + 1) * 86_400_000),
      decidedByAdminId: 1,
    } satisfies AccessRequest);
    const declinedLongAgo = await render(NoAccess({ searchParams: Promise.resolve({}) }));
    expect(declinedLongAgo).not.toContain("Request not approved");
    expect(declinedLongAgo).toContain("Send request");

    // The error is attached to the field it is about (3.3.1; 28 Nov 2026).
    const nameInput = withError.match(/<input[^>]*name="businessName"[^>]*>/)?.[0] ?? "";
    expect(nameInput, "no business name input").not.toBe("");
    expect(nameInput).toContain('aria-invalid="true"');
    expect(nameInput).toContain('aria-describedby="pbx-error"');
  });

  it("/no-access for somebody whose invite has expired", async () => {
    authMock.mockResolvedValue({ userId: "user_late" });
    latestRequestMock.mockResolvedValue(null);
    inviteForMock.mockResolvedValueOnce({
      workspaceName: "Open Door Bakery",
      state: "expired",
    } satisfies InviteForAddress);
    const html = record(
      "no-access-expired-invite",
      await render(NoAccess({ searchParams: Promise.resolve({}) })),
    );
    expect(inviteForMock).toHaveBeenCalledWith("owner@example.com");
    // Told what happened and what to do, before they ask for a business of
    // their own — and still able to ask.
    expect(html).toContain("Your invitation to <b>Open Door Bakery</b> has");
    expect(html).not.toContain("on this device");
    expect(html).toContain('role="status"');
    expect(html).toContain("Send request");
  });

  it("/no-access for somebody who signed up on a device that never opened the link", async () => {
    // Opened the invite on the phone, signed up on the laptop (28 Nov 2026):
    // the invite is in date, but the claim needs the link's secret, which
    // only the phone holds. They are told to open the newest email here.
    authMock.mockResolvedValue({ userId: "user_laptop" });
    latestRequestMock.mockResolvedValue(null);
    inviteForMock.mockResolvedValueOnce({
      workspaceName: "Open Door Bakery",
      state: "open_link",
    } satisfies InviteForAddress);
    const html = record(
      "no-access-open-invite-link",
      await render(NoAccess({ searchParams: Promise.resolve({}) })),
    );
    expect(html).toContain("You have an invitation to <b>Open Door Bakery</b>");
    expect(html).toContain("open the link in your newest invitation email on this device");
    expect(html).not.toContain("has expired");
    expect(html).toContain('role="status"');
  });

  /*
    ── 28 NOV 2026: THE ROUTES NO HARNESS HAD REACHED ──
    Listed beside `find app -name page.tsx` (AGENTS.md: check the harnesses
    against the route tree, not against themselves): sign-in, sign-up, the
    hosted subscribe form, both confirm pages, the error pages and the
    signup 404 had never been rendered by anything.
  */
  it("sign-in and sign-up, each with its <main>", async () => {
    for (const [name, Page] of [
      ["sign-in", SignInPage],
      ["sign-up", SignUpPage],
    ] as const) {
      const html = record(name, await render(<Page />));
      expect(html, name).toMatch(/<main id="main"/);
      // The real appearance reached the card: the primary button's ink is the
      // token, not white.
      expect(html, name).toContain("color:var(--auth-on-accent)");
    }
  });

  it("the hosted signup form, a client's customer's first sight of them", async () => {
    workspaceByKeyMock.mockResolvedValue({
      name: "Open Door Bakery",
      requireSignupConfirmation: true,
    } satisfies Partial<NonNullable<Awaited<ReturnType<typeof getWorkspaceByApiKey>>>> as NonNullable<
      Awaited<ReturnType<typeof getWorkspaceByApiKey>>
    >);
    const html = record(
      "s-form",
      renderToStaticMarkup(
        <SubscribeLayout>{await HostedSignup({ params: Promise.resolve({ key: "pbk_live_abc" }) })}</SubscribeLayout>,
      ),
    );
    expect(html).toContain("Subscribe to Open Door Bakery");
    // React's static markup keeps the camelCase spelling; HTML ignores case.
    expect(html).toContain('autoComplete="email"');
  });

  it("the two confirm pages: subscribing, and unsubscribing", async () => {
    const confirm = record(
      "s-confirm",
      renderToStaticMarkup(
        <SubscribeLayout>{await ConfirmSubscription({ searchParams: Promise.resolve({ t: "tok" }) })}</SubscribeLayout>,
      ),
    );
    expect(confirm).toContain("Yes, subscribe me");
    const expired = record(
      "s-confirm-expired",
      renderToStaticMarkup(
        <SubscribeLayout>{await ConfirmSubscription({ searchParams: Promise.resolve({ e: "1" }) })}</SubscribeLayout>,
      ),
    );
    expect(expired).toContain("didn&#x27;t work".replace("&#x27;", "’"));
    const unsub = record(
      "u-confirm",
      renderToStaticMarkup(
        <UnsubscribeLayout>{await ConfirmUnsubscribe({ params: Promise.resolve({ token: "tok" }) })}</UnsubscribeLayout>,
      ),
    );
    expect(unsub).toContain("Unsubscribe me");
    record("s-not-found", renderToStaticMarkup(<SubscribeLayout><SubscribeNotFound /></SubscribeLayout>));
  });

  it("the error boundary and the global one", () => {
    const err = Object.assign(new Error("harness"), { digest: "abc" });
    const boundary = record("error", renderToStaticMarkup(<ErrorPage error={err} reset={() => {}} />));
    expect(boundary).toContain("Something went wrong");
    expect(boundary).toMatch(/<main id="main"/);
    // global-error is a whole document; the harness page wraps its body.
    const doc = renderToStaticMarkup(<GlobalError error={err} reset={() => {}} />);
    expect(doc).toMatch(/<html lang="en-GB"/);
    expect(doc).toContain("<title>");
    const body = doc.slice(doc.indexOf(">", doc.indexOf("<body")) + 1, doc.lastIndexOf("</body>"));
    record("global-error", body);
    expect(body).toMatch(/<main id="main"/);
  });

  it("writes the browser harness when asked", () => {
    if (!OUT) {
      // Not a skip: the renders above are the CI assertion, and they ran.
      expect(rendered.length).toBeGreaterThanOrEqual(10);
      return;
    }
    mkdirSync(OUT, { recursive: true });
    for (const src of SHEETS) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));
    for (const [name, html] of rendered) {
      writeFileSync(join(OUT, `${name}.html`), page(name, html), "utf8");
    }
    expect(rendered.length).toBeGreaterThanOrEqual(10);
  });
});
