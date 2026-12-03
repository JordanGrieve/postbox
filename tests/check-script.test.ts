import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BUILD_ENV, STEPS, buildEnv } from "../scripts/check.mjs";

/**
 * `npm run check` is the one command ENGINEERING.md tells every change to
 * run, and the command CI's required job runs (2 Dec 2026). These pin the
 * ways it could stop meaning that:
 *
 * - a failing step does not fail the process, so the required check goes
 *   green on a red run (proved by running the real script on stub steps);
 * - the steps reorder, and typecheck stops being first (AGENTS.md: the two
 *   parse errors that broke the build are invisible to everything else);
 * - CI runs something besides the check, or lets it fail, and the two drift;
 * - the script's throwaway build env drifts from ci.yml's, or is mixed into
 *   a shell that brought its own database;
 * - the PR template's checklist drifts from the definition of done.
 */

const root = process.cwd();
const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

/** A job's text, from its key to the next job's. */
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

/** Runs the real scripts/check.mjs in a scratch project whose steps are stubs. */
const scratch: string[] = [];
function runCheckWith(exits: Record<string, number>) {
  const dir = mkdtempSync(join(tmpdir(), "pb-check-"));
  scratch.push(dir);
  copyFileSync(join(root, "scripts/check.mjs"), join(dir, "check.mjs"));
  const scripts = Object.fromEntries(
    Object.entries(exits).map(([step, code]) => [step, `exit ${code}`]),
  );
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "stub", scripts }));
  const r = spawnSync(process.execPath, [join(dir, "check.mjs")], {
    cwd: dir,
    encoding: "utf8",
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe("npm run check", () => {
  it("runs typecheck first, then lint, tests and the build", () => {
    expect(STEPS).toEqual(["typecheck", "lint", "test", "build"]);
    for (const step of STEPS) {
      expect(pkg.scripts[step], `package.json has no "${step}" script`).toBeTruthy();
    }
    expect(pkg.scripts.check).toBe("node scripts/check.mjs");
  });

  it("fails the process when a step fails, and stops there", { timeout: 60_000 }, () => {
    const red = runCheckWith({ typecheck: 0, lint: 3, test: 0, build: 0 });
    expect(red.status, red.out).not.toBe(0);
    expect(red.out).toContain("pass  typecheck");
    expect(red.out).toContain("FAIL  lint");
    expect(red.out).toContain("not run: test, build");

    // The last step failing counts too, not only an early one.
    const lateRed = runCheckWith({ typecheck: 0, lint: 0, test: 0, build: 4 });
    expect(lateRed.status, lateRed.out).not.toBe(0);
    expect(lateRed.out).toContain("FAIL  build");

    const green = runCheckWith({ typecheck: 0, lint: 0, test: 0, build: 0 });
    expect(green.status, green.out).toBe(0);
    const passed = [...green.out.matchAll(/^pass {2}(\w+)/gm)].map((m) => m[1]);
    expect(passed).toEqual(STEPS);
    // Node 24 (CI and Vercel) warns when spawn gets an args array AND a
    // shell, because the args are joined unescaped. The command is one string.
    expect(green.out).not.toContain("DEP0190");
  });

  it("fails on a lint warning, not only an error", () => {
    // eslint.config.mjs: "a warning in a CI that only fails on errors is a
    // comment".
    expect(pkg.scripts.lint).toContain("--max-warnings 0");
  });

  it("is the only thing CI's required job runs, and it may not fail quietly", () => {
    const text = job("test-and-build");
    const runs = [...text.matchAll(/^ *(?:- )?run: (.+)$/gm)]
      .map((m) => m[1]!.trim())
      // Installing is setup, not checking.
      .filter((cmd) => !/^npm (ci|install)\b/.test(cmd));
    expect(runs).toEqual(["npm run check"]);
    expect(text).not.toContain("continue-on-error");
    expect(text, "a condition could skip the check").not.toMatch(/^ {8}if:/m);
  });

  it("builds with the same throwaway env as ci.yml", () => {
    const fromCi = envBlock(job("test-and-build"));
    // The canary: a parse that found nothing would make the equality vacuous.
    expect(Object.keys(fromCi).length).toBeGreaterThanOrEqual(5);
    expect(fromCi).toHaveProperty("DATABASE_ENV", "development");
    expect(BUILD_ENV).toEqual(fromCi);
  });

  it("never mixes its env into a shell that brought its own database", () => {
    // No database in the shell: the throwaway set, with the shell's own
    // values kept over it.
    expect(buildEnv({})).toEqual(BUILD_ENV);
    expect(buildEnv({ CLERK_SECRET_KEY: "mine" }).CLERK_SECRET_KEY).toBe("mine");
    // A shell with a DATABASE_URL is in charge of all of it. Adding
    // DATABASE_ENV=development here would declare that database a dev one.
    const shell = { DATABASE_URL: "postgres://somewhere/real" };
    expect(buildEnv(shell)).toEqual(shell);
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
});
