import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/*
  ── AN ASYNC SERVER COMPONENT IS STILL JUST AN ASYNC FUNCTION ──
  The other harnesses render client components, which take props. This page
  does its own fetching: resolveViewer() for the tenancy filter, then two
  queries. There is no presentational component to hand fixtures to.

  It does not need one. `await SubscribersPage({ searchParams })` returns the
  element tree, and only the DATA LAYER has to be stood in for — the page's own
  logic (status parsing, page clamping, empty states, the tenancy filter it
  passes down) all runs for real. Refactoring working code to make it testable
  would have been the wrong trade when awaiting it does the job.

  The mocks are the module boundary the page already draws: ./queries owns
  every SQL statement on this route, and lib/viewer owns who is asking.
*/

// vi.mock is hoisted above every const in the file, so the stand-ins have to
// be created inside vi.hoisted() or the factory below closes over a binding
// that does not exist yet.
const {
  listSubscriberPage,
  statusCounts,
  listCampaignRows,
  lastCampaignSentAt,
  welcomeEmailEnabled,
  outboundStatus,
} = vi.hoisted(() => ({
  listSubscriberPage: vi.fn(),
  statusCounts: vi.fn(),
  listCampaignRows: vi.fn(async () => [] as CampaignRow[]),
  lastCampaignSentAt: vi.fn(async () => null as Date | null),
  welcomeEmailEnabled: vi.fn(async () => true),
  outboundStatus: vi.fn(),
}));

// Whether a welcome would go out right now (lib/outbound-gate-store.ts). Its
// rules are tested in tests/outbound-gate.test.ts; here only what the page
// shows for each answer.
vi.mock("@/lib/outbound-gate-store", () => ({ outboundStatus }));

vi.mock("@/lib/viewer", () => ({
  resolveViewer: async () => ({
    isAdmin: false,
    workspace: { id: 3, name: "Open Door Bakery", accent: "terracotta" },
  }),
}));

vi.mock("next/navigation", () => ({
  // OverviewTabs pushes from a tap; nothing is tapped here.
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    // A redirect here would mean the fixture said "no workspace", which is not
    // the state under test. Throwing beats silently rendering nothing.
    throw new Error(`unexpected redirect to ${to}`);
  },
}));

vi.mock("../app/(dashboard)/subscribers/queries", async () => {
  const real = await vi.importActual<typeof import("../app/(dashboard)/subscribers/queries")>(
    "../app/(dashboard)/subscribers/queries",
  );
  return {
    // parseStatus, SUBSCRIBERS_PAGE_SIZE and the status union stay REAL — they
    // are logic, not IO, and standing them in would test the stand-in.
    ...real,
    listSubscriberPage,
    statusCounts,
  };
});

// The list is the People tab on /newsletters since 19 Nov 2026, so the page
// under test is the Newsletter overview, which also reads the campaigns and
// the welcome email. Both are stood in; the Newsletters tab gets fixtures
// below so its rows can be swept too.
vi.mock("@/lib/campaign-send", () => ({ listCampaignRows, lastCampaignSentAt }));
vi.mock("@/lib/welcome-store", () => ({ welcomeEmailEnabled }));

import { prerenderToNodeStream } from "react-dom/static";
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import NewslettersPage from "../app/(dashboard)/newsletters/page";
import NewslettersLoading from "../app/(dashboard)/newsletters/loading";
import SubscribersRedirect from "../app/(dashboard)/subscribers/page";
import ImportSubscribersPage from "../app/(dashboard)/newsletters/import/page";
import ImportFlow from "../app/(dashboard)/newsletters/import/ImportFlow";
import ImportSubscribersLoading from "../app/(dashboard)/newsletters/import/loading";
import ImportIssuesPage from "../app/(dashboard)/newsletters/import/issues/page";
import IssuesImportFlow from "../app/(dashboard)/newsletters/import/issues/IssuesImportFlow";
import ImportIssuesLoading from "../app/(dashboard)/newsletters/import/issues/loading";
import type { SubscriberRow, StatusCounts } from "../app/(dashboard)/subscribers/queries";
import type { CampaignRow } from "@/lib/campaign-send";
import type { ImportPreview, ImportResult } from "@/lib/subscriber-import";

