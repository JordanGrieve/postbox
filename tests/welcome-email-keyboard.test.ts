/*
  ── THE WELCOME EMAIL SCREEN, BY KEYBOARD, IN A REAL BROWSER (4 Dec 2026) ──
  The happy-dom tests in tests/welcome-form.test.tsx call focus() and click;
  they cannot press Tab, draw a focus ring, lay a page out at 320px or build
  an accessibility tree. This drives the real WelcomeEmailForm in headless
  Chrome (tests/browser/welcome-email/) with key presses over the DevTools
  protocol, and after EVERY key reads what Chrome's accessibility tree says
  has focus: its role, name, state and the groups around it, the ring drawn
  on it, and that its spoken name starts with the words on screen (2.5.3).

  It also runs axe-core (WCAG 2.2 A and AA, AAA and best practice) on the
  screen in its idle, invalid and refused states, and checks reflow at 320px
  and at 200% zoom, the ring under forced colours, and reduced motion.

  KEYBOARD_REPORT_OUT=<file> writes every key as key | expected | observed |
  pass, which is the table a person reads; the assertions are the same rows.

  A real screen reader is not run here. NVDA and VoiceOver need a desktop;
  ENGINEERING.md §6 says who runs them and how.
*/
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { AxeResults, RunOptions } from "axe-core";
import type { Browser, HTTPRequest, KeyInput, Page } from "puppeteer-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { focused, launchChrome, newPage, PHOTO_HOST, serveHarness, type Focused, type Served } from "./browser/harness";

const AXE = join(process.cwd(), "node_modules/axe-core/axe.min.js");
const PROBES = join(process.cwd(), "tests/audit-probes.js");
const REPORT = process.env.KEYBOARD_REPORT_OUT;

let served: Served | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
  served = await serveHarness("welcome-email");
  browser = await launchChrome();
  if (REPORT) writeFileSync(REPORT, "");
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await served?.close();
});

// Each test's pages are closed after it. A page left open behind a newer one
// is hidden, and requestAnimationFrame never fires in a hidden page, so a
// step on it would hang to the timeout instead of failing with a reason.
const pages: Page[] = [];
afterEach(async () => {
  await Promise.all(pages.splice(0).map((p) => p.close()));
});

/** Every request the page and its frames made, and how each ended. */
type Fetched = { url: URL; frame: string; status: number | null; type: string | null; failed: string | null };
type Opened = { page: Page; errors: string[]; fetched: Fetched[] };
type Theme = "light" | "dark";

/**
 * The harness page, always in a named theme. A signed-in screen always
 * carries one; with none the page follows the machine's colour scheme,
 * which is dark on one laptop and light on a CI runner (AGENTS.md: "no
 * theme" is not a theme).
 */
