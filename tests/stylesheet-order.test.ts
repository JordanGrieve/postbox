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
 * loaded LAST wins. In production that was settings.css: the page imports
 * the form, which brings newsletter.css in, before its own stylesheets. The
 * browser harness imported them the other way round, so every test and
 * review saw a gap, and the box sat against the switch on Jordan's phone.
 *
 * The same scan found seven more. The guide pages' titles were always the
 * homepage's size, not their own: each guide route imports GuidePage (and
 * with it guide.css) before home.css, so the build put home.css second.
 * Others depended on the way in: a sheet the previous page loaded keeps its
 * place, and the next page's new sheets are added after it.
 *
 * So: when an element carries two classes that one-class rules in DIFFERENT
 * stylesheets both style, they must not set the same property. The rule
 * that is meant to win names both classes (`.stg-error.psb-imp-error`), or
 * its place (`.nw-head .nw-warn`), and wins in any order. A one-class rule
 * here is the class and anything after it that is not another class or a
 * combinator: `.a:hover`, `.a::after` and `.a[aria-disabled]` count, and
 * tie with `.b:hover`, `.b::after` and `.b[aria-disabled]` (since 5 Dec
 * 2026; before that only a bare `.a` was read).
 *
 * What it cannot see: two rules of equal weight on DIFFERENT conditions
 * (`.a:hover` and `.b:focus-visible`, which tie on an element both hovered
 * and focused), so give a state rule the same condition as the rule it
 * answers, or name both classes; a tie between two rules of two classes
 * each, in different sheets, so answer a two-class rule from another sheet
 * with three; and a class name built from a variable (`${prefix}-card`),
 * which reaches it as "-card".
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
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"];
const LONGHANDS: Record<string, string[]> = {
  margin: SIDES.map((s) => `margin-${s}`),
  padding: SIDES.map((s) => `padding-${s}`),
  inset: SIDES,
  "inset-inline": ["left", "right"],
  "inset-block": ["top", "bottom"],
  "margin-inline": ["margin-left", "margin-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  "padding-inline": ["padding-left", "padding-right"],
  "padding-block": ["padding-top", "padding-bottom"],
  // Logical sides as the left-to-right page they are on.
  "margin-inline-start": ["margin-left"],
  "margin-inline-end": ["margin-right"],
  "margin-block-start": ["margin-top"],
  "margin-block-end": ["margin-bottom"],
  "padding-inline-start": ["padding-left"],
  "padding-inline-end": ["padding-right"],
  "padding-block-start": ["padding-top"],
  "padding-block-end": ["padding-bottom"],
  border: SIDES.flatMap((s) => ["width", "style", "color"].map((p) => `border-${s}-${p}`)),
  ...Object.fromEntries(SIDES.map((s) => [`border-${s}`, ["width", "style", "color"].map((p) => `border-${s}-${p}`)])),
  ...Object.fromEntries(["width", "style", "color"].map((p) => [`border-${p}`, SIDES.map((s) => `border-${s}-${p}`)])),
  "border-radius": CORNERS.map((c) => `border-${c}-radius`),
  font: ["font-size", "line-height", "font-weight", "font-family", "font-style"],
  background: [
    "background-color",
    "background-image",
    "background-position",
    "background-size",
    "background-repeat",
    "background-clip",
    "background-origin",
    "background-attachment",
  ],
  gap: ["row-gap", "column-gap"],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  "flex-flow": ["flex-direction", "flex-wrap"],
  "place-items": ["align-items", "justify-items"],
  "place-content": ["align-content", "justify-content"],
  "place-self": ["align-self", "justify-self"],
  "grid-row": ["grid-row-start", "grid-row-end"],
  "grid-column": ["grid-column-start", "grid-column-end"],
  "grid-area": ["grid-row-start", "grid-row-end", "grid-column-start", "grid-column-end"],
  overflow: ["overflow-x", "overflow-y"],
  outline: ["outline-width", "outline-style", "outline-color"],
  "list-style": ["list-style-type", "list-style-position", "list-style-image"],
  "text-decoration": ["text-decoration-line", "text-decoration-color", "text-decoration-style", "text-decoration-thickness"],
  transition: ["transition-property", "transition-duration", "transition-timing-function", "transition-delay"],
  animation: [
    "animation-name",
    "animation-duration",
    "animation-timing-function",
    "animation-delay",
    "animation-iteration-count",
    "animation-direction",
    "animation-fill-mode",
    "animation-play-state",
  ],
};
const longhands = (prop: string) => LONGHANDS[prop] ?? [prop];

/** class -> what follows it in the selector ("" for none) -> stylesheet -> longhands set. */
type Styled = Map<string, Map<string, Map<string, Set<string>>>>;

/**
 * A selector that is ONE class and then only pseudo-classes, pseudo-elements
 * and attributes (`.a`, `.a:hover`, `.a::after`, `.a[aria-disabled="true"]`,
 * `.a:has(> .x:checked)`), split into the class and the rest. Anything with
 * a second class, a type or a combinator outside brackets is not one: those
 * are what a tie is fixed with.
 *
 * ── THE SAME CONDITION TIES TOO (5 Dec 2026) ──
 * This matched a bare `.a` and nothing else, so `.a:hover` in one sheet and
 * `.b:hover` in another, both setting a colour, tied out of sight, and so
 * did two rules for the same element's ::after. Two rules with the same
 * suffix on two classes of one element have the same specificity and apply
 * in the same state, so the later sheet wins exactly as for bare classes.
 */
function oneClass(selector: string): { name: string; rest: string } | null {
  const m = /^\.([\w-]+)/.exec(selector.trim());
  if (!m) return null;
  const rest = selector.trim().slice(m[0].length);
  // Outside brackets, only the words of a pseudo (":hover", "::after"):
  // a dot is a second class, a space or > + ~ a combinator, # an id.
  let depth = 0;
  for (const ch of rest) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && !/[\w:-]/.test(ch)) return null;
  }
  return { name: m[1]!, rest: rest.replace(/\s+/g, " ") };
}

