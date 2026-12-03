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
  those import, and requires:

    1. every stylesheet one of those modules imports;
    2. for each of those modules, the stylesheets of the layouts around
       EVERY route that ships it. A component is never rendered bare in the
       product: components/mail/ThreadView.tsx only ever appears inside
       app/(dashboard)/layout.tsx, which loads app/mail.css, so a harness
       that renders it needs mail.css whether or not anything it imports
       says so. Only what all of those routes share is required, so a
       component used under both the console and the dashboard asks for
       globals.css and not for either side's sheet.

  Each must be COPIED (its path is a string in the harness, outside a
  comment) and LINKED (its file name is in a <link>, or the harness builds
  its links with a template, `href="./${...}"`). The template case is taken
  on trust: both harnesses that use one build it from their copy list.

  What this does not do: it reads imports as text, so it cannot see a
  stylesheet loaded any other way, and it follows a module even when the
  harness mocks it whole. The second errs towards requiring a sheet that is
  not needed, which costs a line in a copy list.
*/

const ROOT = process.cwd();
const APP = join(ROOT, "app");
const rel = (p: string) => relative(ROOT, p).split(sep).join("/");
const inApp = (p: string) => rel(p) === "app" || rel(p).startsWith("app/");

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

/** What one file imports: the repo modules, and the stylesheets. */
const edgeCache = new Map<string, { modules: string[]; sheets: string[] }>();
function edges(file: string) {
  const cached = edgeCache.get(file);
  if (cached) return cached;
  const modules: string[] = [];
  const sheets: string[] = [];
  for (const spec of specifiers(readFileSync(file, "utf8"))) {
    const target = resolveSpecifier(spec, file);
    if (target === null) continue;
    if (target.endsWith(".css")) sheets.push(target);
    else if (!target.includes(`${sep}node_modules${sep}`)) modules.push(target);
  }
  const found = { modules, sheets };
  edgeCache.set(file, found);
  return found;
}

/** Every repo module a file loads, itself included. */
function closure(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    stack.push(...edges(file).modules);
  }
  return seen;
}

/*
  The files Next renders as part of a route, layouts included. Not
  global-error.tsx: it replaces the root layout rather than sitting in it.
*/
const ROUTE_FILE = /^(page|layout|loading|not-found|error|default|template)\.(tsx|ts|jsx|js)$/;
function routeFiles(dir = APP): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? routeFiles(join(dir, e.name))
      : ROUTE_FILE.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}

/** The stylesheets every layout from a route file's folder up to app/ imports. */
function layoutChain(routeFile: string): Map<string, string> {
  const out = new Map<string, string>();
  for (let dir = dirname(routeFile); inApp(dir); dir = dirname(dir)) {
    const layout = join(dir, "layout.tsx");
    if (!existsSync(layout)) continue;
    for (const sheet of edges(layout).sheets) out.set(rel(sheet), rel(layout));
  }
  return out;
}

const ROUTES = routeFiles().map((file) => ({ uses: closure(file), chain: layoutChain(file) }));

/**
 * Every stylesheet a harness's rendering needs, each with where it comes
 * from, and how many modules were read to find them.
 */
function requiredSheets(harness: string) {
  const sheets = new Map<string, string>();
  const need = (sheet: string, by: string) => {
    if (!sheets.has(sheet)) sheets.set(sheet, by);
  };
  const modules = closure(harness);
  for (const mod of modules) {
    for (const sheet of edges(mod).sheets) need(rel(sheet), `imported by ${rel(mod)}`);
    const shipping = ROUTES.filter((r) => r.uses.has(mod));
    const [first, ...rest] = shipping;
    if (!first) continue;
    for (const [sheet, layout] of first.chain) {
      if (rest.every((r) => r.chain.has(sheet))) need(sheet, `imported by ${layout}, around every route that ships ${rel(mod)}`);
    }
  }
  return { sheets, modules: modules.size };
}

/** What the harness copies, and whether it links what it copies. */
function harnessSheets(harness: string) {
  const src = readFileSync(harness, "utf8");
  // A path in a comment is not a copy. Block comments, then whole-line ones.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const copied = new Set([...code.matchAll(/["'`]((?:app|components)\/[^"'`\s]+\.css)["'`]/g)].map((m) => m[1]!));
  const linksFromList = code.includes('href="./${');
  const linked = (sheet: string) => linksFromList || code.includes(`href="./${basename(sheet)}"`);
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
    expect(ROUTES.length, "found no route files under app/").toBeGreaterThan(20);
  });

  it("follows imports through components and out to the layouts around them", () => {
    /*
      The discovery has to reach the cases that went wrong, or a green run
      means nothing: a stylesheet a component imports (TrialBanner's), one a
      page imports (forms.css), one only a layout imports (settings.css,
      admin.css), and one that reaches a harness of bare components only
      through the layout every route using them sits in (the mail harness's
      mail.css, missed by the first version of this test).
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
    expect(dashboard.get("components/trial-banner.css")).toBe("imported by components/TrialBanner.tsx");
    expect([...at("admin-sections-render.test.tsx").keys()]).toEqual(
      expect.arrayContaining(["app/globals.css", "app/admin.css", "app/(admin)/admin/console.css"]),
    );
    expect([...at("newsletter-views-render.test.tsx").keys()]).toContain("app/newsletter.css");
    const mail = at("mail-views-render.test.tsx");
    expect([...mail.keys()]).toEqual(expect.arrayContaining(["app/globals.css", "app/mail.css"]));
    expect(mail.get("app/mail.css")).toMatch(/^imported by app\/\(dashboard\)\/layout\.tsx, around every route/);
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
        .map(([sheet, by]) => `${sheet} (${by}) is ${copied.has(sheet) ? "copied but never linked" : "never copied"}`);
      expect(missing).toEqual([]);
    });
  }
});
