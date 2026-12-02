import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILD_ENV, STEPS } from "../scripts/check.mjs";

/**
 * `npm run check` is the one command ENGINEERING.md tells every change to
 * run, and the command CI runs (2 Dec 2026). These pin the three ways it
 * could stop meaning that:
 *
 * - the steps reorder, and typecheck stops being first (AGENTS.md: the two
 *   parse errors that broke the build are invisible to everything else);
 * - CI goes back to running its own list, and the two drift;
 * - the script's throwaway build env drifts from ci.yml's, so a fresh
 *   worktree builds differently from CI, or not at all.
 */

const root = process.cwd();
const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

/** The test-and-build job's text, from its key to the next job's. */
function job(name: string): string {
  const start = ci.indexOf(`\n  ${name}:\n`);
  expect(start, `no ${name} job in ci.yml`).toBeGreaterThan(-1);
  const next = ci.slice(start + 1).search(/\n  [a-z][a-z-]*:\n/);
  return next === -1 ? ci.slice(start) : ci.slice(start, start + 1 + next);
}

/** KEY: value lines of a job's env block, comments skipped. */
function envBlock(jobText: string): Record<string, string> {
  const from = jobText.indexOf("\n    env:\n");
  const to = jobText.indexOf("\n    steps:\n");
  expect(from, "test-and-build has no env block").toBeGreaterThan(-1);
  expect(to, "test-and-build has no steps").toBeGreaterThan(from);
  const out: Record<string, string> = {};
  for (const line of jobText.slice(from, to).split("\n")) {
    const m = line.match(/^ {6}([A-Z][A-Z0-9_]*): (.+)$/);
    if (m) out[m[1]!] = m[2]!.trim();
  }
  return out;
}

describe("npm run check", () => {
  it("runs typecheck first, then lint, tests and the build", () => {
    expect(STEPS).toEqual(["typecheck", "lint", "test", "build"]);
    for (const step of STEPS) {
      expect(pkg.scripts[step], `package.json has no "${step}" script`).toBeTruthy();
    }
    expect(pkg.scripts.check).toBe("node scripts/check.mjs");
  });

  it("fails on a lint warning, not only an error", () => {
    // eslint.config.mjs: "a warning in a CI that only fails on errors is a
    // comment".
    expect(pkg.scripts.lint).toContain("--max-warnings 0");
  });

  it("is what CI's required job runs", () => {
    const text = job("test-and-build");
    expect(text).toMatch(/\n {8}run: npm run check\n/);
    // Not alongside its own copies of the steps, which would drift.
    expect(text).not.toMatch(/run: npm run (typecheck|lint|build)\b/);
    expect(text).not.toMatch(/run: npm test\b/);
  });

  it("is the definition of done the PR template asks about, word for word", () => {
    // ENGINEERING.md section 11 says the template carries the same list.
    // Two copies of a checklist drift the first time one is edited.
    const items = (path: string) =>
      readFileSync(join(root, path), "utf8")
        .split(/\n(?=- \[ \] )/)
        .filter((chunk) => chunk.startsWith("- [ ] "))
        // Each item runs until a blank line or the next section.
        .map((chunk) => chunk.split(/\n\s*\n|\n#/)[0]!.replace(/\s+/g, " ").trim());
    const doc = items("ENGINEERING.md");
    const template = items(".github/pull_request_template.md");
    expect(doc.length, "no checklist found in ENGINEERING.md").toBeGreaterThanOrEqual(5);
    expect(template).toEqual(doc);
  });

  it("builds with the same throwaway env as ci.yml", () => {
    const fromCi = envBlock(job("test-and-build"));
    // The canary: a parse that found nothing would make the equality vacuous.
    expect(Object.keys(fromCi).length).toBeGreaterThanOrEqual(5);
    expect(fromCi).toHaveProperty("DATABASE_ENV", "development");
    expect(BUILD_ENV).toEqual(fromCi);
  });
});
