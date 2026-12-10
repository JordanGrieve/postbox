import { describe, expect, it } from "vitest";
import postcss from "postcss";
import ts from "typescript";
import { SCALES, filesUnder, readSource, stylesheets } from "./css-source";

/*
  ── EVERY VALUE IS A TOKEN (10 Dec 2026) ──
  Jordan: "ensure all variables are used and no hard coded values". The scales
  are in app/globals.css and STYLE-GUIDE.md §2 to §4; this holds three things:

  - a token that is declared is used, and one that is used is declared;
  - a stylesheet says the token, not the number or the colour;
  - an inline style does too.

  z-index has its own test (tests/z-index.test.ts), and so do the 12px floor
  and rem (tests/type-scale.test.ts).
*/

type Place = { file: string; where: string; prop: string; value: string };

const sheets = stylesheets();
const components = filesUnder(["app", "components"], [".tsx"]);
const sources = filesUnder(["app", "components", "lib"], [".ts", ".tsx"]);
/* Code only: a comment may name a token that is gone. */
const code = (file: string) => readSource(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/*
  Colours a stylesheet may write down: the palettes and the fixed tokens in
  globals.css, and the console's own inks, which are tokens scoped to it.
*/
const TOKEN_SHEETS = new Set(["app/globals.css", "app/admin.css"]);

/*
  Files with a reason to write values out.
  - opengraph-image is drawn into a PNG by satori, which has no stylesheet.
  - ErrorShell is also the page for when there is no stylesheet.
  - loading.tsx and the *Skeleton components are the sizes of grey bars, measured from the page each one stands in for.
*/
const INLINE_EXEMPT = /opengraph-image\.tsx$|ErrorShell\.tsx$|loading\.tsx$|Skeleton\.tsx$/;
/* One-off offsets that are not a step of the scale: see `spacing` below. */
const ODD_PX = new Set([1, 17, 23]);

const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\(|\b(?:white|black|red|green|blue|gr[ae]y|orange|yellow|purple)\b/i;
const steps = (name: string) =>
  new Set([...SCALES].filter(([k]) => k.startsWith(`--${name}-`)).map(([, v]) => v));
const SPACE = steps("space");
const LINE_HEIGHTS = steps("lh");

/** Is this (prop, value) a literal where a token belongs? The reason, or null. */
export function literal(prop: string, value: string): string | null {
  if (prop.startsWith("--")) return null;
  const v = value.replace(/var\([^()]*\)/g, "").replace(/\s+/g, " ").trim();

  // A mask is black for "keep", not a colour anybody sees.
  if (!/mask/.test(prop) && COLOUR.test(v.replace(/url\([^)]*\)/g, ""))) return "a colour";

  // Relative sizes are fine once tests/type-scale.test.ts has floored them.
  if (prop === "font-size") return /\d(rem|px)/.test(v) ? "a font size" : null;
  if (prop === "font-weight") return /^\d+$/.test(v) ? "a font weight" : null;
  if (prop === "line-height") return LINE_HEIGHTS.has(v) ? "a line height on the scale" : null;
  if (/radius$/.test(prop)) return /\d*\.?\d+(px|rem)/.test(v.replace(/\b1px\b/g, "")) ? "a corner radius" : null;
  if (/^transition/.test(prop) || prop === "animation-duration") {
    const times = [...v.matchAll(/(?<![\w.])(\d*\.?\d+)m?s\b/g)].map((m) => Number(m[1]));
    return times.some((t) => t !== 0 && t !== 0.01) ? "a transition time" : null;
  }
  if (/^min-(height|width)$/.test(prop) && v === "44px") return "the 44px target";
  if (/^(padding|margin|inset|scroll-margin|scroll-padding)(-|$)|^(gap|row-gap|column-gap|top|right|bottom|left)$/.test(prop)) {
    // Negative offsets (a hit area, a full bleed) and anything over the top of
    // the scale are one-off geometry; env() and calc() terms are still read.
    for (const m of v.matchAll(/(-?)(?<![\w.#])(\d*\.?\d+)px/g)) {
      const n = Number(m[2]);
      if (m[1] || n < 1 || ODD_PX.has(n)) continue;
      if (SPACE.has(`${n}px`) || n <= 32) return "spacing";
    }
    return null;
  }
  return null;
}

function inStylesheets(): Place[] {
  const all: Place[] = [];
  for (const file of sheets) {
    postcss.parse(readSource(file)).walkDecls((d) => {
      const rule = d.parent as postcss.Rule;
      all.push({ file, where: `${rule.selector ?? ""} (line ${d.source?.start?.line})`, prop: d.prop, value: d.value });
    });
  }
  return all;
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const UNITLESS = /^(font-weight|line-height|z-index|opacity|flex|flex-grow|flex-shrink|order)$/;

/** Every property of every `style={{…}}` and every CSSProperties object. */
function inComponents(): Place[] {
  const all: Place[] = [];
  for (const file of components.filter((f) => !INLINE_EXEMPT.test(f))) {
    const tree = ts.createSourceFile(file, readSource(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const object = (o: ts.ObjectLiteralExpression) => {
      for (const p of o.properties) {
        if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) continue;
        const prop = kebab(p.name.text);
        const init = p.initializer;
        const line = tree.getLineAndCharacterOfPosition(p.getStart()).line + 1;
        let value: string | null = null;
        if (ts.isNumericLiteral(init)) value = init.text === "0" || UNITLESS.test(prop) ? init.text : `${init.text}px`;
        else if (ts.isStringLiteralLike(init)) value = init.text;
        // An expression is a per-instance value (a drag offset, a brand colour).
        if (value !== null) all.push({ file, where: `line ${line}`, prop, value });
      }
    };
    const visit = (n: ts.Node) => {
      if (ts.isObjectLiteralExpression(n)) {
        const up = n.parent;
        const inStyle = ts.isJsxExpression(up) && ts.isJsxAttribute(up.parent) && up.parent.name.getText() === "style";
        const typed = ts.isVariableDeclaration(up) && /CSSProperties/.test(up.type?.getText() ?? "");
        if (inStyle || typed) object(n);
      }
      ts.forEachChild(n, visit);
    };
    visit(tree);
  }
  return all;
}

const problems = (places: Place[]) =>
  places.flatMap((p) => {
    const why = literal(p.prop, p.value);
    return why ? [`${p.file}  ${p.where}  ${p.prop}: ${p.value}  (${why})`] : [];
  });

describe("design tokens", () => {
  it("the check itself can tell a literal from a token", () => {
    const bad: [string, string][] = [
      ["color", "#fff"], ["background", "rgba(0, 0, 0, 0.4)"], ["border", "1px solid white"],
      ["box-shadow", "0 1px 2px #0003"], ["font-size", "0.8125rem"], ["font-weight", "700"],
      ["line-height", "1.5"], ["border-radius", "10px"], ["border-radius", "var(--radius-4) 6px"],
      ["transition", "color 160ms ease"], ["transition-duration", "0.2s"], ["min-height", "44px"],
      ["padding", "0 12px"], ["margin", "var(--space-4) 9px"], ["gap", "19px"], ["top", "40px"],
      ["padding-bottom", "calc(22px + env(safe-area-inset-bottom, 0px))"],
    ];
    for (const [prop, value] of bad) expect(literal(prop, value), `${prop}: ${value}`).not.toBeNull();
    const ok: [string, string][] = [
      ["color", "var(--text)"], ["background", "color-mix(in srgb, var(--accent) 78%, transparent)"],
      ["forced-color-adjust", "none"], ["border-color", "CanvasText"], ["-webkit-mask", "linear-gradient(#000 0 0)"],
      ["font-size", "var(--fs-sm)"], ["font-size", "inherit"], ["font-size", "max(var(--fs-xs), 80%)"], ["font-size", "1em"],
      ["font-weight", "bolder"], ["line-height", "1.04"], ["border-radius", "50%"], ["border-radius", "calc(var(--radius-22) - 1px)"],
      ["transition", "transform var(--dur-base) ease, visibility 0s"], ["transition-duration", "0.01ms !important"],
      ["padding", "var(--space-12) 0"], ["margin", "-1px"], ["inset", "-14px"], ["top", "50%"], ["margin-right", "-290px"],
      ["bottom", "112px"], ["margin", "0 auto"], ["min-height", "var(--tap-min, 44px)"],
    ];
    for (const [prop, value] of ok) expect(literal(prop, value), `${prop}: ${value}`).toBeNull();
  });

  it("no stylesheet writes a value that has a token", () => {
    const all = inStylesheets();
    expect(sheets.length).toBeGreaterThan(15);
    expect(all.length).toBeGreaterThan(5000);
    expect(problems(all)).toEqual([]);
  });

  it("a colour is written down only where the tokens are declared", () => {
    const stray = inStylesheets().filter(
      (p) => p.prop.startsWith("--") && !TOKEN_SHEETS.has(p.file) && COLOUR.test(p.value.replace(/var\([^()]*\)/g, "")),
    );
    expect(stray).toEqual([]);
  });

  it("no inline style does either", () => {
    const all = inComponents();
    expect(all.length, "no inline styles were found").toBeGreaterThan(30);
    expect(problems(all)).toEqual([]);
  });
});

describe("custom properties", () => {
  const declared = new Map<string, string>();
  const used = new Map<string, string>();
  for (const file of sheets) {
    postcss.parse(readSource(file)).walkDecls((d) => {
      if (d.prop.startsWith("--")) declared.set(d.prop, file);
      for (const m of d.value.matchAll(/var\(\s*(--[\w-]+)/g)) used.set(m[1]!, file);
    });
  }
  for (const file of sources) {
    const src = code(file);
    for (const m of src.matchAll(/var\(\s*(--[\w-]+)/g)) used.set(m[1]!, file);
    // `<style>` in a component, setProperty() and next/font's `variable`.
    for (const m of src.matchAll(/(?:setProperty\(|variable:)\s*["'`](--[\w-]+)/g)) declared.set(m[1]!, file);
  }

  /*
    Steps of a scale are offered whole, so one nobody uses yet is not dead.
    Everything else declared and never read is.
  */
  const OFFERED = /^--(fs|fw|lh|dur)-/;

  it("finds them", () => {
    expect(declared.size).toBeGreaterThan(150);
    expect(used.size).toBeGreaterThan(120);
  });

  it("every one declared is used", () => {
    expect([...declared.keys()].filter((t) => !used.has(t) && !OFFERED.test(t))).toEqual([]);
  });

  it("every one used is declared, with a fallback or without", () => {
    // tests/css-tokens.test.ts covers a bare var() in a stylesheet. A fallback
    // hides a typo just as well, and a component can have one too.
    const missing = [...used].filter(([t]) => !declared.has(t));
    expect(missing).toEqual([]);
  });

  it("one that reads another is on [data-theme] too, so the console's own theme reaches it", () => {
    // Declared on :root alone, it keeps the page's palette inside an element
    // with a theme of its own: the console's "On" pill was 1.34:1 (10 Dec 2026).
    const fixed = new Set<string>();
    const themed: string[] = [];
    postcss.parse(readSource("app/globals.css")).walkDecls(/^--/, (d) => {
      if ((d.parent as postcss.Rule).selector === ":root") fixed.add(d.prop);
    });
    postcss.parse(readSource("app/globals.css")).walkRules((r) => {
      if (r.selector.replace(/\s+/g, " ") === ":root, [data-theme]") r.walkDecls(/^--/, (d) => void themed.push(d.prop));
    });
    expect(fixed.size).toBeGreaterThan(60);
    expect(themed).toEqual(expect.arrayContaining(["--ok-bg", "--elev-card", "--app-bg"]));
    const wrong: string[] = [];
    postcss.parse(readSource("app/globals.css")).walkDecls(/^--/, (d) => {
      const at = (d.parent as postcss.Rule).selector.replace(/\s+/g, " ");
      const reads = [...d.value.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!);
      const readsTheme = reads.some((t) => !fixed.has(t) && !t.startsWith("--font-"));
      if (readsTheme && at !== ":root, [data-theme]") wrong.push(`${at} ${d.prop}: ${d.value}`);
    });
    expect(wrong).toEqual([]);
  });
});
