import { describe, expect, it } from "vitest";
import type { BrandLogo } from "@/db/schema";
import {
  LOGO_BOX,
  LOGO_BYTES_MAX,
  LOGO_PIXELS,
  emailLogos,
  fitWithin,
  isLogoGround,
  logoKeyFromFile,
  readLogoPng,
  readsOnEveryPaper,
} from "@/lib/brand-logo";
import { pngOf } from "./png";

const KEY = "0123456789abcdef0123456789abcdef";
const APP = "https://postbox.test";

describe("how big a logo is drawn", () => {
  it("fits a wide one to the width and a tall one to the height", () => {
    expect(fitWithin({ width: 648, height: 198 }, LOGO_BOX)).toEqual({ width: 216, height: 66 });
    expect(fitWithin({ width: 264, height: 264 }, LOGO_BOX)).toEqual({ width: 88, height: 88 });
  });

  it("never blows a small picture up, but does an SVG", () => {
    const small = { width: 40, height: 20 };
    expect(fitWithin(small, LOGO_BOX)).toEqual(small);
    expect(fitWithin(small, LOGO_PIXELS, { grow: true })).toEqual({ width: 528, height: 264 });
  });

  it("keeps a hairline at least a pixel high", () => {
    expect(fitWithin({ width: 9000, height: 3 }, LOGO_BOX)).toEqual({ width: 216, height: 1 });
  });
});

describe("whether a logo can go without its background", () => {
  const GOLD = [184, 155, 106, 255];
  const BROWN = [43, 26, 12, 255];
  /** So many pixels of each colour. */
  const pixels = (...runs: [count: number, rgba: number[]][]) =>
    runs.flatMap(([count, rgba]) => Array.from({ length: count }, () => rgba)).flat();

  it.each([
    ["gold", GOLD, true],
    ["a mid red", [200, 30, 40, 255], true],
    ["dark brown, lost on black", BROWN, false],
    ["black", [0, 0, 0, 255], false],
    ["white", [255, 255, 255, 255], false],
    ["pale yellow, lost on white", [250, 240, 160, 255], false],
  ])("%s", (_, rgba, reads) => {
    expect(readsOnEveryPaper(pixels([100, rgba]))).toBe(reads);
  });

  it("only if all of it can: a gold sign with a dark name cannot", () => {
    expect(readsOnEveryPaper(pixels([70, GOLD], [30, BROWN]))).toBe(false);
    expect(readsOnEveryPaper(pixels([970, GOLD], [30, BROWN]))).toBe(false);
    expect(readsOnEveryPaper(pixels([990, GOLD], [10, BROWN])), "a speck").toBe(true);
  });

  it("looks at the ink, not at what is see-through round it", () => {
    expect(readsOnEveryPaper(pixels([500, [0, 0, 0, 0]], [100, GOLD]))).toBe(true);
    expect(readsOnEveryPaper(pixels([990, [184, 155, 106, 0]], [10, BROWN]))).toBe(false);
  });

  it("goes by the colour of faint ink: a soft gold edge can, a name in faint black cannot", () => {
    expect(readsOnEveryPaper(pixels([100, GOLD], [90, [184, 155, 106, 60]]))).toBe(true);
    expect(readsOnEveryPaper(pixels([100, GOLD], [90, [0, 0, 0, 115]]))).toBe(false);
    expect(readsOnEveryPaper(pixels([100, GOLD], [90, [0, 0, 0, 10]])), "too faint to have a colour").toBe(true);
  });

  it("not if there is nothing in it", () => {
    expect(readsOnEveryPaper(pixels([100, [0, 0, 0, 0]]))).toBe(false);
  });
});

describe("the stored logos, ready to show", () => {
  const stored = { key: KEY, width: 648, height: 198 } satisfies BrandLogo;
  const shown = { url: `${APP}/logo/${KEY}.png`, width: 216, height: 66 };

  it("gives each its address and the size it is drawn at", () => {
    expect(emailLogos({ light: stored, dark: stored }, APP)).toEqual({ light: shown, dark: shown });
  });

  it("gives the only one alone", () => {
    expect(emailLogos({ dark: stored }, APP)).toEqual({ dark: shown });
  });

  it("is null when there are none", () => {
    expect(emailLogos(null, APP)).toBeNull();
    expect(emailLogos({}, APP)).toBeNull();
  });

  it("leaves out a stored value that is not a logo", () => {
    expect(emailLogos({ light: { ...stored, key: '"><script>' }, dark: stored }, APP)).toEqual({ dark: shown });
    expect(emailLogos({ light: { ...stored, width: 0 } }, APP)).toBeNull();
    expect(emailLogos({ light: { ...stored, height: Number.NaN } }, APP)).toBeNull();
  });
});

describe("what a request can ask for", () => {
  it("takes the key out of a file name, and nothing else", () => {
    expect(logoKeyFromFile(`${KEY}.png`)).toBe(KEY);
    for (const file of [KEY, `${KEY}.jpg`, `${KEY.toUpperCase()}.png`, `${KEY}0.png`, "../secret.png", ".png"]) {
      expect(logoKeyFromFile(file), file).toBeNull();
    }
  });

  it("knows the two kinds of background", () => {
    expect(["light", "dark"].every(isLogoGround)).toBe(true);
    expect([null, "", "either", "Light", "toString"].some(isLogoGround)).toBe(false);
  });
});

describe("an uploaded picture", () => {
  it("is a PNG, and says its size", () => {
    expect(readLogoPng(pngOf(648, 264))).toEqual({ width: 648, height: 264 });
  });

  it("reads one that starts part of the way into its buffer", () => {
    const png = pngOf(30, 20);
    const padded = new Uint8Array(png.length + 7);
    padded.set(png, 7);
    expect(readLogoPng(padded.subarray(7))).toEqual({ width: 30, height: 20 });
  });

  it("is refused when it is bigger than the browser would have made it", () => {
    expect(readLogoPng(pngOf(649, 10))).toBeNull();
    expect(readLogoPng(pngOf(10, 265))).toBeNull();
    const heavy = pngOf(648, 264, { padding: LOGO_BYTES_MAX });
    expect(heavy.length).toBeGreaterThan(LOGO_BYTES_MAX);
    expect(readLogoPng(heavy)).toBeNull();
  });

  it("is refused when it is not a whole PNG", () => {
    const png = pngOf(30, 20);
    const text = (s: string) => new TextEncoder().encode(s.padEnd(80));
    expect(readLogoPng(png.subarray(0, png.length - 1)), "cut short").toBeNull();
    expect(readLogoPng(new Uint8Array())).toBeNull();
    expect(readLogoPng(text("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"))).toBeNull();
    expect(readLogoPng(text("<script>alert(1)</script>"))).toBeNull();
    for (const [at, what] of [[0, "it does not start as one"], [12, "its first chunk is not the header"]] as const) {
      const spoilt = png.slice();
      spoilt[at] = 0x58;
      expect(readLogoPng(spoilt), what).toBeNull();
    }
  });
});