async function open(query = "", viewport = { width: 1280, height: 900 }, theme: Theme = "light"): Promise<Opened> {
  const page = await newPage(browser!);
  pages.push(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const fetched: Fetched[] = [];
  const ended = (failed: string | null) => (request: HTTPRequest) => {
    const response = request.response();
    fetched.push({
      url: new URL(request.url()),
      frame: request.frame()?.url() ?? "",
      status: response?.status() ?? null,
      type: response?.headers()["content-type"] ?? null,
      failed: failed ?? request.failure()?.errorText ?? null,
    });
  };
  page.on("requestfinished", ended(null));
  page.on("requestfailed", ended("failed"));
  await page.setViewport(viewport);
  const params = new URLSearchParams(query);
  params.set("theme", theme);
  await page.goto(`${served!.url}?${params}`, { waitUntil: "load" });
  await page.waitForSelector("h1");
  expect(await page.evaluate(() => document.documentElement.dataset.theme), "the theme was applied").toBe(theme);
  return { page, errors, fetched };
}

/* ── One key at a time ── */

type Key = KeyInput | `Shift+${KeyInput}`;

type Expected = {
  role: string;
  name: string | RegExp;
  checked?: boolean;
  /** aria-disabled: busy, or nothing to do. */
  disabled?: boolean;
  invalid?: boolean;
  /** The innermost named group it sits in. */
  group?: string;
  description?: RegExp;
  /** Focus is inside the email preview's frame, where the ring is the browser's. */
  inFrame?: boolean;
};

type Row = { key: string; expected: string; observed: string; pass: boolean };

const said = (f: { role: string; name: string | RegExp; checked?: unknown; disabled?: unknown; invalid?: unknown }) =>
  [
    f.role,
    typeof f.name === "string" ? `"${f.name}"` : String(f.name),
    f.checked === true || f.checked === "true" ? "checked" : "",
    f.disabled ? "unavailable" : "",
    f.invalid === true || f.invalid === "true" ? "invalid" : "",
  ]
    .filter(Boolean)
    .join(", ");

/** Text before the first letter or digit: an arrow or a "+" drawn beside a word is not a word (2.5.3). */
const words = (s: string) => s.replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim();

const MESSAGES = new Set(["alert", "status"]);

function check(f: Focused, want: Expected): string[] {
  const wrong: string[] = [];
  if (f.role !== want.role) wrong.push(`role ${f.role}`);
  const nameOk = typeof want.name === "string" ? f.name === want.name : want.name.test(f.name);
  if (!nameOk) wrong.push(`name "${f.name}"`);
  if (want.checked !== undefined && (f.checked === true) !== want.checked) wrong.push(`checked ${String(f.checked)}`);
  if (want.disabled !== undefined && Boolean(f.disabled) !== want.disabled) wrong.push(`disabled ${String(f.disabled)}`);
  if (want.invalid !== undefined && (f.invalid === "true") !== want.invalid) wrong.push(`invalid ${String(f.invalid)}`);
  if (want.group !== undefined && f.groups.at(-1) !== want.group) wrong.push(`in ${f.groups.at(-1) ?? "no group"}`);
  if (want.description && !want.description.test(f.description)) wrong.push(`description "${f.description}"`);
  if (Boolean(want.inFrame) !== f.inFrame) wrong.push(f.inFrame ? "in the preview frame" : "not in the frame");
  // Every stop, whatever it is: a ring, and a name that starts with what is
  // on screen. Inside the frame the ring is the browser's own. The ring
  // must be an outline: forced colours keeps an outline and drops a
  // box-shadow, so a ring drawn only as a shadow fails here.
  if (!f.inFrame && !f.ring) wrong.push("no focus ring");
  // A message that takes focus is read for its text; it has no name to say.
  const seen = words(f.visible);
  if (seen && !MESSAGES.has(f.role) && !words(f.name).toLowerCase().startsWith(seen.toLowerCase())) {
    wrong.push(`name does not start with the visible "${seen}"`);
  }
  return wrong;
}

/** Puts focus on a button by its words, as a setup step rather than a key. */
async function focusButton(page: Page, text: string) {
  const found = await page.evaluate((t) => {
    // Whitespace collapsed: a hidden separator is a no-break space.
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.replace(/\s+/g, " ").trim() === t);
    button?.focus();
    return document.activeElement === button;
  }, text);
  expect(found, `a button reading "${text}"`).toBe(true);
}

async function press(page: Page, key: Key) {
  if (key.startsWith("Shift+")) {
    await page.keyboard.down("Shift");
    await page.keyboard.press(key.slice(6) as KeyInput);
    await page.keyboard.up("Shift");
  } else {
    await page.keyboard.press(key as KeyInput);
  }
}

function journal(screen: string) {
  const rows: Row[] = [];
  return {
    rows,
    /** Press a key, then record and check what has focus. */
    async key(page: Page, key: Key, want: Expected, note = "", until?: () => Promise<unknown>): Promise<Focused> {
      await press(page, key);
      // A key's effect can be a render later (focus moved in an effect or
      // a frame); a double rAF is after both. An answer from the "server"
      // is later still, and says what to wait for.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      if (until) await until();
      const f = await focused(page);
      const wrong = check(f, want);
      rows.push({
        key: note ? `${key} (${note})` : key,
        expected: said(want) + (want.group ? ` in "${want.group}"` : ""),
        observed: said(f) + (f.groups.length ? ` in "${f.groups.at(-1)}"` : "") + (wrong.length ? ` — ${wrong.join("; ")}` : ""),
        pass: wrong.length === 0,
      });
      return f;
    },
    /** Something other than focus, checked after a key. */
    note(key: string, expected: string, observed: string) {
      rows.push({ key, expected, observed, pass: expected === observed });
    },
    done() {
      if (REPORT) {
        const table = rows.map((r) => `| ${r.key} | ${r.expected} | ${r.observed} | ${r.pass ? "pass" : "FAIL"} |`);
        appendFileSync(
          REPORT,
          [`\n### ${screen}\n`, "| Key | Expected | Observed | Result |", "| --- | --- | --- | --- |", ...table, ""].join("\n"),
        );
      }
      expect(rows.filter((r) => !r.pass)).toEqual([]);
    },
  };
}

/* ── What the page says ── */

/** The text of every live region, and whether a sighted person can see it. */
function regions(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="status"], [role="alert"]')].map((el) => {
      const box = el.getBoundingClientRect();
      return { role: el.getAttribute("role"), text: el.textContent ?? "", shown: box.width > 1 && box.height > 1 };
    }),
  );
}

const statusText = (page: Page) =>
  page.evaluate(() => document.querySelector(".nw-bar-status:not(.nw-bar-status--bad)")?.textContent ?? "");

async function settle(page: Page, status: string) {
  await page.waitForFunction(
    (want) => document.querySelector(".nw-bar-status:not(.nw-bar-status--bad)")?.textContent === want,
    { timeout: 5000 },
    status,
  );
}