const campaign = (
  id: number,
  name: string,
  status: CampaignRow["status"],
  sentAt: Date | null,
  recipientCount = 0,
) => ({ id, name, status, recipientCount, sentAt }) satisfies CampaignRow;

const campaigns = [
  campaign(4, "Christmas opening hours and a very long name that has to wrap somewhere", "draft", null),
  campaign(3, "November offers", "sent", new Date(Date.UTC(2026, 10, 3)), 7),
  campaign(2, "", "draft", null),
  campaign(1, "Autumn menu", "sent", new Date(Date.UTC(2025, 9, 12)), 1),
];

const at = (h: number) => new Date(Date.UTC(2026, 8, 6, 11, 20) - h * 3600_000);

/**
 * The subscribers screen — the last tenant surface with no coverage.
 *
 *   SUBSCRIBERS_HARNESS_OUT=$PWD/public/_bh npx vitest run tests/subscribers-views-render
 *
 * ── THE ROWS ARE THE AWKWARD ONES ──
 * A very long address, a subscriber with no name, one with no consent record
 * at all (the state the audience selector refuses to mail), and an
 * unsubscribed row. Consent is the column this screen exists to answer
 * questions about, so a fixture where every row has tidy consent would miss
 * the only rows anybody opens this page to find.
 */

const rows = [
  {
    id: 1,
    email: "margarethe.vandenberg-whitmore@averylongdomainname.example.co.uk",
    name: "Margarethe Van Der Berg-Whitmore",
    status: "subscribed",
    source: "website form",
    subscribedAt: at(400),
    consentMethod: "signup_form",
    consentAt: at(400),
  },
  {
    id: 2,
    email: "hello@example.com",
    name: null,
    status: "subscribed",
    source: null,
    subscribedAt: at(90),
    // No consent recorded — selectAudience will not mail this one.
    consentMethod: null,
    consentAt: null,
  },
  {
    id: 3,
    email: "someone.else@example.org",
    name: "Someone Else",
    status: "unsubscribed",
    source: "import",
    subscribedAt: at(2000),
    consentMethod: "import",
    consentAt: at(2000),
  },
] satisfies SubscriberRow[];

const counts = { all: 118, subscribed: 104, unsubscribed: 12, bounced: 2, complained: 0 } satisfies StatusCounts;

type WelcomeVerdict = Awaited<
  ReturnType<typeof import("@/lib/outbound-gate-store").outboundStatus>
>;
const welcomeSends = { ok: true, monthlyRemaining: 480 } satisfies WelcomeVerdict;

/*
  ── THE CLOCK IS HELD ──
  The page leaves the year off a date in the current year (formatDay), so on
  the real clock these views changed at New Year: "Sent 3 Nov" gained its year
  on 1 Jan 2027, and this file and the loading-screen comparison that measures
  its pages both failed on code nobody had touched. Date only, so the waits
  inside React still run.

  What that leaves unmeasured: at 375px a date WITH its year wraps the "Last
  newsletter" tile to two lines, 36px taller than its loading screen.
*/
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.UTC(2026, 10, 10)) });
  outboundStatus.mockResolvedValue(welcomeSends);
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * The finished page. renderToStaticMarkup stops at a Suspense boundary and
 * draws its skeleton; this waits for the rows. The comments React marks
 * boundaries with are dropped, so an assertion reads what a person sees.
 */
async function settled(el: React.ReactElement): Promise<string> {
  const { prelude } = await prerenderToNodeStream(el, { progressiveChunkSize: 1e9 });
  let html = "";
  for await (const chunk of prelude) html += chunk;
  return html.replace(/<!--.*?-->/g, "");
}

async function overview(params: { tab?: string; status?: string; page?: string }) {
  return settled(await NewslettersPage({ searchParams: Promise.resolve(params) }));
}

