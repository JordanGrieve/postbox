/*
  ── THE BOTTOM SHEETS, WITH A THUMB, IN A REAL BROWSER (10 Dec 2026) ──
  Four things Jordan saw on his iPhone that no test could have: a focus ring
  drawn through a sheet's title, a cross that scrolled out of reach, the page
  showing under a sheet pulled up, and the impersonation pill on top of the
  open menu. All four are layout, focus or painting, which happy-dom has none
  of. This presses, drags and reads the pixels in headless Chrome.
*/
import type { Browser, Page } from "puppeteer-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { launchChrome, newPage, serveHarness, type Served } from "./browser/harness";

const PHONE = { width: 375, height: 812, hasTouch: true, isMobile: true };

let served: Served | undefined;
let browser: Browser | undefined;
const pages: Page[] = [];

beforeAll(async () => {
  served = await serveHarness("sheets");
  browser = await launchChrome();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await served?.close();
}, 60_000);
afterEach(async () => {
  await Promise.all(pages.splice(0).map((p) => p.close()));
});

async function open(query = "", viewport: Parameters<Page["setViewport"]>[0] = PHONE, theme = "light"): Promise<Page> {
  const page = await newPage(browser!);
  pages.push(page);
  await page.setViewport(viewport);
  await page.goto(`${served!.url}?theme=${theme}&${query}`, { waitUntil: "load" });
  await page.waitForSelector("h1");
  return page;
}

/** Every animation and transition on the page, finished. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null)));
  });

const OPENER = "main button";

async function tapOpen(page: Page) {
  await page.tap(OPENER);
  await page.waitForSelector("dialog[open]");
  await settled(page);
}

const box = (page: Page, selector: string) =>
  page.$eval(selector, (el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

/** What is drawn at a point, as [r, g, b]. */
async function pixel(page: Page, x: number, y: number): Promise<number[]> {
  const png = await page.screenshot({ encoding: "base64", clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, png);
}

const focus = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement!;
    const own = getComputedStyle(el);
    const bar = getComputedStyle(el, "::before");
    return { className: el.className, ring: own.outlineStyle, bar: `${bar.outlineWidth} ${bar.outlineStyle}` };
  });

describe("the shared modal as a sheet", () => {
  it("opened with a thumb: focus is on the heading, and no ring is drawn on the sheet", async () => {
    const page = await open();
    await tapOpen(page);
    expect(await focus(page)).toMatchObject({ className: "pb-modal-title", ring: "none" });
  });

  it("opened with a key: focus is on the cross, with a ring; the grip's ring is round its bar", async () => {
    const page = await open();
    await page.focus(OPENER);
    await page.keyboard.press("Tab");
    await page.keyboard.down("Shift");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Shift");
    await page.focus(OPENER);
    await page.keyboard.press("Enter");
    await page.waitForSelector("dialog[open]");
    await settled(page);
    expect(await focus(page)).toMatchObject({ className: "pb-modal-close", ring: "solid" });
    await page.keyboard.down("Shift");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Shift");
    expect(await focus(page)).toEqual({ className: "pb-sheet-grip", ring: "none", bar: "2px solid" });
  });

  for (const viewport of [PHONE, { width: 1280, height: 900 }]) {
    it(`the heading and cross stay put while the body scrolls, at ${viewport.width}px`, async () => {
      const page = await open("", viewport);
      await page.click(OPENER);
      await page.waitForSelector("dialog[open]");
      await settled(page);
      const before = await box(page, ".pb-modal-close");
      const scrolled = await page.$eval(".pb-modal-inner", (el) => {
        el.scrollTop = 300;
        return el.scrollTop;
      });
      expect(scrolled).toBe(300);
      const after = await box(page, ".pb-modal-close");
      expect(after).toEqual(before);
      const hit = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest(".pb-modal-close") !== null,
        after,
      );
      expect(hit, "the cross is covered").toBe(true);
      const dialog = await box(page, "dialog[open]");
      expect(dialog.bottom).toBeLessThanOrEqual(viewport.height);
      expect((await box(page, ".pb-modal-inner")).bottom).toBeLessThanOrEqual(dialog.bottom);
    });
  }

  it("drags shut from the heading, at any scroll, and not from a scrolled body", async () => {
    const page = await open();
    await tapOpen(page);
    await page.$eval(".pb-modal-inner", (el) => {
      el.scrollTop = 300;
    });
    const body = await box(page, ".pb-modal-inner");
    await page.touchscreen.touchStart(150, body.y);
    await page.touchscreen.touchMove(150, body.y + 200);
    await page.touchscreen.touchEnd();
    expect(await page.$("dialog[open]"), "a scroll closed it").not.toBeNull();

    // That drag scrolled the body back to its top, where any pull closes.
    const scrolled = await page.$eval(".pb-modal-inner", (el) => {
      el.scrollTop = 300;
      return el.scrollTop;
    });
    expect(scrolled).toBe(300);
    const title = await box(page, ".pb-modal-title");
    await page.touchscreen.touchStart(150, title.y);
    await page.touchscreen.touchMove(150, title.y + 200);
    await page.touchscreen.touchEnd();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"), { timeout: 2000 });
  });

  // What an iPhone needs to hold the page still (lib/hold-page-still.ts).
  it("cancels a swipe on the dimmed page, and lets one through that scrolls its body", async () => {
    const page = await open();
    await tapOpen(page);
    const swipeUp = async (y: number) => {
      await page.evaluate(() => {
        const seen: boolean[] = [];
        Object.assign(window, { seen });
        window.addEventListener("touchmove", (e) => seen.push(e.defaultPrevented), { once: true });
      });
      await page.touchscreen.touchStart(150, y);
      await page.touchscreen.touchMove(150, y - 40);
      await page.touchscreen.touchEnd();
      return page.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
    };
    const dialog = await box(page, "dialog[open]");
    expect(dialog.top).toBeGreaterThan(60);
    expect(await swipeUp(dialog.top - 10)).toEqual([true]);
    expect(await swipeUp((await box(page, ".pb-modal-inner")).y)).toEqual([false]);
  });
});