async function hold(page: Page) {
  await page.evaluate(() => (window as unknown as { __harness: { hold(): void } }).__harness.hold());
}
async function release(page: Page) {
  await page.evaluate(() => (window as unknown as { __harness: { release(): void } }).__harness.release());
}
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __harness: { calls: string[] } }).__harness.calls.slice());

/* ── The checks ── */

describe("the welcome email screen, by keyboard, in Chrome", () => {
  it("walks every control in order, operates each one, and keeps focus where it acted", async () => {
    const { page, errors } = await open();
    const j = journal("Welcome email, by keyboard (1280px)");

    await j.key(page, "Tab", { role: "link", name: "Newsletter" });
    await j.key(page, "Tab", { role: "switch", name: "On — sending automatically", checked: true });
    await j.key(page, "Tab", { role: "textbox", name: "Subject" });
    await press(page, "End");
    await page.keyboard.type(" today");
    j.note('type " today"', "You have changes that aren’t saved.", await statusText(page));
    await j.key(page, "Tab", { role: "textbox", name: "Message" });
    await j.key(page, "Tab", { role: "button", name: "+ Their first name", group: "Insert into the message" });
    await j.key(page, "Tab", { role: "button", name: "+ Your business name", group: "Insert into the message" });

    // The five looks are one stop; arrows choose.
    await j.key(page, "Tab", { role: "radio", name: "Journal", checked: true, group: "Look" });
    await j.key(page, "ArrowDown", { role: "radio", name: "Spotlight", checked: true, group: "Look" });
    await j.key(page, "ArrowRight", { role: "radio", name: "Poster", checked: true, group: "Look" });
    await j.key(page, "ArrowUp", { role: "radio", name: "Spotlight", checked: true, group: "Look" });

    await j.key(page, "Tab", { role: "textbox", name: "Picture · optional" });
    await j.key(page, "Tab", { role: "button", name: "Add a product" });

    // Add: focus goes into the new row, which says which product it is.
    await j.key(page, "Enter", { role: "textbox", name: "Name", group: "Product 1" });
    await page.keyboard.type("Sourdough loaf");
    await j.key(page, "Tab", { role: "textbox", name: "Price", group: "Product 1" });
    await j.key(page, "Tab", { role: "textbox", name: "Photo link", group: "Product 1" });
    await page.keyboard.type("http://shop.example/loaf.jpg");
    const invalid = await focused(page);
    j.note(
      'type "http://…" in Photo link',
      "invalid, described by: That photo link can’t be used. It needs to start with https://",
      `${invalid.invalid === "true" ? "invalid" : "valid"}, described by: ${invalid.description}`,
    );
    await j.key(page, "Shift+Tab", { role: "textbox", name: "Price", group: "Product 1" });
    await j.key(page, "Shift+Tab", { role: "textbox", name: "Name", group: "Product 1" });
    await j.key(page, "Shift+Tab", { role: "button", name: "Remove product 1", group: "Product 1" });

    // Remove: the button pressed is gone; focus goes on, and the removal is said.
    await j.key(page, "Enter", { role: "button", name: "Add a product" });
    const removed = (await regions(page)).find((r) => r.text.startsWith("Removed"));
    j.note("(after Remove)", "status: Removed Sourdough loaf.", `status: ${removed?.text ?? "(nothing said)"}`);

    // The preview's subscriber, one stop; the frame redraws and focus stays.
    await j.key(page, "Tab", { role: "radio", name: "With a name", checked: true, group: "Preview the subscriber" });
    // The choice redraws the preview frame; the next Tab goes into it, so
    // wait for the new document rather than tab into the old one.
    await page.evaluate(() => {
      const frame = document.querySelector("iframe");
      (window as unknown as { __framed: Promise<unknown> }).__framed = new Promise((r) =>
        frame?.addEventListener("load", r, { once: true }),
      );
    });
    await j.key(page, "ArrowRight", { role: "radio", name: "Without", checked: true, group: "Preview the subscriber" }, "", () =>
      page.evaluate(() => (window as unknown as { __framed: Promise<unknown> }).__framed),
    );
    await j.key(page, "Tab", { role: "link", name: "Unsubscribe", inFrame: true });
    await j.key(page, "Tab", { role: "button", name: "Send me a test" });
    await j.key(page, "Tab", { role: "button", name: "Save changes", disabled: false });

    // Save: busy, but focus stays on it, and the result is said.
    await hold(page);
    await j.key(page, "Enter", { role: "button", name: "Saving…", disabled: true }, "while saving");
    j.note("(while saving)", "Saving…", await statusText(page));
    await release(page);
    await settle(page, "Everything is saved.");
    await j.key(page, "Shift+Tab", { role: "button", name: "Send me a test" }, "after the save");
    await j.key(page, "Tab", { role: "button", name: "Save changes", disabled: true }, "nothing left to save");
    await j.key(page, "Enter", { role: "button", name: "Save changes", disabled: true }, "does nothing");
    j.note("(Enter on Save with nothing to save)", "1 save request", `${(await calls(page)).filter((c) => c.startsWith("PATCH")).length} save request`);

    // A test send: focus stays, the result is said.
    await j.key(page, "Shift+Tab", { role: "button", name: "Send me a test" });
    await j.key(page, "Space", { role: "button", name: "Send me a test" });
    await settle(page, "Test sent to hello@opendoorbakery.co.uk.");
    j.note("(after Space)", "Test sent to hello@opendoorbakery.co.uk.", await statusText(page));

    // No dialog on this screen: Escape changes nothing.
    await j.key(page, "Escape", { role: "button", name: "Send me a test" });

    // Back up the page: the reverse of the walk down.
    for (const want of [
      { role: "link", name: "Unsubscribe", inFrame: true },
      { role: "radio", name: "Without", checked: true },
      { role: "button", name: "Add a product" },
      { role: "textbox", name: "Picture · optional" },
      { role: "radio", name: "Spotlight", checked: true },
      { role: "button", name: "+ Your business name" },
      { role: "button", name: "+ Their first name" },
      { role: "textbox", name: "Message" },
      { role: "textbox", name: "Subject" },
      { role: "switch", name: "On — sending automatically" },
      { role: "link", name: "Newsletter" },
    ] satisfies Expected[]) {
      await j.key(page, "Shift+Tab", want);
    }

    j.done();
    expect(errors).toEqual([]);
  }, 60_000);

  it("stops a save over one field, says why under the field, and moves focus to it", async () => {
    const { page, errors } = await open();
    const j = journal("Welcome email, a save stopped over one field");

    // An empty subject.
    for (let i = 0; i < 3; i++) await press(page, "Tab");
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    await page.keyboard.up("Control");
    await press(page, "Backspace");
    await focusButton(page, "Save changes");
    await j.key(
      page,
      "Enter",
      { role: "textbox", name: "Subject", invalid: true, description: /^Give the email a subject line\.$/ },
      "with no subject",
    );
    const said = (await regions(page)).find((r) => r.text === "Give the email a subject line.");
    j.note("(under Subject)", "alert, shown", said ? `${said.role}, ${said.shown ? "shown" : "NOT SHOWN"}` : "nothing");
    j.note("(requests)", "0 save requests", `${(await calls(page)).length} save requests`);
    await page.keyboard.type("Welcome to {company}");
    const typed = await focused(page);
    j.note('type "Welcome to {company}"', "valid, no message", typed.invalid === "true" || typed.description ? `${typed.invalid}, ${typed.description}` : "valid, no message");

    // A picture nobody has described.
    await page.focus("#nw-hero-url");
    await page.keyboard.type("https://shop.example/front.jpg");
    await focusButton(page, "Save changes");
    await j.key(
      page,
      "Enter",
      { role: "textbox", name: "Describe the photo", invalid: true, description: /^Describe the image in a few words\./ },
      "with a picture and no description",
    );
    const undescribed = (await regions(page)).find((r) => r.text.startsWith("Describe the image"));
    j.note("(under Describe the photo)", "alert, shown", undescribed ? `${undescribed.role}, ${undescribed.shown ? "shown" : "NOT SHOWN"}` : "nothing");
    j.note("(requests)", "0 save requests", `${(await calls(page)).length} save requests`);
    await page.keyboard.type("Our shop front");

    // A named product's photo link that cannot be used.
    await focusButton(page, "Add a product");
    await j.key(page, "Enter", { role: "textbox", name: "Name", group: "Product 1" });
    await page.keyboard.type("Sourdough loaf");
    await press(page, "Tab");
    await press(page, "Tab");
    await page.keyboard.type("http://shop.example/loaf.jpg");
    await focusButton(page, "Save changes");
    await j.key(
      page,
      "Enter",
      { role: "textbox", name: "Photo link", group: "Product 1", invalid: true, description: /That photo link can’t be used/ },
      "with an http photo link",
    );
    j.note("(requests)", "0 save requests", `${(await calls(page)).length} save requests`);

    j.done();
    expect(errors).toEqual([]);
  }, 60_000);

  it("says a refusal about no one field in the bar, in words, and moves focus to it", async () => {
    const { page, errors } = await open("?refuse=1");
    const j = journal("Welcome email, a refusal from the server");
    const message = "Select a client workspace first.";

    for (let i = 0; i < 3; i++) await press(page, "Tab");
    await page.keyboard.type(" today");
    await focusButton(page, "Save changes");
    const before = await regions(page);
    j.note("(before)", "an alert in the page, empty", before.some((r) => r.role === "alert" && r.text === "") ? "an alert in the page, empty" : JSON.stringify(before));

    // Twice: the second refusal reads the same, and must still arrive.
    for (const attempt of ["first", "second"]) {
      await j.key(page, "Enter", { role: "alert", name: /.*/ }, `${attempt} refusal`, () =>
        page.waitForFunction((m) => document.activeElement?.textContent === m, { timeout: 5000 }, message),
      );
      const alert = (await regions(page)).find((r) => r.role === "alert" && r.text === message);
      j.note(`(${attempt} refusal)`, `alert, shown: ${message}`, alert?.shown ? `alert, shown: ${alert.text}` : "not in a shown alert");
      await j.key(page, "Tab", { role: "button", name: "Send me a test" });
      await j.key(page, "Tab", { role: "button", name: "Save changes" });
    }

    j.done();
    expect(errors).toEqual([]);
  }, 60_000);

  it("says every removal, even two that read the same, and clears it after", async () => {
    const { page, errors } = await open();
    const j = journal("Welcome email, removing two products with no names");
    await focusButton(page, "Add a product");
    await press(page, "Enter");
    await focusButton(page, "Add a product");
    await press(page, "Enter");
    // Every node added to the products' announcer, in order.
    await page.evaluate(() => {
      const region = document.getElementById("nl-products-said");
      const log: string[] = [];
      (window as unknown as { __said: string[] }).__said = log;
      new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) log.push(n.textContent ?? "");
      }).observe(region!, { childList: true, subtree: true });
    });

    await focusButton(page, "Remove product 1");
    await j.key(page, "Enter", { role: "textbox", name: "Name", group: "Product 1" }, "the second row moves up");
    await j.key(page, "Shift+Tab", { role: "button", name: "Remove product 1", group: "Product 1" });
    await j.key(page, "Enter", { role: "button", name: "Add a product" });
    const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said.slice());
    j.note("(said)", "Removed product 1. / Removed product 1.", said.filter(Boolean).join(" / "));
    const emptied = await page
      .waitForFunction(() => document.getElementById("nl-products-said")?.textContent === "", { timeout: 4000 })
      .then(() => true, () => false);
    const left = await page.evaluate(() => document.getElementById("nl-products-said")?.textContent);
    j.note("(within 4 seconds)", "the announcer is empty", emptied ? "the announcer is empty" : `still says "${left}"`);

    j.done();
    expect(errors).toEqual([]);
  }, 60_000);

  it("keeps the switch findable and says why it is unavailable without a postal address", async () => {
    const { page, errors } = await open("?noaddress=1");
    const j = journal("Welcome email, no postal address");
    await j.key(page, "Tab", { role: "link", name: "Newsletter" });
    await j.key(page, "Tab", {
      role: "switch",
      name: "On — sending automatically",
      disabled: true,
      description: /Postal address missing/,
    });
    await j.key(page, "Space", { role: "switch", name: "On — sending automatically", disabled: true }, "does nothing");
    j.note("(Space on the switch)", "0 save requests", `${(await calls(page)).length} save requests`);
    await j.key(page, "Tab", { role: "link", name: "Settings" }, "the warning's own link");
    j.done();
    expect(errors).toEqual([]);
  }, 60_000);
});

