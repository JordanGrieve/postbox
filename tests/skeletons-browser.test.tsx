/*
  ── EVERY SKELETON, MEASURED AGAINST THE PAGE IT STANDS FOR (10 Dec 2026) ──
  Jordan: "ensure all skeletons are in the right place: do a full scan of every
  skeleton page for both desktop and mobile."

  A skeleton that wears the right classes can still put a block 78px from where
  the page puts it, because a row is missing above it. Only layout can tell, so
  this lays both out in headless Chrome and compares where the blocks are.

  The pages are the render harnesses' own (tests/*-render.test.tsx): they are
  run once, into a throwaway folder, so no fixture is repeated here. A signed-in
  page is then put inside the real navigation column, and its skeleton in the
  same place, so both are as wide as they are in the product.

  To open the pairs by hand, or add a block to a list below:

    SKELETON_HARNESS_OUT=<folder> npx vitest run tests/skeletons-browser

  writes <name>.page.html and <name>.skeleton.html there. CI has other fonts
  than a laptop, so try a new block with a few: SKELETON_FONT=Verdana.
*/
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Browser } from "puppeteer-core";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/", search: "" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import AdminLoading from "../app/(admin)/loading";
import DashboardLoading from "../app/(dashboard)/loading";
import GettingStartedLoading from "../app/(dashboard)/getting-started/loading";
import SetupQuestionsLoading from "../app/(dashboard)/getting-started/business/loading";
import InboxLoading from "../app/(dashboard)/inbox/loading";
import NewslettersLoading from "../app/(dashboard)/newsletters/loading";
import ImportLoading from "../app/(dashboard)/newsletters/import/loading";
import IssuesLoading from "../app/(dashboard)/newsletters/import/issues/loading";
import WelcomeLoading from "../app/(dashboard)/newsletters/welcome/loading";
import WriteLoading from "../app/(dashboard)/newsletters/write/loading";
import SearchLoading from "../app/(dashboard)/search/loading";
import SettingsLoading from "../app/(dashboard)/settings/loading";
import AccessLogLoading from "../app/(dashboard)/settings/access-log/loading";
import AutoReplyLoading from "../app/(dashboard)/settings/auto-reply/loading";
import BillingLoading from "../app/(dashboard)/settings/billing/loading";
import FormsLoading from "../app/(dashboard)/settings/forms/loading";
import InstallLoading from "../app/(dashboard)/settings/install/loading";
import TeamLoading from "../app/(dashboard)/settings/team/loading";
import WebsiteLoading from "../app/(dashboard)/settings/website/loading";
import SubscribersLoading from "../app/(dashboard)/subscribers/loading";
import SubscriberLoading from "../app/(dashboard)/subscribers/[id]/loading";
import ThreadLoading from "../app/(dashboard)/tickets/[id]/@thread/loading";
import NoAccessLoading from "../app/no-access/loading";
import SubscribeFormLoading from "../app/s/[key]/loading";
import SubscribeCheckLoading from "../app/s/check/loading";
import SubscribeConfirmLoading from "../app/s/confirm/loading";
import SignInLoading from "../app/sign-in/[[...sign-in]]/loading";
import SignUpLoading from "../app/sign-up/[[...sign-up]]/loading";
import UnsubscribeConfirmLoading from "../app/u/[token]/confirm/loading";
import UnsubscribeDoneLoading from "../app/u/[token]/done/loading";
import SubscribeLayout from "../app/s/layout";
import UnsubscribeLayout from "../app/u/layout";
import SettingsLayout from "../app/(dashboard)/settings/layout";
import { launchChrome } from "./browser/harness";

const OUT = process.env.SKELETON_HARNESS_OUT;

const HARNESSES = {
  mail: ["tests/mail-views-render.test.tsx", "MAIL_HARNESS_OUT"],
  dash: ["tests/dashboard-views-render.test.tsx", "DASHBOARD_HARNESS_OUT"],
  settings: ["tests/settings-views-render.test.tsx", "SETTINGS_HARNESS_OUT"],
  write: ["tests/newsletter-views-render.test.tsx", "NEWSLETTER_HARNESS_OUT"],
  people: ["tests/subscribers-views-render.test.tsx", "SUBSCRIBERS_HARNESS_OUT"],
  public: ["tests/public-views-render.test.tsx", "PUBLIC_HARNESS_OUT"],
  admin: ["tests/admin-sections-render.test.tsx", "ADMIN_HARNESS_OUT"],
} as const;