describe("the contact sheet", () => {
  it("keeps its grip, heading and cross while it scrolls, and drags shut from the heading", async () => {
    // Short, so there is something to scroll.
    const page = await open("show=rail", { ...PHONE, height: 340 });
    await settled(page);
    const grip = await box(page, ".pbm-rail-grip");
    expect(grip.bottom - grip.top).toBeGreaterThanOrEqual(44);
    const before = await box(page, ".pbm-rail-close");
    const scrolled = await page.$eval(".pbm-rail", (el) => {
      el.scrollTop = 60;
      return el.scrollTop;
    });
    expect(scrolled).toBe(60);
    expect(await box(page, ".pbm-rail-grip")).toEqual(grip);
    const cross = await box(page, ".pbm-rail-close");
    expect(cross).toEqual(before);
    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest(".pbm-rail-close") != null,
      cross,
    );
    expect(hit, "the cross is covered").toBe(true);

    const title = await box(page, ".pbm-rail-title");
    await page.touchscreen.touchStart(150, title.y);
    await page.touchscreen.touchMove(150, title.y + 150);
    await page.touchscreen.touchEnd();
    await page.waitForFunction(
      () => document.querySelector(".pbm-rail")?.getAttribute("data-rail") === "closed",
      { timeout: 2000 },
    );
  });
});

describe("a sheet pulled up past its stop", () => {
  for (const theme of ["light", "dark"]) {
    it(`the modal's ground reaches the bottom of the screen (${theme})`, async () => {
      const page = await open("", PHONE, theme);
      await tapOpen(page);
      const grip = await box(page, ".pb-sheet-grip");
      await page.touchscreen.touchStart(grip.x, grip.y);
      await page.touchscreen.touchMove(grip.x, grip.y - 300);
      await settled(page);
      const dialog = await box(page, "dialog[open]");
      // Really lifted, or the pixels below prove nothing.
      expect(dialog.bottom).toBe(PHONE.height - 28);
      const ground = await pixel(page, 10, Math.round(dialog.top) + 60);
      for (const up of [2, 14, 27, 29]) {
        expect(await pixel(page, 10, PHONE.height - up), `${up}px from the bottom`).toEqual(ground);
      }
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(PHONE.height);
    });

    it(`the contact sheet's does too (${theme})`, async () => {
      const page = await open("show=rail", PHONE, theme);
      await settled(page);
      const grip = await box(page, ".pbm-rail-grip");
      await page.touchscreen.touchStart(grip.x, grip.y);
      await page.touchscreen.touchMove(grip.x, grip.y - 300);
      await settled(page);
      const rail = await box(page, ".pbm-rail");
      expect(rail.top).toBeCloseTo(PHONE.height * 0.15 - 28, 1);
      const ground = await pixel(page, 10, Math.round(rail.top) + 60);
      for (const up of [2, 14, 27, 29]) {
        expect(await pixel(page, 10, PHONE.height - up), `${up}px from the bottom`).toEqual(ground);
      }
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(PHONE.height);
    });
  }
});

