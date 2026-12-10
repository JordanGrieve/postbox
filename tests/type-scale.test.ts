import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { SCALES, filesUnder, readSource, resolveScales, stylesheets } from "./css-source";

/**
 * Text must be sized in rem, everywhere.
 *
 * ── WHAT WENT WRONG ──
 * Every font-size in this product was a hard px value: 374 of them across 20
 * stylesheets, plus 19 more as inline React style objects. px ignores the
 * root, so a reader who sets their browser's font size to "Very large" got
 * NOTHING — measured on 7 Sep 2026 by doubling the root on the live homepage,
 * where `p` stayed at 13px, `span` at 12.5px and the h1 at 38px while the root
 * went 16px -> 32px. The only thing that moved was an `li` that had no
 * font-size of its own to ignore it with.
 *
 * That is not a hard failure of 1.4.4 — full-page zoom still worked, and the
 * criterion is usually read as satisfied by that — but text-only resizing is
 * the setting low-vision readers on desktop actually use, and it did nothing
 * at all here.
 *
 * The conversion preserved every computed value exactly (12.5px is 0.78125rem,
 * a clean binary fraction, so nothing was rounded) and three dense pages were
 * measured before and after to confirm the tallies were byte-identical. The
 * change is invisible at the default setting and total at any other.
 *
 * ── WHY A SOURCE SCAN AND NOT A BROWSER CHECK ──
 * Both exist. __textZoom() in tests/audit-probes.js measures the live result
 * and reports anything that failed to grow, which is the real test. This is
 * the cheap one that runs in CI on every commit and names the file and line,
 * so a px value is caught when it is written rather than at the next sweep.
 *
 * It also catches what the sweep cannot: a rule on a screen no harness renders.
 */

const SKIP_FILES = new Set([
  /*
    Rendered by satori into a PNG for social previews, not by a browser into a
    page. There is no root font-size and no reader setting to honour, and rem
    is meaningless there. Its px values are correct.
  */
  "app/opengraph-image.tsx",
]);

function walk(dir: string, ext: string, found: string[] = []): string[] {
  for (const e of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel, ext, found);
    else if (e.name.endsWith(ext) && !SKIP_FILES.has(rel)) found.push(rel);
  }
  return found;
}