/**
 * "<selector> <what>": the first match's x, y, w(idth) and h(eight), whichever
 * are named, must be the page's. Left out where the page's own data decides
 * it: the height of a list, the width of somebody's name. An "@wide" at the
 * end is not asked of a phone, where the fixtures' deliberately long names
 * take a line of their own that most people's do not.
 */
type Block = `${string} ${"x" | ""}${"y" | ""}${"w" | ""}${"h" | ""}${"@wide" | ""}`;

type Pair = {
  /** The loading.tsx being checked. */
  file: string;
  skeleton: React.ReactElement;
  /** The page it is checked against: a harness's file. */
  page: `${keyof typeof HARNESSES}/${string}`;
  /** What the route's layouts put round it. "slot" is the conversation, beside
   *  a list that is already there; "cold" is all three panes at once. */
  inside: "app" | "settings" | "admin" | "s" | "u" | "bare" | "slot" | "cold";
  /** Where the route is, for what reads the URL. */
  at?: string;
  /** Words it shows, being the same for everybody. Every other is painted over. */
  words?: string[];
  blocks: Block[];
};

const CONVERSATION: Block[] = [
  ".pbm-thread xywh",
  ".pbm-thread-head xywh@wide",
  ".pbm-thread-actions yh@wide",
  ".pbm-thread-actions .stg-button xywh@wide",
  ".pbm-transcript xyw@wide",
  ".pbm-reply-card xw",
  ".pbm-rail xywh@wide",
  ".pbm-rail-card xyw@wide",
  ".pbn-input xyw@wide",
];
const LIST: Block[] = [
  ".pbm-list xywh",
  ".pbm-list-title xyh",
  ".pbm-tabs xywh",
  ".pbm-tab-count xy",
  ".pbm-search xywh",
  ".pbm-card xywh",
];
const LIST_WORDS = ["Inbox", "To reply", "Done", "Search messages…"];
const SETTINGS: Block[] = [".stg-head xywh", ".stg-title xyh", ".stg-biz xyw", ".stg-biz-row xyw"];
const CARD = (p: "s" | "u"): Block[] => [`.${p}-card xywh`, `.${p}-fine xyh`];
const IMPORT: Block[] = [
  ".nw-head xywh",
  ".nw-sub xyh",
  ".psb-imp-step xyw",
  ".psb-imp-step .stg-input xywh",
  ".psb-imp-step .stg-button xywh",
];

