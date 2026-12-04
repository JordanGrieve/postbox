import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

/**
 * No element's look depends on which stylesheet the browser loaded last.
 *
 * ── WHY THIS EXISTS (4 Dec 2026) ──
 * The welcome email's "Postal address missing" box carries
 * `stg-identity-warn` (app/settings.css) and `nw-warn` (app/newsletter.css),
 * and both one-class rules set its margin. Equal specificity, so the sheet
 * loaded LAST wins, and that is not fixed: /newsletters loads only
 * newsletter.css, so arriving from there the browser added settings.css
 * second and the box sat against the switch with no gap. Opened directly,
 * the page's own import order put newsletter.css second and it looked right,
 * which is what every harness and review saw. It showed on Jordan's phone.
 *
 * The same scan found six more. The guide pages' titles were always the
 * homepage's size, not their own: each guide route imports GuidePage (and
 * with it guide.css) before home.css, so the build put home.css second.
 *
 * So: when an element carries two classes that one-class rules in DIFFERENT
 * stylesheets both style, they must not set the same property. The rule
 * that is meant to win names both classes (`.stg-error.psb-imp-error`), or
 * its place (`.nw-head .nw-warn`), and wins in any order.
 *
 * app/globals.css is left out: the root layout loads it first on every page,
 * so a page's stylesheet always comes after it.
 */

const ROOT = process.cwd();

function walk(dir: string, ext: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name.startsWith(".")) return [];
      return walk(join(dir, e.name), ext);
    }
    return e.name.endsWith(ext) ? [join(dir, e.name)] : [];
  });
}

const posix = (p: string) => p.split(sep).join("/");