async function render(
  params: { status?: string; page?: string },
  data: { rows: SubscriberRow[]; hasMore: boolean },
) {
  listSubscriberPage.mockResolvedValue(data);
  statusCounts.mockResolvedValue(counts);
  return overview({ tab: "people", ...params });
}

async function renderNewsletters() {
  statusCounts.mockResolvedValue(counts);
  listCampaignRows.mockResolvedValue(campaigns);
  lastCampaignSentAt.mockResolvedValue(new Date(Date.UTC(2026, 10, 3)));
  return overview({});
}

const OUT = process.env.SUBSCRIBERS_HARNESS_OUT;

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
<link rel="stylesheet" href="./subscribers.css">
<link rel="stylesheet" href="./products-hero-editor.css">
<link rel="stylesheet" href="./newsletter.css">
<link rel="stylesheet" href="./skeleton.css">
</head><body><div class="pb-shell pbm">${
    // The overview brings its own .pbm-page; a second one doubles the column.
    body.startsWith('<div class="pbm-page') ? body : `<div class="pbm-page pb-scroll">${body}</div>`
  }</div>
<script src="./audit.js"></script></body></html>`;
}

describe("the subscribers screen renders", () => {
  it("a full page of subscribers", async () => {
    const html = await render({}, { rows, hasMore: true });
    expect(html.length).toBeGreaterThan(400);
    // The canary: a page that dropped its rows would still be long enough.
    expect(html).toContain("margarethe.vandenberg-whitmore@");
    // Inside the Newsletter page, on its People tab.
    expect(html).toContain(">Newsletter</h1>");
    expect(html).toMatch(/aria-current="page"[^>]*>People/);
    // What app/mail.css moves the raised thumb by.
    expect(html).toContain('data-view="people"');
  });

  it("the Newsletters tab lists them, and does not read anyone", async () => {
    listSubscriberPage.mockClear();
    const html = await renderNewsletters();
    expect(html).toContain("Welcome email");
    expect(html).toContain("Sent 3 Nov to 7 people");
    expect(html).toContain("Sent 12 Oct 2025 to 1 person");
    expect(html).toContain("Not sent yet");
    expect(html).toContain('href="/newsletters/write?id=4"');
    expect(html).toMatch(/Last newsletter<\/p><p class="nl-ov-tile-value">3 Nov</);
    expect(html).not.toContain("psb-list");
    expect(listSubscriberPage).not.toHaveBeenCalled();
  });

  it("the People tab reads no newsletters, no welcome email and no sending gate", async () => {
    for (const read of [listCampaignRows, welcomeEmailEnabled, outboundStatus]) read.mockClear();
    await render({}, { rows, hasMore: false });
    expect(listSubscriberPage).toHaveBeenCalledWith(3, null, 1);
    expect(listCampaignRows).not.toHaveBeenCalled();
    expect(welcomeEmailEnabled).not.toHaveBeenCalled();
    expect(outboundStatus).not.toHaveBeenCalled();
  });

  it("the rows are asked for beside the tiles' counts, not after them", async () => {
    // Counts that never answer: the rows' read must have started anyway.
    for (const [params, read] of [
      [{ tab: "people" }, listSubscriberPage],
      [{}, listCampaignRows],
    ] as const) {
      statusCounts.mockReturnValueOnce(new Promise(() => {}));
      read.mockClear();
      void NewslettersPage({ searchParams: Promise.resolve(params) });
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    }
  });

  it("the head, tiles and tabs are drawn while the rows are still coming", async () => {
    statusCounts.mockResolvedValue(counts);
    listSubscriberPage.mockReturnValueOnce(new Promise(() => {}));
    const el = await NewslettersPage({ searchParams: Promise.resolve({ tab: "people" }) });
    // Stops at the Suspense boundary, which is the point.
    const html = renderToStaticMarkup(el);
    expect(html).toContain("People signed up");
    expect(html).toContain(">Newsletter</h1>");
    expect(html).toMatch(/aria-busy="true"><section class="nl-people"/);
    expect(html).not.toContain("Nobody is on your list yet");
  });

  it("says the welcome is sent automatically only while it would be", async () => {
    const sending = await renderNewsletters();
    expect(sending).toContain("Sent automatically when someone signs up");
    expect(outboundStatus).toHaveBeenCalledWith(3, "welcome");

    // 28 Nov 2026: the welcome stops for an ended trial, a pause or a spent
    // day. "Sent automatically" beside a welcome being skipped is the silence
    // that rule exists to end.
    outboundStatus.mockResolvedValue({
      ok: false,
      refusal: { reason: "billing", blocked: "trial_expired" },
      message: "Your free trial has ended.",
      status: 402,
    } satisfies WelcomeVerdict);
    const held = await renderNewsletters();
    expect(held).not.toContain("Sent automatically");
    expect(held).toContain(
      "Not sending: your free trial has ended. New subscribers are still added.",
    );
  });

  it("/subscribers sends old links to the People tab, filter and page kept", async () => {
    await expect(
      SubscribersRedirect({ searchParams: Promise.resolve({ status: "bounced", page: "2" }) }),
    ).rejects.toThrow("unexpected redirect to /newsletters?tab=people&status=bounced&page=2");
  });

  it("an empty workspace", async () => {
    const html = await render({}, { rows: [], hasMore: false });
    expect(html.length).toBeGreaterThan(200);
  });

  it("People offers Import and Export, and the empty list points at the import", async () => {
    const full = await render({}, { rows, hasMore: false });
    expect(full).toMatch(/href="\/newsletters\/import"[^>]*>Import subscribers</);
    expect(full).toMatch(/href="\/api\/subscribers\/export"[^>]*download=""[^>]*>Export subscribers</);

    statusCounts.mockResolvedValue({ all: 0, subscribed: 0, unsubscribed: 0, bounced: 0, complained: 0 } satisfies StatusCounts);
    listSubscriberPage.mockResolvedValue({ rows: [], hasMore: false } satisfies Awaited<
      ReturnType<typeof import("../app/(dashboard)/subscribers/queries").listSubscriberPage>
    >);
    const empty = await overview({ tab: "people" });
    expect(empty).toContain("Nobody is on your list yet");
    expect(empty).toContain("import the list you already have");
    expect(empty).not.toContain("Nobody is added by hand");
    // Nothing to export from an empty workspace.
    expect(empty).not.toContain("Export subscribers");
  });

  it("a status filter the page has to validate", async () => {
    // parseStatus is the real one, so this exercises the actual validation
    // rather than a stand-in that always agrees.
    const html = await render({ status: "unsubscribed" }, { rows, hasMore: false });
    expect(html.length).toBeGreaterThan(400);
  });

  it("a junk status and a junk page number are survived", async () => {
    const html = await render({ status: "'; drop table", page: "-4" }, { rows, hasMore: false });
    expect(html.length).toBeGreaterThan(400);
    // Clamped to page 1, and the filter fell back to "all".
    expect(listSubscriberPage).toHaveBeenLastCalledWith(3, null, 1);
  });

  it("writes the browser harness when asked", async () => {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    /*
      skeleton.css since 2 Dec 2026: this file renders both import skeletons,
      and /newsletters and its import routes load the sheet through their
      loading.tsx in the product (tests/harness-stylesheets.test.ts).
      The product editor's sheet since 5 Dec 2026: /newsletters reads
      STATUS_LABELS from composer-model, which imports the editor.
    */
    for (const src of [
      "app/globals.css",
      "app/mail.css",
      "app/subscribers.css",
      "components/newsletter/products-hero-editor.css",
      "app/newsletter.css",
      "app/skeleton.css",
    ]) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));
    writeFileSync(
      join(OUT, "subscribers.html"),
      page("subscribers", await render({}, { rows, hasMore: true })),
      "utf8",
    );
    writeFileSync(join(OUT, "newsletters.html"), page("newsletters", await renderNewsletters()), "utf8");
    // The skeletons, to lay over the pages above: the route's own, and each
    // tab's rows as the boundary draws them.
    writeFileSync(
      join(OUT, "newsletters-loading.html"),
      page("newsletters-loading", await settled(<NewslettersLoading />)),
      "utf8",
    );
    for (const [file, params] of [
      ["people-streaming.html", { tab: "people" }],
      ["newsletters-streaming.html", {}],
    ] as const) {
      listSubscriberPage.mockReturnValueOnce(new Promise(() => {}));
      listCampaignRows.mockReturnValueOnce(new Promise(() => {}));
      const el = await NewslettersPage({ searchParams: Promise.resolve(params) });
      writeFileSync(join(OUT, file), page(file, renderToStaticMarkup(el)), "utf8");
      listSubscriberPage.mockReset();
      listCampaignRows.mockReset();
    }
    statusCounts.mockResolvedValue({ all: 0, subscribed: 0, unsubscribed: 0, bounced: 0, complained: 0 } satisfies StatusCounts);
    listSubscriberPage.mockResolvedValue({ rows: [], hasMore: false } satisfies Awaited<
      ReturnType<typeof import("../app/(dashboard)/subscribers/queries").listSubscriberPage>
    >);
    writeFileSync(
      join(OUT, "subscribers-empty.html"),
      page("subscribers-empty", await overview({ tab: "people" })),
      "utf8",
    );
  });
});

/*
  /newsletters/import, in each of its three states. The flow is a client
  island whose later steps only exist after a server reply, so the harness
  hands it the reply it would have had (the `initial` prop) rather than
  driving a fetch. The preview fixture is the awkward one: every class
  present, a refusal, a long address, an example with no name.
*/
const importPreview = {
  fileName: "subscribed_members_export_2a9f.csv",
  fileSha256: "a".repeat(64),
  encoding: "utf-8",
  delimiter: ",",
  hasHeader: true,
  headers: ["Email Address", "First Name", "Last Name", "OPTIN_TIME", "LEID"],
  example: ["margarethe.vandenberg-whitmore@averylongdomainname.example.co.uk", "Margarethe", "", "2023-04-21 11:16:57", "88"],
  mapping: { email: 0, firstName: 1, lastName: 2, optInDate: 3 },
  detectedSource: "mailchimp",
  rowsInFile: 1240,
  counts: { new: 1184, existing: 31, suppressed: 4, source_opted_out: 12, invalid: 6, duplicate: 3 },
  samples: [
    {
      class: "new",
      row: 2,
      email: "margarethe.vandenberg-whitmore@averylongdomainname.example.co.uk",
      name: "Margarethe Van Der Berg-Whitmore",
      reason: null,
    },
    { class: "existing", row: 3, email: "hello@example.com", name: null, reason: null },
    { class: "source_opted_out", row: 9, email: "left@example.org", name: "Left Early", reason: "unsubscribed" },
    { class: "invalid", row: 14, email: "not an address", name: null, reason: null },
  ],
  newWithOptInDate: 1180,
  unterminatedQuote: false,
  refusal:
    "Your Growth plan covers up to 1,000 subscribers, and this file would bring you to 1,288. Nobody has been imported. Upgrade your plan, or email hello@postbox.help.",
  attestation:
    "Everyone in this file agreed to receive marketing emails from Open Door Bakery, and I can show how and when they agreed if asked.",
} satisfies ImportPreview;

const importResult = {
  imported: 118,
  counts: { new: 120, existing: 31, suppressed: 4, source_opted_out: 12, invalid: 6, duplicate: 3 },
} satisfies ImportResult;

const importScreen = (flow: React.ReactElement) =>
  renderToStaticMarkup(
    <div className="nw">
      <header className="nw-head">
        <div className="nw-head-row">
          <div className="nw-head-text">
            <h1 className="nw-title">Import subscribers</h1>
          </div>
        </div>
      </header>
      {flow}
    </div>,
  );

describe("the import screen renders", () => {
  it("the page: one h1, the file step, a live region", async () => {
    const html = renderToStaticMarkup(await ImportSubscribersPage());
    // The menu is the way back (Jordan, 23 Dec 2026).
    expect(html).not.toContain("← People");
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain(">Import subscribers</h1>");
    expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>CSV or ZIP file<\/label><input[^>]*id="\1"[^>]*type="file"/);
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html).toContain(">Check the file<");
  });

  it("its skeleton", () => {
    const html = renderToStaticMarkup(<ImportSubscribersLoading />);
    expect(html).toContain('aria-busy="true"');
  });

  it("the preview: every count, the examples, a labelled select per column, the refusal", () => {
    const html = importScreen(<ImportFlow initial={{ preview: importPreview, source: "mailchimp" }} />);
    expect(html).toContain("What we found");
    expect(html).toContain("1,240 rows in subscribed_members_export_2a9f.csv");
    expect(html).toContain("1,184</span><span>New, will be imported");
    expect(html).toContain("Sign-up dates read for 1,180 of 1,184 people.");
    expect(html).toContain("Not opted in at the source: unsubscribed");
    // One labelled select per field, the email with no "not in this file".
    expect(html.match(/<select/g)).toHaveLength(9);
    expect(html).toMatch(/<label[^>]*for="([^"]+-col-email)"[^>]*>Email address<\/label><select[^>]*id="\1"/);
    expect(html).toContain("Email Address (margarethe.vandenberg-whitmore@");
    // Where it came from, preselected from the headers.
    expect(html).toMatch(/<option value="mailchimp" selected="">Mailchimp<\/option>/);
    // The attestation is a checkbox whose label is the sentence.
    expect(html).toMatch(/<label class="psb-imp-attest" for="([^"]+)"><input id="\1" type="checkbox"/);
    expect(html).toContain("agreed to receive marketing emails from Open Door Bakery");
    // The refusal is shown and the Import button is off and points at it.
    expect(html).toMatch(/<p id="([^"]+-refusal)" class="stg-identity-warn">Your Growth plan covers/);
    expect(html).toMatch(/<button type="submit" class="stg-button" disabled=""[^>]*aria-describedby="[^"]+-refusal">Import 1,184 people</);
    // Headings step down: the page's h1, then h2, then h3.
    expect(html).not.toContain("<h4");
  });

  it("the result: how many, what was skipped, and the way back", () => {
    const html = importScreen(<ImportFlow initial={{ result: importResult }} />);
    expect(html).toContain("Imported 118 people");
    expect(html).toContain("56 rows were skipped");
    expect(html).toContain("2 people signed up or were blocked while the import ran");
    expect(html).toContain('href="/newsletters?tab=people"');
  });

  it("writes the browser harness when asked", async () => {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    for (const src of [
      "app/globals.css",
      "app/mail.css",
      "app/subscribers.css",
      // page() links it, for /newsletters (above).
      "components/newsletter/products-hero-editor.css",
      "app/newsletter.css",
      "app/settings.css",
      "app/skeleton.css",
    ]) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));
    const withSettings = (title: string, body: string) =>
      page(title, body).replace(
        '<link rel="stylesheet" href="./newsletter.css">',
        '<link rel="stylesheet" href="./newsletter.css">\n<link rel="stylesheet" href="./settings.css">',
      );
    // The whole route, way back and subtitle included: its skeleton is
    // measured against it (tests/skeletons-browser.test.tsx).
    writeFileSync(
      join(OUT, "import.html"),
      withSettings("import", renderToStaticMarkup(await ImportSubscribersPage())),
      "utf8",
    );
    writeFileSync(
      join(OUT, "import-preview.html"),
      withSettings("import-preview", importScreen(<ImportFlow initial={{ preview: importPreview, source: "mailchimp" }} />)),
      "utf8",
    );
    writeFileSync(
      join(OUT, "import-done.html"),
      withSettings("import-done", importScreen(<ImportFlow initial={{ result: importResult }} />)),
      "utf8",
    );
  });
});

describe("the past-newsletters import renders", () => {
  const issuesScreen = (flow: React.ReactElement) =>
    renderToStaticMarkup(
      <div className="nw">
        <header className="nw-head">
          <div className="nw-head-row">
            <div className="nw-head-text">
              <h1 className="nw-title">Import past newsletters</h1>
            </div>
          </div>
        </header>
        {flow}
      </div>,
    );
  const doneRun = {
    kind: "done",
    label: "Substack",
    totals: { sent: 84, imported: 80, alreadyHere: 2, empty: 2, invalid: 0 },
  } as const;
  const stoppedRun = {
    kind: "stopped",
    label: "Mailchimp",
    totals: { sent: 0, imported: 0, alreadyHere: 0, empty: 0, invalid: 0 },
    error: "Mailchimp did not accept that API key. Check it, or create a new one.",
    field: "apiKey",
  } as const;

  it("the page: back to Newsletters, one h1, a labelled field and a button per source", async () => {
    const html = renderToStaticMarkup(await ImportIssuesPage());
    expect(html).toContain('href="/newsletters"');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain(">Import past newsletters</h1>");
    expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>Substack export \(ZIP file\)<\/label><input[^>]*id="\1"[^>]*type="file"/);
    expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>Mailchimp API key<\/label><input[^>]*id="\1"[^>]*type="password"/);
    expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>HTML files<\/label><input[^>]*id="\1"[^>]*type="file"[^>]*multiple/);
    expect(html).toContain(">Import from Substack<");
    expect(html).toContain(">Import from Mailchimp<");
    expect(html).toContain(">Import HTML files<");
  });

  it("its skeleton", () => {
    expect(renderToStaticMarkup(<ImportIssuesLoading />)).toContain('aria-busy="true"');
  });

  it("a finished run accounts for every issue, and goes to the newsletters", () => {
    const html = issuesScreen(<IssuesImportFlow initial={doneRun} />);
    expect(html).toContain("Substack: finished");
    expect(html).toContain("80 imported, 2 already here, 2 with no text to bring across.");
    expect(html).toContain('href="/newsletters"');
  });

  it("a stopped run says why, on the field it is about", () => {
    const html = issuesScreen(<IssuesImportFlow initial={stoppedRun} />);
    expect(html).toContain("Mailchimp: stopped");
    expect(html).toContain("did not accept that API key");
    expect(html).toMatch(/aria-invalid="true" aria-describedby="([^"]+)-error"/);
  });

  it("an imported issue on the overview: when it went, not 'to 0 people'", async () => {
    statusCounts.mockResolvedValue(counts);
    listCampaignRows.mockResolvedValue([
      campaign(9, "Spring loaves", "imported", new Date(Date.UTC(2024, 2, 14))),
      ...campaigns,
    ]);
    const html = await overview({});
    expect(html).toContain("Sent 14 Mar 2024, before Postbox");
    expect(html).not.toMatch(/Sent 14 Mar 2024 to 0/);
    expect(html).toContain(">Imported</span>");
    expect(html).toContain('href="/newsletters/import/issues"');
  });

  it("writes the browser harness when asked", async () => {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    for (const src of [
      "app/globals.css",
      "app/mail.css",
      "app/subscribers.css",
      // page() links it, for /newsletters (above).
      "components/newsletter/products-hero-editor.css",
      "app/newsletter.css",
      "app/settings.css",
      "app/skeleton.css",
    ]) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));
    const withSettings = (title: string, body: string) =>
      page(title, body).replace(
        '<link rel="stylesheet" href="./newsletter.css">',
        '<link rel="stylesheet" href="./newsletter.css">\n<link rel="stylesheet" href="./settings.css">',
      );
    writeFileSync(join(OUT, "issues.html"), withSettings("issues", renderToStaticMarkup(await ImportIssuesPage())), "utf8");
    writeFileSync(join(OUT, "issues-done.html"), withSettings("issues-done", issuesScreen(<IssuesImportFlow initial={doneRun} />)), "utf8");
    writeFileSync(
      join(OUT, "issues-stopped.html"),
      withSettings("issues-stopped", issuesScreen(<IssuesImportFlow initial={stoppedRun} />)),
      "utf8",
    );
  });
});