const APP = "app";
const DASH = "app/(dashboard)";
const PAIRS: Pair[] = [
  { file: `${DASH}/inbox`, skeleton: <InboxLoading />, page: "mail/inbox", inside: "app", words: LIST_WORDS, blocks: LIST },
  {
    file: DASH,
    skeleton: <DashboardLoading />,
    page: "mail/thread",
    inside: "cold",
    words: LIST_WORDS,
    blocks: [...LIST.map((b): Block => `${b.replace("@wide", "")}@wide` as Block), ...CONVERSATION],
  },
  { file: `${DASH}/tickets/[id]/@thread`, skeleton: <ThreadLoading />, page: "mail/thread", inside: "slot", blocks: CONVERSATION },
  {
    file: `${DASH}/getting-started`,
    skeleton: <GettingStartedLoading />,
    page: "dash/getting-started",
    inside: "app",
    blocks: [".pbo-card xyw", ".pbo-title xyh", ".pbo-bar xywh", ".pbo-step xyw", ".pbo-do xwh"],
  },
  {
    file: `${DASH}/getting-started/business`,
    skeleton: <SetupQuestionsLoading />,
    page: "dash/setup-questions",
    inside: "app",
    blocks: [
      ".stg-head xywh",
      ".stg-title xyh",
      ".stg-sub xyh",
      ".stg-ask-form xyw",
      // One question after another: a block off in any of them moves the next.
      ...[1, 2, 3, 4].map((n): Block => `.stg-ask:nth-child(${n}) .stg-ask-title xyh`),
      ".stg-ask:nth-child(1) xywh",
      ".stg-ask:nth-child(2) xywh",
      ".stg-ask:nth-child(2) .stg-field-hint xyh",
      ".stg-biz-days xywh",
      ".stg-biz-day xywh",
      ".stg-biz-times xywh",
      ".stg-ask:nth-child(3) xywh",
      ".stg-biz-choices xywh",
      ".stg-biz-choice xywh",
      ".st-email xyw",
    ],
  },
  {
    file: `${DASH}/search`,
    skeleton: <SearchLoading />,
    page: "dash/search",
    inside: "app",
    blocks: [".pbm-results-head xywh", ".pbm-search xywh", ".pbm-search .stg-button xywh", ".pbm-group-head xywh", ".pbm-result xyw"],
  },
  {
    file: `${DASH}/newsletters`,
    skeleton: <NewslettersLoading />,
    page: "people/newsletters",
    inside: "app",
    blocks: [
      ".nl-ov-head xywh",
      ".nl-ov-head-acts xywh",
      ".nl-ov-tile xywh",
      ".nl-ov-tabs xywh",
      ".nl-ov-list xyw",
      ".nl-ov-row xywh",
      ".nl-ov-act xywh",
    ],
  },
  {
    file: `${DASH}/subscribers`,
    skeleton: <SubscribersLoading />,
    at: "/subscribers",
    page: "people/subscribers",
    inside: "app",
    blocks: [".nl-ov-tabs xywh", ".psb-tools xywh", ".psb-filters xyw", ".psb-filters xywh@wide", ".psb-list xyw@wide", ".psb-row xywh@wide"],
  },
  { file: `${DASH}/newsletters/import`, skeleton: <ImportLoading />, page: "people/import", inside: "app", blocks: IMPORT },
  { file: `${DASH}/newsletters/import/issues`, skeleton: <IssuesLoading />, page: "people/issues", inside: "app", blocks: [...IMPORT, ".psb-imp-step:last-child xyw"] },
  {
    file: `${DASH}/newsletters/welcome`,
    skeleton: <WelcomeLoading />,
    page: "settings/welcome-on",
    inside: "app",
    blocks: [
      ".nw-head xywh",
      ".nw-onoff xywh",
      ".nw-form xyw",
      ".nw-insert xywh",
      ".nw-looks xywh",
      ".nw-photo xywh",
      ".nw-products xywh",
      ".nw-preview xyw",
      ".nw-mail xyw",
      ".nw-bar xywh",
      ".nw-bar-actions yh",
    ],
  },
  {
    file: `${DASH}/newsletters/write`,
    skeleton: <WriteLoading />,
    page: "write/composer",
    inside: "app",
    blocks: [
      ".nl-head xywh",
      ".nl-head .stg-button xywh",
      ".nl-head-actions .stg-button xywh",
      ".nl-col > .nl-card:nth-child(1) xywh",
      ".nl-col > .nl-card:nth-child(2) xywh",
      ".nl-col > .nl-card:nth-child(3) xywh",
      ".nl-card--preview xywh",
    ],
  },
  {
    file: `${DASH}/subscribers/[id]`,
    skeleton: <SubscriberLoading />,
    page: "dash/subscriber",
    inside: "app",
    blocks: [".psb-to-people xywh", ".psb-identity xyw", ".psb-banner xw", ".psb-card xw"],
  },
  { file: `${DASH}/settings`, skeleton: <SettingsLoading />, at: "/settings", page: "dash/your-business", inside: "settings", blocks: [...SETTINGS, ".stg-biz xywh"] },
  {
    file: `${DASH}/settings/auto-reply`,
    skeleton: <AutoReplyLoading />,
    at: "/settings/auto-reply",
    page: "dash/auto-reply",
    inside: "settings",
    blocks: [...SETTINGS, ".stg-biz-status xywh", ".stg-biz-status .stg-button xywh", ".stg-biz-group:last-child xw"],
  },
  { file: `${DASH}/settings/website`, skeleton: <WebsiteLoading />, at: "/settings/website", page: "dash/website", inside: "settings", blocks: [...SETTINGS, ".stg-biz-group:last-child xw"] },
  { file: `${DASH}/settings/billing`, skeleton: <BillingLoading />, at: "/settings/billing", page: "dash/billing-beta", inside: "settings", blocks: [...SETTINGS, ".stg-plans xywh", ".stg-plan xywh", ".stg-biz-group:last-child xw"] },
  {
    file: `${DASH}/settings/team`,
    skeleton: <TeamLoading />,
    at: "/settings/team",
    page: "dash/team-invite",
    inside: "settings",
    blocks: [".stg-head xywh", ".stg-head .stg-button xywh", ".stg-section-title xyh", ".stc-row xyw", ".stc-row xywh@wide", ".stg-biz-group xwh", ".stg-biz-group xywh@wide"],
  },
  {
    file: `${DASH}/settings/forms`,
    skeleton: <FormsLoading />,
    at: "/settings/forms",
    page: "dash/forms",
    inside: "settings",
    blocks: [".stg-back-bar xywh", ".stg-head xywh", ".pbf-card xywh", ".pbf-newrow xywh", ".pbf-newrow .stg-button xywh", ".pbf-list xyw", ".pbf-list > .pbf-card xyw"],
  },
  {
    file: `${DASH}/settings/access-log`,
    skeleton: <AccessLogLoading />,
    at: "/settings/access-log",
    page: "dash/access-log",
    inside: "settings",
    blocks: [".stg-back-bar xywh", ".stg-head xywh", ".stg-head .stg-button xywh", ".stg-al-tiles xywh", ".stg-section-sub xyh", ".stg-al-list xyw"],
  },
  {
    file: `${DASH}/settings/install`,
    skeleton: <InstallLoading />,
    at: "/settings/install",
    page: "settings/install",
    inside: "settings",
    blocks: [".stg-back-bar xywh", ".sti-title xyh", ".sti-section xw", ".sti-field xwh", ".sti-modes xwh", ".sti-section:last-child xw", ".sti-section xywh@wide", ".sti-modes xywh@wide", ".sti-section:last-child xwh@wide"],
  },
  {
    file: "app/(admin)",
    skeleton: <AdminLoading />,
    at: "/admin",
    page: "admin/accounts",
    inside: "admin",
    blocks: [
      ".pba-side xyw",
      ".pba-nav xywh",
      ".pba-navrow:last-child xyh",
      ".pba-side-foot .stg-button xwh",
      ".pba-header xywh",
      ".pba-kpis xywh",
      ".pba-kpi xywh",
      ".pba-tabrow xywh",
      ".pba-tabsearch xywh",
      ".pba-table xyw",
      ".pba-thead xywh",
    ],
  },
  {
    file: `${APP}/no-access`,
    skeleton: <NoAccessLoading />,
    page: "public/no-access",
    inside: "bare",
    blocks: [".pbx-card xywh", ".pbx-title yh", ".pbx-form xywh", ".pbx-form .stg-button xywh", ".pbx-signout .stg-button xywh"],
  },
  // Clerk draws its own form, of a height only it knows.
  { file: `${APP}/sign-in/[[...sign-in]]`, skeleton: <SignInLoading />, page: "public/sign-in", inside: "bare", blocks: [".auth-page xywh"] },
  { file: `${APP}/sign-up/[[...sign-up]]`, skeleton: <SignUpLoading />, page: "public/sign-up", inside: "bare", blocks: [".auth-page xywh"] },
  { file: `${APP}/s/[key]`, skeleton: <SubscribeFormLoading />, page: "public/s-form", inside: "s", blocks: [".s-card xyw", ".s-input xw", ".s-go xwh"] },
  { file: `${APP}/s/check`, skeleton: <SubscribeCheckLoading />, page: "public/s-check", inside: "s", blocks: [".s-card xyw", ".s-fine xh", ".s-card xywh@wide", ".s-fine xyh@wide"] },
  { file: `${APP}/s/confirm`, skeleton: <SubscribeConfirmLoading />, page: "public/s-confirm", inside: "s", blocks: [...CARD("s"), ".s-go xywh"] },
  { file: `${APP}/u/[token]/confirm`, skeleton: <UnsubscribeConfirmLoading />, page: "public/u-confirm", inside: "u", blocks: [...CARD("u"), ".u-go xywh"] },
  { file: `${APP}/u/[token]/done`, skeleton: <UnsubscribeDoneLoading />, page: "public/u-done", inside: "u", blocks: CARD("u") },
];

