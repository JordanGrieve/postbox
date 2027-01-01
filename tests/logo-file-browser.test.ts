/*
  ── THE LOGO FILE SOMEBODY CHOOSES, IN A REAL BROWSER (1 Jan 2027) ──
  lib/logo-file.ts is a canvas, an SVG parser and a picture decoder, none of
  which happy-dom has. So it runs here in headless Chrome, and what comes back
  is decoded again and looked at.
*/
import type { Browser, Page } from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOGO_PIXELS, readLogoPng } from "../lib/brand-logo";
import { launchChrome, serveHarness, type Served } from "./browser/harness";
import { pngOf } from "./png";

const SVG = "image/svg+xml";
const GOLD = [184, 155, 106, 255];

let served: Served | undefined;
let browser: Browser | undefined;
let page: Page;

beforeAll(async () => {
  served = await serveHarness("logo-file");
  browser = await launchChrome();
  page = await browser.newPage();
  await page.goto(served.url, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.readLogo === "function");
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await served?.close();
}, 60_000);

const choose = (type: string, file: Uint8Array | string) =>
  page.evaluate((f) => window.readLogo(f), { type, base64: Buffer.from(file).toString("base64") });

/** A file that must be read: the PNG made from it is one the upload takes. */
async function read(type: string, file: Uint8Array | string) {
  const logo = await choose(type, file);
  if (!logo.ok) throw new Error(`It was refused: ${logo.error}`);
  const { width, height } = logo;
  expect(readLogoPng(Buffer.from(logo.png, "base64"))).toEqual({ width, height });
  expect(logo.preview).toBe(`data:image/png;base64,${logo.png}`);
  return logo;
}

/** A gold square in the middle of an SVG, see-through round it. */
const svg = (attributes: string, body = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}<rect x="25%" y="25%" width="50%" height="50%" fill="rgb(184,155,106)"/></svg>`;

describe("a logo file, made ready for an email", () => {
  it("shrinks a big picture, and keeps its shape and colour", async () => {
    const logo = await read("image/png", pngOf(1800, 450, { rgba: GOLD }));
    expect([logo.width, logo.height]).toEqual([600, 150]);
    expect(logo.middle).toEqual(GOLD);
  });

  it("leaves a small picture the size it is", async () => {
    const logo = await read("image/png", pngOf(90, 30, { rgba: GOLD }));
    expect([logo.width, logo.height]).toEqual([90, 30]);
  });

  it("keeps a see-through background see-through", async () => {
    expect((await read("image/png", pngOf(90, 30, { rgba: [0, 0, 0, 0] }))).corner[3]).toBe(0);
    expect((await read(SVG, svg('viewBox="0 0 40 20"'))).corner[3]).toBe(0);
  });

  it.each([
    ["a shape and no size", 'viewBox="0 0 40 20"'],
    ["a size and no shape", 'width="40" height="20"'],
    ["a small size", 'viewBox="0 0 400 200" width="40" height="20"'],
    ["a size in per cent", 'viewBox="0,0,40,20" width="100%" height="100%"'],
  ])("draws an SVG with %s as big as a logo gets", async (_, attributes) => {
    const logo = await read(SVG, svg(attributes));
    expect([logo.width, logo.height]).toEqual([432, LOGO_PIXELS.height]);
    expect(logo.middle).toEqual(GOLD);
  });

  it.each(["", 'viewBox="0 0 0 0"'])("scales what is drawn in an SVG with a size and no shape (%s)", async (box) => {
    // Drawn in the SVG's own units. Left alone, it would fill one corner.
    const logo = await read(
      SVG,
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" ${box}><rect x="10" y="5" width="20" height="10" fill="rgb(184,155,106)"/></svg>`,
    );
    expect([logo.width, logo.height]).toEqual([432, LOGO_PIXELS.height]);
    expect(logo.middle).toEqual(GOLD);
  });

  it("runs nothing that is inside an SVG", async () => {
    await read(SVG, svg('viewBox="0 0 40 20" onload="window.ran = 1"', "<script>window.ran = 1</script>"));
    expect(await page.evaluate(() => "ran" in window)).toBe(false);
  });

  it.each([
    ["a file that is not a picture", "image/png", "not a picture"],
    ["a broken SVG", SVG, "<svg"],
    ["some other XML", SVG, "<note>hello</note>"],
    ["an SVG with no size at all", SVG, svg("")],
  ])("refuses %s, and says what to try", async (_, type, file) => {
    expect(await choose(type, file)).toEqual({
      ok: false,
      error: "That file couldn’t be read as a picture. Try a PNG or a JPG.",
    });
  });
});