/*
  Jordan's iPhone, 26 Dec 2026: the trial banner lay over the burger, and the
  pill over the customer's name.
*/
describe("the bars at the top of a small screen do not cover each other", () => {
  /** Selectors, of those given, that something else is drawn over (or that are missing). */
  const covered = (page: Page, selectors: string[]) =>
    page.evaluate(
      (all) =>
        all.filter((selector) => {
          const el = document.querySelector(selector);
          if (!el) return true;
          const r = el.getBoundingClientRect();
          return [r.left + 2, r.left + r.width / 2, r.right - 2].some((x) => {
            const hit = document.elementFromPoint(x, r.top + r.height / 2);
            return !hit || !el.contains(hit);
          });
        }),
      selectors,
    );

  const shot = async (page: Page, name: string) => {
    if (process.env.BARS_SHOT_OUT) {
      await page.screenshot({ path: `${process.env.BARS_SHOT_OUT}/${name}.png` });
    }
  };

  for (const theme of ["light", "dark"]) {
    for (const width of [320, 390, 768, 1024]) {
      it(`the top bar starts under the trial banner, at ${width}px (${theme})`, async () => {
        const page = await open("show=list", { ...PHONE, width }, theme);
        await settled(page);
        const banner = await box(page, ".pbt-slot");
        expect((await box(page, ".pbm-topbar")).top).toBeCloseTo(banner.bottom, 0);
        await shot(page, `list-${width}-${theme}`);
        expect(await covered(page, [".pbm-burger", ".pbi-stop", ".pbi-summary"])).toEqual([]);
      });
    }

    for (const width of [320, 390, 768]) {
      it(`a conversation's header is clear of the pill, at ${width}px (${theme})`, async () => {
        const page = await open("show=thread", { ...PHONE, width }, theme);
        await settled(page);
        await shot(page, `thread-${width}-${theme}`);
        expect(
          await covered(page, [
            ".pbm-back",
            ".pbm-thread-name",
            ".pbm-thread-email",
            ".pbm-thread-actions .stg-button",
            ".pbm-thread-actions .pbm-icon-btn",
            ".pbi-stop",
          ]),
        ).toEqual([]);
        const done = await box(page, ".pbm-thread-actions .stg-button");
        const details = await box(page, ".pbm-thread-actions .pbm-icon-btn");
        expect(details.left - done.right).toBeCloseTo(4, 1);
      });
    }
  }

  it("nothing behind the trial banner shows through it", async () => {
    const page = await open("show=list", PHONE, "dark");
    const alpha = await page.$eval(".pbt-slot", (el) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3];
    });
    expect(alpha).toBe(255);
  });
});

describe("the impersonation pill is under whatever covers the page", () => {
  const overPill = async (page: Page) => {
    const pill = await box(page, ".pbi-stop");
    return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className ?? "", pill);
  };

  it("with nothing open, it is on top, over the trial banner", async () => {
    expect(await overPill(await open())).toBe("pbi-stop");
  });

  it("the menu drawer's scrim covers it", async () => {
    const page = await open("show=drawer");
    await settled(page);
    expect(await overPill(page)).toBe("pb-scrim");
  });

  it("the contact sheet's scrim covers it", async () => {
    const page = await open("show=rail");
    await settled(page);
    expect(await overPill(page)).toBe("pbm-rail-scrim");
  });

  it("a modal covers it", async () => {
    const page = await open();
    await tapOpen(page);
    expect(await overPill(page)).toContain("pb-modal");
  });
});