/** The rows under /newsletters' tabs, while they stream (its own Suspense). */
const FALLBACKS = [
  {
    file: "app/(dashboard)/newsletters/page.tsx newsletters",
    skeleton: "people/newsletters-streaming",
    page: "people/newsletters",
    inside: "app",
    blocks: [".nl-ov-tabs xywh", ".nl-ov-list xyw", ".nl-ov-row xywh"],
  },
  {
    file: "app/(dashboard)/newsletters/page.tsx people",
    skeleton: "people/people-streaming",
    page: "people/subscribers",
    inside: "app",
    blocks: [".nl-ov-tabs xywh", ".psb-tools xywh", ".psb-filters xyw", ".psb-list xw"],
  },
] satisfies (Omit<Pair, "skeleton"> & { skeleton: Pair["page"] })[];

/** In the order the routes load them: the app's own, then each route's. */
const SHEETS = [
  "app/globals.css",
  "app/mail.css",
  "app/settings.css",
  "components/mail/onboarding.css",
  "components/newsletter/products-hero-editor.css",
  "components/draft-conflict.css",
  "app/newsletter.css",
  "app/subscribers.css",
  "app/(dashboard)/settings/forms/forms.css",
  "app/auth.css",
  "app/no-access/no-access.css",
  "app/s/subscribe.css",
  "app/u/unsubscribe.css",
  "app/admin.css",
  "app/(admin)/admin/console.css",
  "app/skeleton.css",
];

