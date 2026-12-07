import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Imports point one way: app/ → components/ → lib/ → db/ (ENGINEERING §1,
 * project-structure). Nothing under components/ or lib/ reaches up into app/.
 *
 * ── WHY THIS EXISTS (5 Dec 2026) ──
 * components/newsletter/ProductsHeroEditor.tsx imported app/newsletter.css
 * whole, so a shared component carried one route's stylesheet into every
 * page that drew it, and put it in that page's cascade wherever the
 * component happened to be imported (review of #77). Nothing checked the
 * direction; it was a rule in two documents.
 *
 * KNOWN lists the breaks that were already there when this was written, so
 * that a new one fails and an old one cannot quietly grow. Each is the
 * skeleton components' shared stylesheet, which lives in app/ because every
 * route's loading.tsx imports it too. Moving it beside them would take this
 * list to nothing; until then, the list may only shrink.
 *
 * Every TypeScript spelling is read: a relative path, `@/app/…`, a bare
 * side-effect import, `export … from` and a dynamic import(). Stylesheets use
 * CSS @import and are scanned separately.
 */

const ROOT = process.cwd();
const posix = (p: string) => p.split(sep).join("/");

const KNOWN: Record<string, string[]> = {
  "components/skeletons/AppGround.tsx": ["app/skeleton.css"],
  "components/skeletons/CardSkeleton.tsx": ["app/skeleton.css"],
  "components/skeletons/CentredSkeleton.tsx": ["app/skeleton.css"],
  "components/skeletons/SettingsRowsSkeleton.tsx": ["app/skeleton.css"],
};

function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(join(dir, e.name));
    return /\.(ts|tsx|js|mjs|css)$/.test(e.name) ? [posix(join(dir, e.name))] : [];
  });
}

const SPECIFIERS = [
  /^\s*import\s+[^;]*?\bfrom\s*["']([^"']+)["']/gm,
  /^\s*import\s*["']([^"']+)["']/gm,
  /^\s*export\s+[^;]*?\bfrom\s*["']([^"']+)["']/gm,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
];
const CSS_IMPORT = /^\s*@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gim;

/** Where a specifier lands, as a repo path, or null for a package. */
function target(spec: string, from: string): string | null {
  if (spec.startsWith("@/")) return spec.slice(2);
  if (spec.startsWith(".")) return posix(relative(ROOT, resolve(dirname(join(ROOT, from)), spec)));
  return null;
}

function upwardImportsFromSource(src: string, file: string): string[] {
  const found = new Set<string>();
  const specifiers = file.endsWith(".css")
    ? [...src.matchAll(CSS_IMPORT)].map((m) => m[1]!)
    : SPECIFIERS.flatMap((re) => [...src.matchAll(re)].map((m) => m[1]!));
  for (const specifier of specifiers) {
    const to = target(specifier, file);
    if (to !== null && (to === "app" || to.startsWith("app/"))) found.add(to);
  }
  return [...found].sort();
}

function upwardImports(file: string): string[] {
  return upwardImportsFromSource(readFileSync(join(ROOT, file), "utf8"), file);
}

const files = [...walk("components"), ...walk("lib")];

describe("imports point one way", () => {
  it("reads the files it is about", () => {
    expect(files.filter((f) => f.startsWith("components/")).length, "components found").toBeGreaterThan(20);
    expect(files.filter((f) => f.startsWith("lib/")).length, "lib files found").toBeGreaterThan(50);
    expect(files.filter((f) => f.endsWith(".css")).length, "stylesheets found").toBeGreaterThan(0);
    // The resolver itself, on the spellings it has to catch.
    expect(target("../../app/newsletter.css", "components/newsletter/X.tsx")).toBe("app/newsletter.css");
    expect(target("@/app/(dashboard)/x", "lib/x.ts")).toBe("app/(dashboard)/x");
    expect(target("./products-hero-editor.css", "components/newsletter/X.tsx")).toBe(
      "components/newsletter/products-hero-editor.css",
    );
    expect(
      upwardImportsFromSource(
        '@import "../../app/newsletter.css";',
        "components/newsletter/products.css",
      ),
    ).toEqual(["app/newsletter.css"]);
    expect(
      upwardImportsFromSource(
        '@import "./products.css";',
        "components/newsletter/products-hero-editor.css",
      ),
    ).toEqual([]);
  });

  it("nothing in components/ or lib/ imports from app/, beyond the known breaks", () => {
    const breaks = Object.fromEntries(
      files.map((f) => [f, upwardImports(f)] as const).filter(([, to]) => to.length > 0),
    );
    expect(breaks).toEqual(KNOWN);
  });
});
