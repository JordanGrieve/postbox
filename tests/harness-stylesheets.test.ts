import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

/*
  ── EVERY HARNESS LOADS EVERY STYLESHEET WHAT IT RENDERS IMPORTS ──

  The render harnesses write standalone pages, and each copies a hand-kept
  list of stylesheets beside them. A component that imports a sheet of its
  own is styled in the product and NOT in the harness unless somebody
  remembers to add it to that list. On 2 Dec 2026 two had been missed for
  days: the dashboard harness rendered TrialBanner and ImpersonationBanner
  without components/trial-banner.css or app/(admin)/impersonation-banner.css,
  so the probes measured default black on white and called the pill clean.
  Loaded, its "not recorded" chip was 5.24:1.

  So this reads the import graph instead of trusting the list. For each
  harness it follows every module the harness imports, through every module
  those import, collecting each stylesheet on the way. A route file it meets
  (page.tsx and its siblings) also brings the stylesheets its layouts import,
  because in the product those load on that route whether or not the page
  itself mentions them: settings.css arrives on /settings/team through
  app/(dashboard)/settings/layout.tsx and nowhere else.

  Each of those must be COPIED (its path is a string in the harness) and
  LINKED (its file name is in a <link>, or the harness builds its links from
  the same list it copies).

  What this does not do: it reads imports as text, so it cannot see a
  stylesheet loaded any other way, and it follows a module even when the
  harness mocks it whole. The second errs towards requiring a sheet that is
  not needed, which costs a line in a copy list.
*/

const ROOT = process.cwd();
const rel = (p: string) => relative(ROOT, p).split(sep).join("/");