/** A shorthand sets every longhand under it, so it ties with each of them. */
const SIDES = ["top", "right", "bottom", "left"];
const LONGHANDS: Record<string, string[]> = {
  margin: SIDES.map((s) => `margin-${s}`),
  padding: SIDES.map((s) => `padding-${s}`),
  inset: SIDES,
  "margin-inline": ["margin-left", "margin-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  "padding-inline": ["padding-left", "padding-right"],
  "padding-block": ["padding-top", "padding-bottom"],
  border: SIDES.flatMap((s) => ["width", "style", "color"].map((p) => `border-${s}-${p}`)),
  ...Object.fromEntries(SIDES.map((s) => [`border-${s}`, ["width", "style", "color"].map((p) => `border-${s}-${p}`)])),
  ...Object.fromEntries(["width", "style", "color"].map((p) => [`border-${p}`, SIDES.map((s) => `border-${s}-${p}`)])),
  font: ["font-size", "line-height", "font-weight", "font-family", "font-style"],
  background: ["background-color", "background-image", "background-position", "background-size", "background-repeat"],
  gap: ["row-gap", "column-gap"],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  overflow: ["overflow-x", "overflow-y"],
  outline: ["outline-width", "outline-style", "outline-color"],
};
const longhands = (prop: string) => LONGHANDS[prop] ?? [prop];

type Styled = Map<string, Map<string, Set<string>>>;

/** class -> stylesheet -> longhands set by a rule whose selector is that class alone. */
function oneClassRules(sheets: string[]): Styled {
  const byClass: Styled = new Map();
  for (const file of sheets) {
    const sheet = posix(file);
    postcss.parse(readFileSync(join(ROOT, file), "utf8"), { from: file }).walkRules((rule) => {
      for (const selector of rule.selectors) {
        const m = /^\.([\w-]+)$/.exec(selector.trim());
        if (!m) continue;
        const name = m[1]!;
        const sheetsFor = byClass.get(name) ?? new Map<string, Set<string>>();
        const props = sheetsFor.get(sheet) ?? new Set<string>();
        rule.walkDecls((d) => longhands(d.prop).forEach((p) => props.add(p)));
        sheetsFor.set(sheet, props);
        byClass.set(name, sheetsFor);
      }
    });
  }
  return byClass;
}

type Tagged = { file: string; classes: string[] };

/** Every class list written in className, with any `${…}` taken out. */
function elements(components: string[]): Tagged[] {
  return components.flatMap((file) =>
    [...readFileSync(join(ROOT, file), "utf8").matchAll(/className=\{?\s*["'`]([^"'`]+)["'`]/g)].map((m) => ({
      file: posix(file),
      classes: m[1]!.replace(/\$\{[^}]*\}/g, " ").split(/\s+/).filter(Boolean),
    })),
  );
}

type Pair = { file: string; a: string; sheetA: string; b: string; sheetB: string; both: string[] };

/** Each pair of classes on one element styled by one-class rules in two different sheets. */
function crossSheetPairs(byClass: Styled, found: Tagged[]): Pair[] {
  const pairs: Pair[] = [];
  for (const { file, classes } of found) {
    const styled = classes.filter((c) => byClass.has(c));
    for (let i = 0; i < styled.length; i++) {
      for (let j = i + 1; j < styled.length; j++) {
        const [a, b] = [styled[i]!, styled[j]!];
        for (const [sheetA, propsA] of byClass.get(a)!) {
          for (const [sheetB, propsB] of byClass.get(b)!) {
            if (sheetA === sheetB) continue;
            pairs.push({ file, a, sheetA, b, sheetB, both: [...propsA].filter((p) => propsB.has(p)) });
          }
        }
      }
    }
  }
  return pairs;
}

describe("no element's look depends on which stylesheet loaded last", () => {
  const sheets = [...walk("app", ".css"), ...walk("components", ".css")].filter((f) => posix(f) !== "app/globals.css");
  const components = [...walk("app", ".tsx"), ...walk("components", ".tsx")];
  const byClass = oneClassRules(sheets);
  const pairs = crossSheetPairs(byClass, elements(components));

  it("found the stylesheets, the components and the elements that mix them", () => {
    // A guard as wide as its input: a scan that read nothing would pass.
    expect(sheets.length).toBeGreaterThanOrEqual(15);
    expect(sheets.map(posix)).toEqual(
      expect.arrayContaining(["app/settings.css", "app/newsletter.css", "components/marketing/guide.css"]),
    );
    expect(components.length).toBeGreaterThanOrEqual(100);
    expect(byClass.size).toBeGreaterThanOrEqual(500);
    // Pairs the fixes left in view: each still meets on one element, with
    // one-class rules on both sides that now set different properties (the
    // file input's min-height, the titles' max-width). The tied properties
    // moved to rules naming both classes, which this scan does not count.
    expect(pairs.map((p) => `${p.a} ${p.b}`)).toEqual(
      expect.arrayContaining(["stg-input psb-imp-file", "home-h2 prc-title", "home-h2 gd-title"]),
    );
  });

  it("finds a tie when one is written, and only then", () => {
    // The comparison on rules made up here, so a clean result below cannot
    // mean the comparison itself stopped working.
    const rules: Styled = new Map([
      ["shared", new Map([["a.css", new Set(longhands("margin"))]])],
      ["local", new Map([["b.css", new Set(longhands("margin-top"))]])],
      ["apart", new Map([["b.css", new Set(longhands("max-width"))]])],
      ["same-sheet", new Map([["a.css", new Set(longhands("margin-top"))]])],
    ]);
    const tied = (classes: string[]) => crossSheetPairs(rules, [{ file: "x.tsx", classes }]).flatMap((p) => p.both);
    expect(tied(["shared", "local"])).toEqual(["margin-top"]);
    expect(tied(["shared", "apart"])).toEqual([]);
    expect(tied(["shared", "same-sheet"])).toEqual([]);
  });

  it("has no two one-class rules from different sheets setting the same property on one element", () => {
    const ties = pairs
      .filter((p) => p.both.length > 0)
      .map((p) => `${p.file}: .${p.a} (${p.sheetA}) and .${p.b} (${p.sheetB}) both set ${p.both.join(", ")}`);
    expect([...new Set(ties)]).toEqual([]);
  });
});