describe("the welcome email screen, measured in Chrome", () => {
  const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "wcag2aaa", "best-practice"];

  /*
    ── THE PROBES, AND PROOF THEY CAN SEE (5 Dec 2026) ──
    These read the probes' results through `?? []`, so a probe that renamed
    a key or stopped measuring came back as "nothing wrong" and the test
    stayed green. Now __selftest() runs first on the page being measured
    and every one of its detections must fire (AGENTS.md: __selftest()
    before believing a clean result), and each result is read as the shape
    the probe returns, with no default, so a missing key fails as itself.
  */
  type Probes = {
    __selftest(): Record<string, boolean | string>;
    __overflow(): { doc: number; vw: number; clipped: string[]; loose: string[] };
    __targets(min: number): {
      total: number;
      unreachable: number;
      inline: { cls: string; text: string }[];
      failing: { cls: string; w: number; h: number }[];
      exemptButSmall: { cls: string; w: number; h: number }[];
    };
  };

  async function probes(page: Page) {
    await page.addScriptTag({ path: PROBES });
    const selftest = await page.evaluate(() => (window as unknown as Probes).__selftest());
    // Twenty-six cases on 5 Dec 2026; fewer means one was dropped.
    expect(Object.keys(selftest).length, "the self-test's cases").toBeGreaterThanOrEqual(26);
    // sawOverflow is a verdict rather than a boolean, because a probe placed
    // inside a scroller is rightly not reported. Here it is placed on <body>,
    // which does not scroll, so anything but "reported" is a broken probe.
    const blind = Object.entries(selftest).filter(([k, v]) => v !== (k === "sawOverflow" ? "reported" : true));
    expect(blind, "self-test cases that did not fire").toEqual([]);
  }

  async function axe(page: Page) {
    await page.addScriptTag({ path: AXE });
    const options: RunOptions = {
      runOnly: { type: "tag", values: AXE_TAGS },
      resultTypes: ["violations"],
      // The preview is a sandboxed frame with scripts off; axe cannot run
      // in it, and would wait a minute trying.
      iframes: false,
    };
    const result = await page.evaluate(
      (o) => (window as unknown as { axe: { run(c: Document, o: RunOptions): Promise<AxeResults> } }).axe.run(document, o),
      options,
    );
    return result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => n.target.join(" ")),
    }));
  }

  it("loads the stylesheets the route loads, so nothing is measured unstyled", () => {
    /*
      tests/harness-stylesheets.test.ts finds the render harnesses by their
      copy of audit-probes.js, and this page injects the probes instead, so
      it checks this one here. A sheet the route's page or layouts import
      and this page does not would leave axe, targets and reflow measuring
      a screen nobody sees. Stylesheets imported by the components come in
      with them, so only the route's own are listed by hand.
    */
    const route = [
      "app/layout.tsx",
      "app/(dashboard)/layout.tsx",
      "app/(dashboard)/newsletters/layout.tsx",
      "app/(dashboard)/newsletters/welcome/layout.tsx",
      "app/(dashboard)/newsletters/welcome/page.tsx",
    ].filter((f) => existsSync(f));
    const sheets = (file: string) =>
      [...readFileSync(file, "utf8").matchAll(/^import\s+["']([^"']+\.css)["'];?$/gm)].map((m) => basename(m[1]!));
    const routeSheets = new Set(route.flatMap(sheets));
    const harnessSheets = new Set(sheets("tests/browser/welcome-email/main.tsx"));
    expect(route.length, "found the route's files").toBeGreaterThanOrEqual(3);
    expect(routeSheets.size, "found the route's stylesheets").toBeGreaterThanOrEqual(3);
    expect([...routeSheets].filter((s) => !harnessSheets.has(s))).toEqual([]);
  });

  it.each(["light", "dark"] satisfies Theme[])(
    "passes axe-core in %s: idle, with an invalid link, and after a refused save",
    async (theme) => {
      const idle = await open("", undefined, theme);
      expect(await axe(idle.page), "idle").toEqual([]);

      await focusButton(idle.page, "Add a product");
      await press(idle.page, "Enter");
      await idle.page.type('[id^="nl-p-name-"]', "Sourdough loaf");
      await idle.page.type('[id^="nl-p-img-"]', "http://shop.example/loaf.jpg");
      expect(await axe(idle.page), "a product with an unusable photo link").toEqual([]);

      const undescribed = await open("", undefined, theme);
      await undescribed.page.type("#nw-hero-url", "https://shop.example/front.jpg");
      await focusButton(undescribed.page, "Save changes");
      await press(undescribed.page, "Enter");
      await undescribed.page.waitForSelector('#nw-hero-alt[aria-invalid="true"]');
      expect(await axe(undescribed.page), "a picture with no description").toEqual([]);

      const refused = await open("?refuse=1", undefined, theme);
      await refused.page.type("#nw-subject", " today");
      await refused.page.click(".nw-bar button:last-of-type");
      await refused.page.waitForSelector(".nw-bar-status--bad");
      expect(await axe(refused.page), "a refused save").toEqual([]);

      expect([...idle.errors, ...refused.errors]).toEqual([]);
    },
    60_000,
  );

  it.each([
    ["320px", "light", { width: 320, height: 800 }],
    ["320px", "dark", { width: 320, height: 800 }],
    ["200% zoom of a 1280px window", "light", { width: 640, height: 450, deviceScaleFactor: 2 }],
    ["200% zoom of a 1280px window", "dark", { width: 640, height: 450, deviceScaleFactor: 2 }],
  ] satisfies [string, Theme, { width: number; height: number; deviceScaleFactor?: number }][])(
    "reflows at %s in %s with nothing cut off or scrolling sideways",
    async (_label, theme, viewport) => {
      const { page } = await open("", viewport, theme);
      // A product row too: its Remove button and fields are this screen's.
      await focusButton(page, "Add a product");
      await press(page, "Enter");
      await probes(page);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(sideways).toBe(0);
      const o = await page.evaluate(() => (window as unknown as Probes).__overflow());
      expect(o.vw, "the width the probe measured against").toBe(viewport.width);
      expect(o.clipped, "cut off").toEqual([]);
      expect(o.loose, "past the edge").toEqual([]);
    },
    60_000,
  );

  it.each(["light", "dark"] satisfies Theme[])(
    "has no target under 44px in %s, at 375 and 1280, with a product row",
    async (theme) => {
      /*
        Both lists. At 44px (2.5.5, AAA) there is no spacing exception, so a
        small control in `exemptButSmall`, which AA's exception would let
        through, fails here exactly as one in `failing` does. The one
        exemption 2.5.5 keeps, a link in a sentence, is reported in `inline`
        and not failed on (STYLE-GUIDE.md §4); this screen has none today.

        Until 5 Dec 2026 this read `failing` alone, because at 375px the
        preview's two segments (38px drawn, 44px with their ::after) came
        back in `exemptButSmall`. That was the probe, three ways: it tested
        a control where it stood, so a foot against the sticky save bar was
        "small"; it called one wholly under the bar "unreachable" and never
        measured it, which is where this test's own keyboard path leaves
        the segments; and it put back the window rather than the page
        column it had scrolled. All three are fixed in audit-probes.js, and
        __selftest covers each. Nothing on this screen is out of reach, so
        `unreachable` must be 0: a control the probe skips is not measured.
      */
      for (const width of [375, 1280]) {
        const { page } = await open("", { width, height: 900 }, theme);
        await focusButton(page, "Add a product");
        await press(page, "Enter");
        await probes(page);
        const t = await page.evaluate(() => (window as unknown as Probes).__targets(44));
        expect(t.total, `${width}px: controls the probe found`).toBeGreaterThan(15);
        expect(t.unreachable, `${width}px: controls the probe could not reach, so did not measure`).toBe(0);
        expect(t.failing, `${width}px: small and crowded`).toEqual([]);
        expect(t.exemptButSmall, `${width}px: small, spaced (no exception at 44px)`).toEqual([]);
      }
    },
    60_000,
  );

  it("draws the sample products' photos from the harness, and asks no other host for anything", async () => {
    /*
      The look cards and the preview show sample products whose photos are
      on a third-party host. tests/browser/harness.ts answers those requests
      with a stand-in of the size each URL asks for, and the browser can
      resolve nothing but 127.0.0.1, so a test never depends on that host
      (5 Dec 2026). This reads every request the page and its preview frame
      made, and the pictures the preview decoded.
    */
    const { page, fetched } = await open();
    await page.waitForNetworkIdle({ idleTime: 250, timeout: 10_000 });
    const photos = fetched.filter((f) => f.url.hostname === PHOTO_HOST);
    expect(photos.filter((f) => f.frame.startsWith(served!.url)).length, "photos in the look cards").toBeGreaterThan(0);
    expect(photos.filter((f) => f.frame === "about:srcdoc").length, "photos in the preview").toBeGreaterThan(0);
    expect(
      photos.filter((f) => f.status !== 200 || f.type !== "image/svg+xml" || f.failed).map((f) => `${f.url} ${f.status} ${f.type} ${f.failed}`),
      "photos not answered by the harness",
    ).toEqual([]);
    expect(
      fetched.filter((f) => f.failed || (f.url.hostname !== "127.0.0.1" && f.url.hostname !== PHOTO_HOST)).map((f) => `${f.url} ${f.failed}`),
      "requests that failed or went to another host",
    ).toEqual([]);

    // Decoded at the size each asked for, so the preview lays out as it does
    // with the real photos.
    const preview = page.frames().find((f) => f.url() === "about:srcdoc");
    expect(preview, "the preview frame").toBeDefined();
    const drawn = await preview!.evaluate(() =>
      [...document.images].map((i) => ({ src: i.src, w: i.naturalWidth, h: i.naturalHeight })),
    );
    expect(drawn.length, "pictures in the preview").toBeGreaterThan(0);
    const wrong = drawn.filter((d) => {
      const asked = new URL(d.src).searchParams;
      return d.w !== Number(asked.get("w")) || d.h !== Number(asked.get("h"));
    });
    expect(wrong, "pictures not drawn at the size they asked for").toEqual([]);
  }, 60_000);

  it("keeps a gap above the no-address warning whichever stylesheet loaded last", async () => {
    /*
      In production settings.css loaded after newsletter.css, and a
      one-class rule there beat .nw-warn's margin: the warning sat against
      the switch (Jordan's phone, 4 Dec 2026). Which sheet comes last
      depends on the way in, and it has changed before (the page's imports
      put settings.css last until 5 Dec 2026, when the editor's rules got
      their own sheet). The harness imports as the page does; adding each
      sheet again at the end puts it last, so both orders are measured.
    */
    for (const width of [375, 1280]) {
      const { page } = await open("?noaddress=1", { width, height: 900 });
      const gap = () =>
        page.evaluate(() => {
          const sw = document.querySelector(".nw-onoff")?.getBoundingClientRect();
          const warn = document.querySelector(".nw-warn")?.getBoundingClientRect();
          return sw && warn ? Math.round(warn.top - sw.bottom) : "no switch or no warning";
        });
      const asImported = await gap();
      await page.addStyleTag({ path: "app/settings.css" });
      const settingsLast = await gap();
      await page.addStyleTag({ path: "app/newsletter.css" });
      const newsletterLast = await gap();
      expect(asImported, `${width}px, as imported`).toBeGreaterThanOrEqual(8);
      expect(settingsLast, `${width}px, settings.css loaded last`).toBe(asImported);
      expect(newsletterLast, `${width}px, newsletter.css loaded last`).toBe(asImported);
    }
  }, 60_000);

  it("draws each look's picture across its whole card, even when the card does not stretch it", async () => {
    /*
      Production's cards were buttons, and an iPhone drew each picture only
      as wide as its contents (4 Dec 2026). Chrome stretches a button's
      children, so that cannot happen here by itself. The cards are set to
      flex-start, which is how a browser that does not stretch them lays
      them out, and the picture must still fill the card.
    */
    for (const width of [375, 1280]) {
      const { page } = await open("", { width, height: 900 });
      await page.addStyleTag({ content: ".nw-look { align-items: flex-start; }" });
      // The cards really stopped stretching; if a stronger rule ever sets
      // align-items on them, this test would otherwise pass without the fix.
      const aligned = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".nw-look")].map((card) => getComputedStyle(card).alignItems),
      );
      expect(aligned.filter((a) => a === "normal" || a === "stretch"), `${width}px: cards still stretch`).toEqual([]);
      const looks = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".nw-look")].map((card) => {
          const cs = getComputedStyle(card);
          const box = card.getBoundingClientRect().width;
          const sides = ["borderLeftWidth", "borderRightWidth", "paddingLeft", "paddingRight"] as const;
          const inner = sides.reduce((w, side) => w - parseFloat(cs[side]), box);
          const pic = card.querySelector(".nw-look-pic")?.getBoundingClientRect().width ?? 0;
          return { look: card.dataset.look, short: Number((inner - pic).toFixed(2)) };
        }),
      );
      expect(looks.length, "looks on the page").toBe(5);
      expect(looks.filter((l) => l.short > 0.5), `${width}px: pictures narrower than their card`).toEqual([]);
    }
  }, 60_000);

  it("shows which look and which preview is chosen under forced colours, by shape as well as colour", async () => {
    /*
      Forced colours keep only system colours and drop shadows. Colour alone
      is not enough either (1.4.1): the chosen one must differ in SHAPE, so
      only the border's width and style are compared here. The preview's
      segments differed only in colour until CodeRabbit's review of #77
      (5 Dec 2026). The frame is drawn inside the segment, so its hit area
      must still reach 3px above and below it, as without the frame.
    */
    const { page } = await open();
    await page.emulateMediaFeatures([{ name: "forced-colors", value: "active" }]);
    const drawn = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".nw-look, .nw-seg-btn")].map((el) => {
        const cs = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const hit = (y: number) => {
          const at = document.elementFromPoint(x, y);
          return at === el || el.contains(at);
        };
        return {
          kind: el.classList.contains("nw-look") ? "look" : "preview",
          chosen: Boolean(el.querySelector("input")?.checked),
          shape: [cs.borderTopWidth, cs.borderTopStyle].join(" "),
          colour: [cs.borderTopColor, cs.backgroundColor, cs.color].join(" "),
          reach: [hit(box.top - 2.5), hit(box.bottom + 2.5)],
        };
      }),
    );
    for (const kind of ["look", "preview"]) {
      const choices = drawn.filter((d) => d.kind === kind);
      const chosen = choices.filter((d) => d.chosen);
      expect(choices.length, kind).toBeGreaterThan(1);
      expect(chosen, kind).toHaveLength(1);
      const rest = choices.filter((d) => !d.chosen);
      expect(rest.map((d) => d.shape), `${kind}: the chosen one is the same shape as the rest`).not.toContain(chosen[0]!.shape);
      expect(rest.map((d) => d.colour), `${kind}: the chosen one is the same colour as the rest`).not.toContain(chosen[0]!.colour);
    }
    const segments = drawn.filter((d) => d.kind === "preview");
    expect(segments.map((d) => d.reach), "each segment's hit area reaches 3px past it, chosen or not").toEqual(
      segments.map(() => [true, true]),
    );
  }, 60_000);

  it("stops transitions and animations when reduced motion is asked for", async () => {
    const { page } = await open();
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    const moving = await page.evaluate(() => {
      const seconds = (list: string) =>
        Math.max(...list.split(",").map((d) => parseFloat(d) * (d.trim().endsWith("ms") ? 0.001 : 1)));
      return [...document.querySelectorAll<HTMLElement>("*")]
        .filter((el) => {
          const cs = getComputedStyle(el);
          return seconds(cs.transitionDuration) > 0.01 || (cs.animationName !== "none" && seconds(cs.animationDuration) > 0.01);
        })
        .map((el) => el.className || el.tagName);
    });
    const counted = await page.evaluate(() => document.querySelectorAll("*").length);
    expect(counted).toBeGreaterThan(100);
    expect(moving).toEqual([]);
  }, 60_000);
});