/** Test files that write probe-carrying pages: they copy audit-probes.js. */
function harnesses(): string[] {
  const dir = join(ROOT, "tests");
  const copiesProbes = /copyFileSync\(\s*join\(\s*process\.cwd\(\),\s*["']tests\/audit-probes\.js["']/;
  return readdirSync(dir)
    .filter((f) => /\.test\.tsx?$/.test(f))
    .map((f) => join(dir, f))
    .filter((f) => copiesProbes.test(readFileSync(f, "utf8")));
}

/*
  Every module specifier a file loads at runtime. `import type` is left out,
  since it loads nothing. Dynamic import() and vi.importActual() are in:
  both load the real module.
*/
function specifiers(src: string): string[] {
  const out: string[] = [];
  const patterns = [
    /^\s*import\s+(?!type[\s{])[^;]*?\bfrom\s*["']([^"']+)["']/gm,
    /^\s*import\s*["']([^"']+)["']/gm,
    /^\s*export\s+(?!type[\s{])[^;]*?\bfrom\s*["']([^"']+)["']/gm,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    /\bimportActual(?:<[^>]*>)?\(\s*["']([^"']+)["']/g,
  ];
  for (const re of patterns) for (const m of src.matchAll(re)) out.push(m[1]!);
  return out;
}

const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

/**
 * A specifier as a file in this repo, or null for a package. A relative or
 * `@/` import that names nothing on disk throws: a module this cannot find is
 * a module whose stylesheets it cannot check.
 */
function resolveSpecifier(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`${rel(from)} imports "${spec}", which resolves to no file`);
}

const ROUTE_FILE = /^(page|loading|not-found|error|default|template)\.(tsx|ts|jsx|js)$/;

/** The stylesheets a layout file imports itself. */
function layoutSheets(layout: string): string[] {
  return specifiers(readFileSync(layout, "utf8"))
    .filter((s) => s.endsWith(".css"))
    .map((s) => resolveSpecifier(s, layout)!);
}

/**
 * Every stylesheet a harness's rendering can load, each with the module that
 * brings it in, and how many modules were read to find them.
 */
function requiredSheets(harness: string) {
  const sheets = new Map<string, string>();
  const seen = new Set<string>();
  const stack = [harness];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      const target = resolveSpecifier(spec, file);
      if (target === null) continue;
      if (target.endsWith(".css")) {
        if (!sheets.has(rel(target))) sheets.set(rel(target), rel(file));
        continue;
      }
      if (!target.includes(`${sep}node_modules${sep}`)) stack.push(target);
    }
    // A route file is laid out by every layout above it, up to app/.
    if (ROUTE_FILE.test(basename(file)) && rel(file).startsWith("app/")) {
      for (let dir = dirname(file); rel(dir) === "app" || rel(dir).startsWith("app/"); dir = dirname(dir)) {
        const layout = join(dir, "layout.tsx");
        if (!existsSync(layout)) continue;
        for (const sheet of layoutSheets(layout)) {
          if (!sheets.has(rel(sheet))) sheets.set(rel(sheet), rel(layout));
        }
      }
    }
  }
  return { sheets, modules: seen.size };
}

/** What the harness copies, and whether it links what it copies. */
function harnessSheets(harness: string) {
  const src = readFileSync(harness, "utf8");
  const copied = new Set([...src.matchAll(/["'`]((?:app|components)\/[^"'`\s]+\.css)["'`]/g)].map((m) => m[1]!));
  // Built from the copy list (`href="./${...}"`), or written out by hand.
  const linksFromList = src.includes('href="./${');
  const linked = (sheet: string) => linksFromList || src.includes(`href="./${basename(sheet)}"`);
  return { copied, linked };
}

const found = harnesses();

describe("every render harness loads the stylesheets of what it renders", () => {
  it("finds the harnesses", () => {
    // Discovered by what they do, so a new harness is checked without being
    // listed here; these seven are the floor.
    expect(found.map((f) => basename(f)).sort()).toEqual(
      expect.arrayContaining([
        "admin-sections-render.test.tsx",
        "dashboard-views-render.test.tsx",
        "mail-views-render.test.tsx",
        "newsletter-views-render.test.tsx",
        "public-views-render.test.tsx",
        "settings-views-render.test.tsx",
        "subscribers-views-render.test.tsx",
      ]),
    );
  });

  it("follows imports through components and up through layouts", () => {
    /*
      The discovery has to reach the cases that went wrong, or a green run
      means nothing: a stylesheet imported by a component two modules down
      (TrialBanner's), one imported by a page (forms.css), and one that only
      a layout imports (settings.css, admin.css).
    */
    const at = (name: string) => requiredSheets(found.find((f) => basename(f) === name)!).sheets;
    const dashboard = at("dashboard-views-render.test.tsx");
    expect([...dashboard.keys()]).toEqual(
      expect.arrayContaining([
        "components/trial-banner.css",
        "app/(admin)/impersonation-banner.css",
        "app/(dashboard)/settings/forms/forms.css",
        "app/settings.css",
        "app/mail.css",
        "app/globals.css",
      ]),
    );
    expect(dashboard.get("components/trial-banner.css")).toBe("components/TrialBanner.tsx");
    expect([...at("admin-sections-render.test.tsx").keys()]).toEqual(
      expect.arrayContaining(["app/admin.css", "app/(admin)/admin/console.css"]),
    );
    expect([...at("newsletter-views-render.test.tsx").keys()]).toContain("app/newsletter.css");
  });

  for (const harness of found) {
    it(basename(harness), () => {
      const { sheets, modules } = requiredSheets(harness);
      // A harness renders real components, so its graph is never just itself,
      // and every one of them renders something styled.
      expect(modules, "read no modules past the harness").toBeGreaterThan(5);
      expect(sheets.size, "found no stylesheets at all").toBeGreaterThan(0);

      const { copied, linked } = harnessSheets(harness);
      const missing = [...sheets]
        .filter(([sheet]) => !copied.has(sheet) || !linked(sheet))
        .map(([sheet, by]) =>
          `${sheet} (imported by ${by}) is ${copied.has(sheet) ? "copied but never linked" : "never copied"}`,
        );
      expect(missing).toEqual([]);
    });
  }
});