describe("text is sized in rem so a reader can enlarge it", () => {
  it("no stylesheet declares a font-size in px", () => {
    const files = [...walk("app", ".css"), ...walk("components", ".css")];
    // The canary. A scan that found no files would pass while checking nothing.
    expect(files.length, "no stylesheets found").toBeGreaterThan(15);

    const offenders: string[] = [];
    let declarations = 0;

    for (const file of files) {
      const lines = readFileSync(join(process.cwd(), file), "utf8").split("\n");
      lines.forEach((line, i) => {
        // Strip single-line comments so prose about px does not trip this.
        const code = line.replace(/\/\*.*?\*\//g, "");
        const m = /font-size:\s*([^;}]+)/.exec(code);
        if (!m) return;
        declarations++;
        if (/\d\s*px/.test(m[1])) {
          offenders.push(`${file}:${i + 1}  font-size: ${m[1].trim()}`);
        }
      });
    }

    expect(declarations, "no font-size declarations were scanned").toBeGreaterThan(300);
    expect(offenders, "font-size in px — use rem so the root can scale it").toEqual([]);
  });

  it("no component sets an inline font-size in px", () => {
    const files = [...walk("app", ".tsx"), ...walk("components", ".tsx")];
    expect(files.length, "no components found").toBeGreaterThan(20);

    const offenders: string[] = [];
    for (const file of files) {
      const lines = readFileSync(join(process.cwd(), file), "utf8").split("\n");
      lines.forEach((line, i) => {
        /*
          A bare number is the trap, because React silently appends "px":
          `fontSize: 24` and `fontSize: "24px"` are the same thing rendered,
          and the first does not look like a unit at all. Both are caught.
        */
        const m = /fontSize:\s*(\d[\d.]*)\b(?!\s*\/)|fontSize:\s*["'`](\d[\d.]*px)["'`]/.exec(line);
        if (m) offenders.push(`${file}:${i + 1}  ${(m[1] ?? m[2]).trim()}`);
      });
    }

    expect(offenders, "inline fontSize in px — React appends px to a number").toEqual([]);
  });
});

/*
  ── NOTHING UNDER 12px (10 Dec 2026) ──
  Jordan: "ensure no text below 12px on both desktop and mobile". Fifty-two
  rules were 11 or 11.5px. __minText() in tests/audit-probes.js measures the
  same thing on a rendered page; this one also sees screens no harness draws.
*/
const FLOOR_PX = 12;

/**
 * The smallest a CSS font-size can come out at, in px at the default root
 * size. null when it only inherits; NaN when it cannot be told.
 */
function smallest(value: string): number | null {
  const v = resolveScales(value).replace(/!important/, "").trim();
  if (/^(inherit|initial|unset|revert|1em|100%)$/.test(v)) return null;
  const one = /^(\d*\.?\d+)(rem|px)$/.exec(v);
  if (one) return Number(one[1]) * (one[2] === "rem" ? 16 : 1);
  // Never smaller than its first term (clamp) or than its largest fixed one (max).
  const fn = /^(clamp|max)\((.*)\)$/.exec(v);
  if (fn) {
    const terms = fn[2]!.split(",").map((x) => smallest(x.trim()));
    const fixed = terms.filter((x): x is number => x !== null && !Number.isNaN(x));
    if (fn[1] === "clamp") return terms[0] ?? NaN;
    return fixed.length > 0 ? Math.max(...fixed) : NaN;
  }
  // em and % depend on the parent, so they must be wrapped in max(var(--fs-xs), …).
  return NaN;
}

const under = (value: string) => {
  const px = smallest(value);
  return px !== null && !(px >= FLOOR_PX);
};

describe(`no text is under ${FLOOR_PX}px`, () => {
  it("the check itself can tell", () => {
    for (const bad of ["0.6875rem", "11px", "0.9em", "80%", "clamp(0.7rem, 2vw, 1rem)", "max(0.5rem, 0.6em)", "nonsense"]) {
      expect(under(bad), bad).toBe(true);
    }
    for (const ok of ["0.75rem", "12px", "inherit", "var(--fs-xs)", "var(--fs-hero)", "max(var(--fs-xs), 80%)", "1rem !important"]) {
      expect(under(ok), ok).toBe(false);
    }
  });

  it("in the type scale", () => {
    const sizes = [...SCALES].filter(([name]) => name.startsWith("--fs-"));
    expect(sizes.length).toBeGreaterThan(10);
    expect(sizes.filter(([, value]) => under(value))).toEqual([]);
  });

  it("in a stylesheet", () => {
    let seen = 0;
    const offenders: string[] = [];
    for (const file of stylesheets()) {
      postcss.parse(readSource(file)).walkDecls(/^(font-size|font)$/, (d) => {
        // The shorthand: only `font: inherit` is used here, and only it is allowed.
        if (d.prop === "font") {
          if (d.value !== "inherit") offenders.push(`${file}:${d.source?.start?.line}  font: ${d.value}`);
          return;
        }
        seen++;
        if (under(d.value)) offenders.push(`${file}:${d.source?.start?.line}  ${d.value}`);
      });
    }
    expect(seen, "no font sizes were found").toBeGreaterThan(300);
    expect(offenders).toEqual([]);
  });

  it("in a component: inline styles, SVG text, and the size props", () => {
    const files = filesUnder(["app", "components"], [".tsx"]).filter((f) => !SKIP_FILES.has(f));
    expect(files.length).toBeGreaterThan(50);
    let seen = 0;
    const offenders: string[] = [];
    for (const file of files) {
      // Quoted, a bare number (which React makes px), or CSS in a <style>.
      const written = /fontSize\s*[:=]\s*\{?(?:"([^"]*)"|(\d[\d.]*)\b)|font-size:\s*([^;"`]+)/g;
      for (const m of readSource(file).matchAll(written)) {
        const value = m[1] ?? (m[2] ? `${m[2]}px` : m[3]!);
        seen++;
        if (under(value)) offenders.push(`${file}  ${m[0]}`);
      }
    }
    expect(seen, "no inline font sizes were found").toBeGreaterThan(5);
    expect(offenders).toEqual([]);
  });

  it("in the HTML lib/ writes: emails and the form's response pages", () => {
    // px is right in an email, and font-size:0 is how a spacer cell is closed up.
    const files = filesUnder(["lib"], [".ts"]);
    let seen = 0;
    const offenders: string[] = [];
    for (const file of files) {
      const src = readSource(file);
      for (const m of src.matchAll(/font(?:-size)?:([^;"`]*?)(\d*\.?\d+)(px|rem|em|%)/g)) {
        seen++;
        const px = Number(m[2]) * (m[3] === "rem" ? 16 : m[3] === "px" ? 1 : NaN);
        if (!(px >= FLOOR_PX)) offenders.push(`${file}  ${m[0]}`);
      }
      // The body fonts are constants dropped into `font:${…}`.
      for (const m of src.matchAll(/(?:SERIF|SANS)_BODY\s*=\s*["'`][^"'`]*?(\d+(?:\.\d+)?)px/g)) {
        seen++;
        if (Number(m[1]) < FLOOR_PX) offenders.push(`${file}  ${m[0]}`);
      }
    }
    expect(seen, "no email font sizes were found").toBeGreaterThan(15);
    expect(offenders).toEqual([]);
  });
});