const WIDTHS = [
  { width: 375, height: 812 },
  { width: 1024, height: 768 },
  { width: 1280, height: 900 },
];

/** How far apart two blocks may be and still not be seen to jump. */
const SLACK = 3;

/** What laying one out needs of it. */
type Laid = Pick<Pair, "file" | "page" | "inside" | "blocks">;

const nameOf = (pair: Laid) => pair.file.replace(/[^a-z]+/gi, "-").replace(/^-|-$/g, "");

/**
 * The client's own words, the same in the page and the skeleton. A longer
 * name or address may take a line more than the example in the skeleton, and
 * whether it does depends on the machine's fonts: that is data, not a fault.
 */
function sameClient(html: string): string {
  return html
    .replace(/[\w.-]+@[\w.-]+\.[a-z]+/g, "hello@shop.example")
    .replace(/Open Door Bakery|Your business(?=[ <&])|Your local bakery/g, "Your shop");
}

/** A harness page's content, without the wrappers that harness put round it. */
function contentOf(dir: string, page: Pair["page"]): string {
  const html = readFileSync(join(dir, `${page}.html`), "utf8");
  const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script src="./audit.js">')).trim();
  const unwrap = (s: string, open: string, close: string) =>
    s.startsWith(open) && s.endsWith(close) ? s.slice(open.length, -close.length) : s;
  let inner = unwrap(body, '<div class="pb-shell pbm">', "</div>");
  inner = unwrap(inner, '<div class="pba-root" data-theme="dark">', "</div>");
  inner = unwrap(inner, '<main class="pb-main pbm-main">', "</main>");
  inner = unwrap(inner, '<div class="pbm-page pb-scroll"><div class="stg-wrap">', "</div></div>");
  expect(inner.length, `${page} has nothing in it`).toBeGreaterThan(200);
  return inner;
}

