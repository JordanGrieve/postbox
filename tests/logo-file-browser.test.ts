/*
  ── THE LOGO FILE SOMEBODY CHOOSES, IN A REAL BROWSER (1 Jan 2027) ──
  lib/logo-file.ts is a canvas, an SVG parser and a picture decoder, none of
  which happy-dom has. So it runs here in headless Chrome, and what comes back
  is decoded again and looked at.
*/
import type { Browser, Page } from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LogoGround } from "../db/schema";
import { LOGO_PIXELS, readLogoPng } from "../lib/brand-logo";
import { launchChrome, serveHarness, type Served } from "./browser/harness";
import { pngOf } from "./png";

const SVG = "image/svg+xml";
/** Reads on white and on black, so a logo in it stays see-through. */
const GOLD = [184, 155, 106, 255];
/** Reads on white only. */
const BROWN = [43, 26, 12, 255];
const CLEAR = [0, 0, 0, 0];
const WHITE = [255, 255, 255, 255];
const BLACK = [11, 11, 11, 255];
const UNREADABLE = "That file couldn’t be read as a picture. Try a PNG or a JPG.";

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

const choose = (type: string, file: Uint8Array | string, ground: LogoGround = "light") =>
  page.evaluate((f) => window.readLogo(f), { type, ground, base64: Buffer.from(file).toString("base64") });

/** A file that must be read: the PNG made from it is one the upload takes. */
async function read(type: string, file: Uint8Array | string, ground?: LogoGround) {
  const logo = await choose(type, file, ground);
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
    // 600x150, and the edge round it.
    expect([logo.width, logo.height]).toEqual([648, 198]);
    expect(logo.middle).toEqual(GOLD);
  });

  it("leaves a small picture the size it is", async () => {
    const logo = await read("image/png", pngOf(90, 30, { rgba: GOLD }));
    expect([logo.width, logo.height]).toEqual([138, 78]);
  });

  it.each([
    ["light", WHITE],
    ["dark", BLACK],
  ] as const)("paints the %s background behind one that could be lost, edge and all", async (ground, paper) => {
    const filled = await read("image/png", pngOf(90, 30, { rgba: BROWN }), ground);
    expect(filled.corners).toEqual([paper, paper]);
    expect(filled.middle).toEqual(BROWN);
    const clear = await read("image/png", pngOf(90, 30, { rgba: CLEAR }), ground);
    expect(clear.middle, "it can still be seen through").toEqual(paper);
  });

  it.each(["light", "dark"] as const)("leaves a gold one see-through, for %s backgrounds", async (ground) => {
    const logo = await read(SVG, svg('viewBox="0 0 40 20"'), ground);
    expect(logo.corners).toEqual([CLEAR, CLEAR]);
    expect(logo.middle).toEqual(GOLD);
  });

  it.each([
    ["a shape and no size", 'viewBox="0 0 40 20"'],
    ["a size and no shape", 'width="40" height="20"'],
    ["a small size", 'viewBox="0 0 400 200" width="40" height="20"'],
    ["a size in per cent", 'viewBox="0,0,40,20" width="100%" height="100%"'],
  ])("draws an SVG with %s as big as a logo gets", async (_, attributes) => {
    const logo = await read(SVG, svg(attributes));
    expect([logo.width, logo.height]).toEqual([480, LOGO_PIXELS.height]);
    expect(logo.middle).toEqual(GOLD);
  });

  it.each([
    ["in pixels", 'width="40" height="20"', 1],
    ["in millimetres", 'width="40mm" height="20mm"', 96 / 25.4],
    ["beside an empty shape", 'viewBox="0 0 0 0" width="40" height="20"', 1],
  ])("scales what is drawn in an SVG with only a size, %s", async (_, attributes, unit) => {
    // Drawn in the SVG's own units, so read wrongly it is cropped or shrunk
    // into a corner. Its gold fills the right half and nothing else.
    const half = `<rect x="${20 * unit}" width="${20 * unit}" height="${20 * unit}" fill="rgb(184,155,106)"/>`;
    const logo = await read(SVG, `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${half}</svg>`);
    expect([logo.width, logo.height]).toEqual([480, LOGO_PIXELS.height]);
    expect(logo.quarters).toEqual([CLEAR, GOLD]);
  });

  it("reads an SVG from Illustrator, with its editing data still in it", async () => {
    const editing = '<foreignObject requiredExtensions="http://ns.adobe.com/AdobeIllustrator/10.0/" width="1" height="1"/>';
    const logo = await read(SVG, svg('viewBox="0 0 40 20"', editing));
    expect(logo.middle).toEqual(GOLD);
  });

  it("says so when the browser will not give the picture back", async () => {
    const refused = await page.evaluate(async (f) => {
      const { toBlob } = HTMLCanvasElement.prototype;
      HTMLCanvasElement.prototype.toBlob = () => {
        throw new DOMException("Tainted canvases may not be exported.", "SecurityError");
      };
      try {
        return await window.readLogo(f);
      } finally {
        HTMLCanvasElement.prototype.toBlob = toBlob;
      }
    }, { type: SVG, ground: "light" as const, base64: Buffer.from(svg('viewBox="0 0 40 20"')).toString("base64") });
    expect(refused).toEqual({ ok: false, error: UNREADABLE });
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
    ["an SVG with only a percentage", SVG, svg('width="100%" height="100%"')],
    [
      "an SVG with its name written as a web page, which would be left out",
      SVG,
      svg('viewBox="0 0 40 20"', '<foreignObject width="40" height="20"><p xmlns="http://www.w3.org/1999/xhtml">Name</p></foreignObject>'),
    ],
  ])("refuses %s, and says what to try", async (_, type, file) => {
    expect(await choose(type, file)).toEqual({ ok: false, error: UNREADABLE });
  });
});
