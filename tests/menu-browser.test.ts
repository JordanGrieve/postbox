/*
  ── THE PAGE STAYS PUT BEHIND THE OPEN MENU (2 Jan 2027) ──
  Jordan, on an iPhone: "I can scroll behind the burger menu". The menu locked
  the page's own scroller and nothing else, and the DOCUMENT had grown too:
  text hidden for screen readers is position: absolute, and with no positioned
  ancestor it escapes the scroller and stretches the document under it. Some
  screens could be dragged 1,800px up, menu and all.

  Three things hold it now, and each is asked about on its own here, because
  any one of them hides the others being gone:
    - a scroller contains its own hidden text (.pb-scroll, globals.css);
    - the document is locked while the menu is open (globals.css);
    - a swipe that would not scroll the menu is cancelled (lib/hold-page-still.ts),
      which is what an iPhone needs: Safari there does not keep to the lock.

  tests/skeletons-browser.test.tsx asks the first of every signed-in screen.
*/
import type { Browser, Page } from "puppeteer-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { launchChrome, newPage, serveHarness, type Served } from "./browser/harness";

const PHONE = { width: 375, height: 812, hasTouch: true, isMobile: true };
const TABLET = { width: 1024, height: 768, hasTouch: true, isMobile: true };
/** Too short for the whole menu, which then scrolls by itself. */
const SHORT = { ...PHONE, height: 420 };

let served: Served | undefined;
let browser: Browser | undefined;
const pages: Page[] = [];

beforeAll(async () => {
  served = await serveHarness("menu");
  browser = await launchChrome();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await served?.close();
}, 60_000);
afterEach(async () => {
  await Promise.all(pages.splice(0).map((p) => p.close()));
});

async function open(viewport: Parameters<Page["setViewport"]>[0], query = ""): Promise<Page> {
  const page = await newPage(browser!);
  pages.push(page);
  await page.setViewport(viewport);
  await page.goto(`${served!.url}?at=/settings&${query}`, { waitUntil: "load" });
  await page.waitForSelector("h1");
  return page;
}

/** Every transition finished, and two frames for a scroll to land. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null)));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });

async function openMenu(page: Page) {
  await page.tap(".pbm-burger");
  await page.waitForSelector('.pb-sidebar[data-open="true"]');
  await settled(page);
}

/** How far down each of the three things that could scroll has gone. */
const scrolled = (page: Page) =>
  page.evaluate(() => ({
    document: Math.round(document.scrollingElement!.scrollTop),
    page: Math.round(document.querySelector(".pbm-page")!.scrollTop),
    menu: Math.round(document.querySelector(".pb-sidebar")!.scrollTop),
  }));

/** A finger drawn up the screen at `x`. Returns how many of its moves the page cancelled. */
async function swipeUp(page: Page, x: number, from: number): Promise<{ moves: number; cancelled: number }> {
  await page.evaluate(() => {
    const seen = { moves: 0, cancelled: 0 };
    Object.assign(window, { seen });
    window.addEventListener("touchmove", (e) => {
      seen.moves++;
      if (e.defaultPrevented) seen.cancelled++;
    });
  });
  await page.touchscreen.touchStart(x, from);
  for (let up = 40; up <= 240; up += 40) await page.touchscreen.touchMove(x, from - up);
  await page.touchscreen.touchEnd();
  await settled(page);
  return page.evaluate(() => (window as unknown as { seen: { moves: number; cancelled: number } }).seen);
}

const STILL = { document: 0, page: 0, menu: 0 };

it("the document is the height of the screen, whatever hidden text the page holds", async () => {
  const page = await open(PHONE);
  const heights = await page.evaluate(() => ({
    hidden: document.querySelectorAll(".pbm-page .stg-sr-only").length,
    page: document.querySelector(".pbm-page")!.scrollHeight,
    document: document.documentElement.scrollHeight,
  }));
  expect(heights.hidden).toBe(60);
  expect(heights.page, "the page fits, so this proves nothing").toBeGreaterThan(PHONE.height * 1.5);
  expect(heights.document).toBe(PHONE.height);
});

for (const [name, viewport] of [
  ["a phone", PHONE],
  ["a tablet", TABLET],
] as const) {
  describe(`on ${name}`, () => {
    // The finger on the menu, and on the dimmed page beside it.
    const PLACES = [
      ["the menu", 120],
      ["the dimmed page", viewport.width - 20],
    ] as const;

    it("the same swipes do move the page while the menu is shut", async () => {
      for (const [, x] of PLACES) {
        const page = await open(viewport);
        await swipeUp(page, x, 600);
        expect((await scrolled(page)).page).toBeGreaterThan(100);
      }
    });

    for (const [where, x] of PLACES) {
      it(`a swipe on ${where} moves nothing, and is cancelled`, async () => {
        const page = await open(viewport);
        await openMenu(page);
        const { moves, cancelled } = await swipeUp(page, x, 600);
        expect(await scrolled(page)).toEqual(STILL);
        expect(moves).toBeGreaterThan(0);
        expect(cancelled).toBe(moves);
      });

      it(`a wheel or trackpad over ${where} moves nothing, even if the document has grown`, async () => {
        const page = await open(viewport, "tall");
        await page.mouse.move(x, 400);
        await page.evaluate(() => document.scrollingElement!.scrollTo(0, 50));
        expect((await scrolled(page)).document, "the document cannot scroll, so this proves nothing").toBe(50);
        await page.evaluate(() => document.scrollingElement!.scrollTo(0, 0));
        await openMenu(page);
        await page.mouse.move(x, 400);
        await page.mouse.wheel({ deltaY: 300 });
        await settled(page);
        expect(await scrolled(page)).toEqual(STILL);
      });
    }
  });
}

it("a menu too long for the screen still scrolls, and takes nothing with it at its end", async () => {
  const page = await open(SHORT, "tall");
  await openMenu(page);
  const room = await page.$eval(".pb-sidebar", (el) => el.scrollHeight - el.clientHeight);
  expect(room, "the menu fits, so this proves nothing").toBeGreaterThan(100);
  const first = await swipeUp(page, 120, 400);
  expect(first.cancelled).toBeLessThan(first.moves);
  expect((await scrolled(page)).menu).toBeGreaterThan(100);

  await page.$eval(".pb-sidebar", (el) => el.scrollTo(0, el.scrollHeight));
  const atEnd = await scrolled(page);
  await swipeUp(page, 120, 400);
  expect(await scrolled(page)).toEqual({ document: 0, page: 0, menu: atEnd.menu });
});

it("the page scrolls again once the menu is shut", async () => {
  const page = await open(PHONE);
  await openMenu(page);
  // Beside the menu, which covers the middle of it.
  await page.touchscreen.tap(PHONE.width - 20, 400);
  await page.waitForSelector('.pb-sidebar[data-open="false"]');
  await settled(page);
  await swipeUp(page, 200, 600);
  expect((await scrolled(page)).page).toBeGreaterThan(100);
});