/** A page's content, or its skeleton's, inside the layouts around the route. */
function dressed(pair: Pair, content: string, isPage: boolean, column: string, list: string): string {
  const app = (inner: string) => `<div class="pb-shell pbm">${column}<main class="pb-main pbm-main" id="main">${inner}</main></div>`;
  const within = (layout: React.ReactElement) => renderToStaticMarkup(layout).replace("CONTENT", () => content);
  // The two views the settings harness draws bare: the pane is the route's own.
  const bare = isPage && pair.page.startsWith("settings/");
  switch (pair.inside) {
    case "app":
      return app(bare ? `<div class="pbm-page pb-scroll">${content}</div>` : content);
    case "settings":
      return app(bare ? `<div class="pbm-page pb-scroll">${content}</div>` : within(<SettingsLayout>CONTENT</SettingsLayout>));
    case "slot":
      return app(list + content);
    case "cold":
      return app(isPage ? list + content : content);
    case "admin":
      return `<div class="pba-root" data-theme="dark">${content}</div>`;
    case "s":
      return isPage ? content : within(<SubscribeLayout>CONTENT</SubscribeLayout>);
    case "u":
      return isPage ? content : within(<UnsubscribeLayout>CONTENT</UnsubscribeLayout>);
    case "bare":
      return content;
  }
}

function htmlPage(title: string, body: string): string {
  return `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script>
  var t = new URLSearchParams(location.search).get("theme");
  if (t) document.documentElement.setAttribute("data-theme", t);
</script>
${SHEETS.map((s) => `<link rel="stylesheet" href="./${basename(s)}">`).join("\n")}
<style>body { margin: 0; font-family: ${process.env.SKELETON_FONT ?? "ui-sans-serif, system-ui, sans-serif"}; } .pbm-rail { transition: none; }</style>
</head><body>${body}</body></html>`;
}

let out: string;
let browser: Browser | undefined;

beforeAll(async () => {
  out = OUT ?? mkdtempSync(join(tmpdir(), "postbox-skeletons-"));
  mkdirSync(out, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env };
  // A run of its own, not a worker of this one.
  for (const key of Object.keys(env)) if (key.startsWith("VITEST")) delete env[key];
  for (const [key, [, variable]] of Object.entries(HARNESSES)) env[variable] = join(out, key);
  await promisify(execFile)(
    process.execPath,
    [join(process.cwd(), "node_modules/vitest/vitest.mjs"), "run", ...Object.values(HARNESSES).map(([file]) => file)],
    { env, cwd: process.cwd(), maxBuffer: 32 * 1024 * 1024 },
  ).catch((e: Error & { stdout?: string; stderr?: string }) => {
    // Its own message is only "Command failed"; what failed is in its output.
    throw new Error(`The render harnesses failed.\n${e.message}\n${e.stdout ?? ""}\n${e.stderr ?? ""}`);
  });
  for (const src of SHEETS) copyFileSync(join(process.cwd(), src), join(out, basename(src)));

  const column = contentOf(out, "dash/nav");
  // The list beside an open conversation, which a phone hides.
  const open = '<section class="pbm-list ';
  const inbox = contentOf(out, "mail/inbox");
  expect(inbox).toContain(open);
  const list = inbox.replace(open, '<section data-hide-mobile="true" class="pbm-list ');
  const fallbacks: Pair[] = FALLBACKS.map((f) => ({
    ...f,
    skeleton: <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: contentOf(out, f.skeleton) }} />,
  }));
  for (const pair of [...PAIRS, ...fallbacks]) {
    nav.pathname = pair.at ?? "/";
    for (const [kind, content] of [
      ["page", contentOf(out, pair.page)],
      ["skeleton", renderToStaticMarkup(pair.skeleton)],
    ] as const) {
      writeFileSync(
        join(out, `${nameOf(pair)}.${kind}.html`),
        htmlPage(`${pair.file} ${kind}`, sameClient(dressed(pair, content, kind === "page", column, list))),
        "utf8",
      );
    }
  }
  browser = await launchChrome();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  if (!OUT && out) rmSync(out, { recursive: true, force: true, maxRetries: 5 });
}, 60_000);

