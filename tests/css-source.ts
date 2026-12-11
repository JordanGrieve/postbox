import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";

/*
  Stylesheets for the tests that read them as text.

  Since 10 Dec 2026 a rule says `var(--space-12)` where it said `12px`, so a
  test looking for a number has to look through the token to see it. readCss()
  hands back the stylesheet with the FIXED scales (the same in both themes)
  written out. Palette colours stay as var(), because their value depends on
  the theme.
*/

const ROOT = join(__dirname, "..");
export const readSource = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** Every file under `dirs` with one of these endings, relative to the repo, with forward slashes. */
export function filesUnder(dirs: string[], endings: string[]): string[] {
  return dirs.flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
      .map((f) => `${dir}/${f.split("\\").join("/")}`)
      .filter((f) => endings.some((e) => f.endsWith(e))),
  );
}

export const stylesheets = () => filesUnder(["app", "components"], [".css"]);

const FIXED = /^--(fs|fw|lh|space|radius|dur|ease|elev|scrim|pill|mac|email)(-|$)/;

/** The fixed scales, name to value, from app/globals.css. */
export const SCALES: ReadonlyMap<string, string> = (() => {
  const found = new Map<string, string>();
  postcss.parse(readSource("app/globals.css")).walkDecls(FIXED, (d) => {
    found.set(d.prop, d.value.replace(/\s+/g, " "));
  });
  if (found.size < 60) throw new Error(`only ${found.size} scale tokens found in app/globals.css`);
  return found;
})();

/** `css` with every fixed-scale var() replaced by its value. */
export function resolveScales(css: string): string {
  let out = css;
  // Twice, because an --elev-* token may read another.
  for (let i = 0; i < 2; i++) {
    out = out.replace(/var\((--[a-z0-9-]+)(?:,[^()]*)?\)/g, (whole, name: string) => SCALES.get(name) ?? whole);
  }
  return out;
}

export const readCss = (file: string) => resolveScales(readSource(file));