function collect(byClass: Styled, sheet: string, css: string) {
  postcss.parse(css, { from: sheet }).walkRules((rule) => {
    for (const selector of rule.selectors) {
      const one = oneClass(selector);
      if (!one) continue;
      const shapes = byClass.get(one.name) ?? new Map<string, Map<string, Set<string>>>();
      const sheetsFor = shapes.get(one.rest) ?? new Map<string, Set<string>>();
      const props = sheetsFor.get(sheet) ?? new Set<string>();
      rule.walkDecls((d) => longhands(d.prop).forEach((p) => props.add(p)));
      sheetsFor.set(sheet, props);
      shapes.set(one.rest, sheetsFor);
      byClass.set(one.name, shapes);
    }
  });
}

function oneClassRules(sheets: string[]): Styled {
  const byClass: Styled = new Map();
  for (const file of sheets) collect(byClass, posix(file), readFileSync(join(ROOT, file), "utf8"));
  return byClass;
}

/**
 * The string literals in a className expression: quoted strings, the text
 * of a template literal, and the strings inside its `${…}`.
 */
function literals(expr: string): string[] {
  const found: string[] = [];
  const rest = expr.replace(/`([^`]*)`/g, (_whole, body: string) => {
    found.push(body.replace(/\$\{[^}]*\}/g, " "));
    for (const inner of body.matchAll(/\$\{([^}]*)\}/g)) found.push(...literals(inner[1]!));
    return " ";
  });
  for (const q of rest.matchAll(/"([^"]*)"|'([^']*)'/g)) found.push(q[1] ?? q[2] ?? "");
  return found;
}

/**
 * Each element's classes as its source writes them. Both sides of a ternary
 * count as one element's: that can only report a tie that never happens,
 * never hide one that does.
 */
function classesIn(src: string): string[][] {
  const lists: string[][] = [];
  for (const m of src.matchAll(/className=(["'{])/g)) {
    const start = m.index! + "className=".length;
    let end = start;
    if (m[1] === "{") {
      for (let depth = 0; end < src.length; end++) {
        if (src[end] === "{") depth++;
        else if (src[end] === "}" && --depth === 0) break;
      }
    } else {
      end = src.indexOf(m[1]!, start + 1);
    }
    lists.push(literals(src.slice(start, end + 1)).flatMap((s) => s.split(/\s+/)).filter(Boolean));
  }
  return lists;
}

type Tagged = { file: string; classes: string[] };

function elements(components: string[]): Tagged[] {
  return components.flatMap((file) =>
    classesIn(readFileSync(join(ROOT, file), "utf8")).map((classes) => ({ file: posix(file), classes })),
  );
}

type Pair = { file: string; a: string; sheetA: string; b: string; sheetB: string; rest: string; both: string[] };

/**
 * Each pair of classes on one element styled, with the same suffix, by
 * one-class rules in two different sheets.
 */
function crossSheetPairs(byClass: Styled, found: Tagged[]): Pair[] {
  const pairs: Pair[] = [];
  for (const { file, classes } of found) {
    const styled = [...new Set(classes)].filter((c) => byClass.has(c));
    for (let i = 0; i < styled.length; i++) {
      for (let j = i + 1; j < styled.length; j++) {
        const [a, b] = [styled[i]!, styled[j]!];
        for (const [rest, sheetsA] of byClass.get(a)!) {
          const sheetsB = byClass.get(b)!.get(rest);
          if (!sheetsB) continue;
          for (const [sheetA, propsA] of sheetsA) {
            for (const [sheetB, propsB] of sheetsB) {
              if (sheetA === sheetB) continue;
              pairs.push({ file, a, sheetA, b, sheetB, rest, both: [...propsA].filter((p) => propsB.has(p)) });
            }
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

  it("found the stylesheets, their declarations, and the elements that mix them", () => {
    // A guard as wide as its input: a scan that read nothing would pass.
    expect(sheets.length).toBeGreaterThanOrEqual(15);
    expect(sheets.map(posix)).toEqual(
      expect.arrayContaining(["app/settings.css", "app/newsletter.css", "components/marketing/guide.css"]),
    );
    expect(components.length).toBeGreaterThanOrEqual(100);
    expect(byClass.size).toBeGreaterThanOrEqual(500);
    // It read the declarations too, shorthands as their longhands: with
    // empty sets every pair would be found and none would ever tie.
    const props = (cls: string, sheet: string, rest = "") => [...(byClass.get(cls)?.get(rest)?.get(sheet) ?? [])];
    expect(props("stg-identity-warn", "app/settings.css")).toEqual(
      expect.arrayContaining(["margin-top", "padding-left", "border-top-color"]),
    );
    expect(props("home-h2", "app/home.css")).toEqual(expect.arrayContaining(["font-size", "line-height"]));
    // And the rules with a pseudo or an attribute after the class.
    expect(props("nw-chip", "app/newsletter.css", "::after")).toEqual(expect.arrayContaining(["top", "bottom"]));
    expect(props("nw-chip", "app/newsletter.css", ":hover:not(:disabled)")).toEqual(["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"]);
    // Pairs the fixes left in view: each still meets on one element, with
    // one-class rules on both sides that now set different properties. The
    // tied properties moved to rules naming both classes, which this scan
    // does not count. prc-cta sits in a ternary.
    expect(pairs.map((p) => `${p.a} ${p.b}`)).toEqual(
      expect.arrayContaining(["stg-input psb-imp-file", "home-h2 prc-title", "home-h2 gd-title", "home-btn prc-cta"]),
    );
  });

  it("reads className written as a ternary or a template literal", () => {
    expect(classesIn('<a className={open ? "x y" : "z"} />')).toEqual([["x", "y", "z"]]);
    expect(classesIn('<b className={`p ${on ? "q" : ""}`} />')).toEqual([["p", "q"]]);
    expect(classesIn("<c className=\"r s\" /><d className='t' />")).toEqual([["r", "s"], ["t"]]);
  });

  it("finds a tie when one is written, and only then", () => {
    // The comparison on rules made up here, so a clean result below cannot
    // mean the comparison itself stopped working. Parsed from CSS, so the
    // selector reading is tested with it.
    const rules: Styled = new Map();
    collect(rules, "a.css", ".shared { margin: 0 } .same-sheet { margin-top: 4px }");
    collect(rules, "a.css", ".shared:hover { color: red } .shared::after { inset: 0 }");
    collect(rules, "a.css", '.shared[aria-disabled="true"] { opacity: 0.5 }');
    collect(rules, "b.css", ".local { margin-top: 8px } .apart { max-width: 10rem }");
    collect(rules, "b.css", ".local:hover { color: blue } .local::after { top: -4px }");
    collect(rules, "b.css", '.local[aria-disabled="true"] { opacity: 1 } .local:focus-visible { margin: 2px }');
    // Named both ways, or by place: the fixes, which must not count.
    collect(rules, "b.css", ".shared.local:hover { color: green } .x .local::after { inset: 2px }");
    const tied = (classes: string[]) =>
      crossSheetPairs(rules, [{ file: "x.tsx", classes }]).flatMap((p) => p.both.map((b) => `${p.rest || "(bare)"} ${b}`));
    expect(tied(["shared", "local"]).sort()).toEqual(
      ["(bare) margin-top", "::after top", ":hover color", '[aria-disabled="true"] opacity'].sort(),
    );
    expect(tied(["shared", "apart"])).toEqual([]);
    expect(tied(["shared", "same-sheet"])).toEqual([]);
  });

  it("reads a one-class selector with what follows it, and nothing with a second class or a combinator", () => {
    const read = (s: string) => {
      const one = oneClass(s);
      return one ? `${one.name}|${one.rest}` : null;
    };
    expect(read(".a")).toBe("a|");
    expect(read(".nw-chip:hover:not(:disabled)")).toBe("nw-chip|:hover:not(:disabled)");
    expect(read(".a::after")).toBe("a|::after");
    expect(read('.a[aria-disabled="true"]')).toBe('a|[aria-disabled="true"]');
    expect(read(".nw-seg-btn:has(> .nw-seg-input:checked)")).toBe("nw-seg-btn|:has(> .nw-seg-input:checked)");
    for (const s of [".a.b", ".a .b", ".a > .b", ".a + .b", ".a ~ .b", ".a#b", "button.a", "#a", ".a.b:hover"]) {
      expect(read(s), s).toBeNull();
    }
  });

  it("has no two one-class rules from different sheets setting the same property on one element", () => {
    const ties = pairs
      .filter((p) => p.both.length > 0)
      .map((p) => `${p.file}: .${p.a}${p.rest} (${p.sheetA}) and .${p.b}${p.rest} (${p.sheetB}) both set ${p.both.join(", ")}`);
    expect([...new Set(ties)]).toEqual([]);
  });
});