/** Everything asked of one document, in one visit to it. */
async function visit(pair: Laid, kind: "page" | "skeleton", viewport: { width: number; height: number }, theme = "light", forced = false) {
  const page = await browser!.newPage();
  try {
    // Over CDP: emulateMediaFeatures has no forced-colors.
    const cdp = await page.createCDPSession();
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-reduced-motion", value: "reduce" },
        { name: "forced-colors", value: forced ? "active" : "none" },
      ],
    });
    await page.setViewport(viewport);
    await page.goto(`${pathToFileURL(join(out, `${nameOf(pair)}.${kind}.html`))}?theme=${theme}`, { waitUntil: "load" });
    return await page.evaluate(
      (selectors) => {
        const main = document.querySelector("#main, .pba-root") ?? document.body;
        const boxes: Record<string, { x: number; y: number; w: number; h: number } | null> = {};
        for (const selector of selectors) {
          const el = [main, ...main.querySelectorAll("*")].find((e) => e.matches(selector) && !e.closest("dialog"));
          const r = el?.getBoundingClientRect();
          boxes[selector] = r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
        }
        const roots = [...main.querySelectorAll<HTMLElement>(".pbk")];
        if (document.body.matches(".pbk")) roots.push(document.body);
        const showing: string[] = [];
        const still: string[] = [];
        const spoken: string[] = [];
        const hoverable: string[] = [];
        let bars = 0;
        for (const root of roots) {
          const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let t = texts.nextNode(); t; t = texts.nextNode()) {
            // A bar's no-break space counts: a screen reader stops on it.
            if (/[^ \n]/.test(t.textContent ?? "") && !t.parentElement!.closest('[aria-hidden="true"]')) {
              spoken.push(t.parentElement!.outerHTML.slice(0, 80));
            }
            const words = (t.textContent ?? "").trim();
            const cs = getComputedStyle(t.parentElement!);
            // The wordmark is the same before and after.
            if (!words || words === "Postbox" || cs.visibility === "hidden") continue;
            if (cs.color !== "rgba(0, 0, 0, 0)") showing.push(words);
          }
          for (const bar of root.querySelectorAll(".pbk-text, .pbk-fill")) {
            bars++;
            const cs = getComputedStyle(bar);
            if (cs.animationName !== "none") still.push(bar.className);
            if (bar.matches(".pbk-fill") && cs.pointerEvents !== "none") hoverable.push(bar.className);
          }
        }
        return {
          boxes,
          // The panes too: each scrolls on its own, so what spills out of one
          // never widens the document.
          sideways: [document.documentElement, main, ...main.querySelectorAll(".pb-scroll, .pba-main, .pba-content")]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => `${e.tagName} ${e.className}: ${e.scrollWidth} in ${e.clientWidth}`),
          // Signed in, the panes scroll and nothing round them ever does: text
          // hidden for a screen reader got out of its pane and stretched the
          // document, which then slid up behind the open menu (2 Jan 2027).
          spilled: document.querySelector(".pb-shell")
            ? [document.documentElement, ...document.querySelectorAll(".pb-shell, .pb-main")]
                .filter((e) => e.scrollHeight > e.clientHeight + 1)
                .map((e) => `${e.tagName} ${e.className}: ${e.scrollHeight} in ${e.clientHeight}`)
            : null,
          showing,
          still,
          bars,
          roots: roots.map((r) => `${r.getAttribute("aria-busy")}|${r.getAttribute("role") ?? r.tagName.toLowerCase()}|${r.getAttribute("aria-label") ?? ""}`),
          focusable: roots.flatMap((r) => [...r.querySelectorAll("a, button, input, select, textarea, [tabindex]")]).map((e) => e.outerHTML.slice(0, 80)),
          spoken,
          hoverable,
        };
      },
      pair.blocks.map((b) => b.slice(0, b.lastIndexOf(" "))),
    );
  } finally {
    await page.close();
  }
}

describe("the pairs", () => {
  it("cover every loading.tsx in the app", () => {
    const files = readdirSync(join(process.cwd(), "app"), { recursive: true, encoding: "utf8" })
      .map((f) => `app/${f.replaceAll("\\", "/")}`)
      .filter((f) => f.endsWith("/loading.tsx"))
      .map((f) => f.slice(0, -"/loading.tsx".length));
    expect(files.length).toBeGreaterThan(20);
    expect(files.sort()).toEqual(PAIRS.map((p) => p.file).sort());
  });

  it("each measures something", () => {
    for (const pair of PAIRS) expect(pair.blocks.length, pair.file).toBeGreaterThan(0);
  });

  it("each draws its own skeleton, not what stands in when that fails", () => {
    // The inbox's read the URL with a hook this file had not mocked. Suspense
    // caught it, and the wrong list was measured and passed (2 Jan 2027).
    for (const pair of PAIRS) {
      nav.pathname = pair.at ?? "/";
      expect(renderToString(pair.skeleton), pair.file).not.toContain("<!--$!-->");
    }
  });
});

