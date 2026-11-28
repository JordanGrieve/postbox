import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Every page can be skipped to, and every page has a <main> (2.4.1, 1.3.1).
 *
 * 28 Nov 2026 review: there was no skip link anywhere, and the sign-in and
 * sign-up pages (and /no-access, and the error pages) had no <main> at all.
 * The root layout now puts "Skip to main content" first in every page, and
 * it goes to #main — so every page must reach an element with that id,
 * through its own source, a layout above it, or a component it renders.
 *
 * Found, not listed: a page added tomorrow is held to it too.
 */

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function pages(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/^(page|error|not-found|global-error)\.tsx$/.test(e.name)) out.push(rel);
    }
  };
  walk("app");
  return out;
}

/** The page, every layout above it, and the components it imports. */
function sourcesFor(page: string): string[] {
  const files = [page];
  for (let dir = dirname(page); dir.startsWith("app"); dir = dirname(dir)) {
    const layout = `${dir}/layout.tsx`;
    if (existsSync(join(ROOT, layout))) files.push(layout);
    if (dir === "app") break;
  }
  for (const m of read(page).matchAll(/from "@\/components\/([^"]+)"/g)) {
    const comp = `components/${m[1]}.tsx`;
    if (existsSync(join(ROOT, comp))) files.push(comp);
  }
  return files;
}

describe("the skip link", () => {
  it("is the first thing in <body>, and goes to #main", () => {
    const layout = read("app/layout.tsx");
    const body = layout.slice(layout.indexOf("<body>"));
    const firstTag = body.slice("<body>".length).replace(/\{\/\*[\s\S]*?\*\/\}/g, "").trim();
    expect(firstTag.startsWith('<a className="pb-skip" href="#main">'), firstTag.slice(0, 80)).toBe(true);
  });

  it("is styled to appear when it has focus", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/\.pb-skip:focus[\s\S]*?transform:\s*none/);
  });
});

describe("every page has a #main to skip to", () => {
  const all = pages();

  it("found the pages", () => {
    expect(all.length).toBeGreaterThan(35);
    expect(all).toContain("app/sign-in/[[...sign-in]]/page.tsx");
  });

  for (const page of all) {
    it(page, () => {
      const hit = sourcesFor(page).some((f) => /<main[^>]*\bid="main"/.test(read(f)));
      expect(hit, `${page} reaches no <main id="main">`).toBe(true);
    });
  }
});