for (const pair of [...PAIRS, ...FALLBACKS]) {
  describe(pair.file, () => {
    for (const viewport of WIDTHS) {
      it(`is where the page will be, at ${viewport.width}px`, async () => {
        const page = await visit(pair, "page", viewport);
        const skeleton = await visit(pair, "skeleton", viewport);
        const apart: string[] = [];
        for (const block of pair.blocks) {
          const at = block.lastIndexOf(" ");
          const selector = block.slice(0, at);
          const what = block.slice(at + 1);
          if (what.endsWith("@wide") && viewport.width < 1024) continue;
          const a = page.boxes[selector];
          const b = skeleton.boxes[selector];
          // A selector the page does not have is a list that has gone stale.
          expect(a, `the page has no ${selector}`).not.toBeNull();
          if (!b) apart.push(`${selector}: missing`);
          else
            for (const side of ["x", "y", "w", "h"] as const) {
              if (!what.replace("@wide", "").includes(side)) continue;
              if (Math.abs(a![side] - b[side]) > SLACK) apart.push(`${selector} ${side}: page ${a![side]}, skeleton ${b[side]}`);
            }
        }
        expect.soft(apart).toEqual([]);
        expect.soft(skeleton.sideways, "it scrolls sideways").toEqual([]);
        const signedIn = ["app", "settings", "slot", "cold"].includes(pair.inside);
        expect.soft(page.spilled, "the page spills out of its pane").toEqual(signedIn ? [] : null);
        expect.soft(skeleton.spilled, "the skeleton spills out of its pane").toEqual(signedIn ? [] : null);
      });
    }

    // A fallback sits in a page that is already there: OverviewTabs' live
    // region speaks for it, and the page has its own controls.
    if (!PAIRS.some((p) => p.file === pair.file)) return;

    const words = PAIRS.find((p) => p.file === pair.file)!.words ?? [];
    it("is announced once as busy, holds nothing to press, shows only words that never change, and keeps still", async () => {
      for (const theme of ["light", "dark"]) {
        const skeleton = await visit(pair, "skeleton", WIDTHS[2]!, theme);
        expect(skeleton.bars, "it drew no bars").toBeGreaterThan(0);
        expect(skeleton.roots.length).toBeGreaterThan(0);
        for (const root of skeleton.roots) expect.soft(root, "not announced").toMatch(/^true\|(status|aside)\|.+/);
        expect.soft(skeleton.focusable).toEqual([]);
        expect.soft(skeleton.spoken, "a screen reader hears its bars").toEqual([]);
        // Words painted over are there for their width: they may not be read.
        expect.soft(skeleton.showing, "its words can be read").toEqual(words);
        expect.soft(skeleton.still, "it moves under reduced motion").toEqual([]);
        expect.soft(skeleton.hoverable, "a bar takes the pointer").toEqual([]);
      }
      const forced = await visit(pair, "skeleton", WIDTHS[2]!, "light", true);
      expect.soft(forced.showing, "its words can be read in a contrast theme").toEqual(words);
    });
  });
}

// Jordan, 2 Jan 2027: "make the newsletter and people bar go full width".
describe("the Newsletters and People bar", () => {
  for (const viewport of WIDTHS) {
    it(`is as wide as the list under it, at ${viewport.width}px`, async () => {
      for (const [pair, list] of [
        [FALLBACKS[0]!, ".nl-ov-list"],
        [FALLBACKS[1]!, ".psb-list"],
      ] as const) {
        const { boxes } = await visit(pair, "page", viewport);
        const [bar, under] = [boxes[".nl-ov-tabs"]!, boxes[list]!];
        expect({ x: bar.x, w: bar.w }, pair.file).toEqual({ x: under.x, w: under.w });
      }
    });
  }
});
