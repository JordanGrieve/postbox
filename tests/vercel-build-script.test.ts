import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { STAGING_BRANCH, planBuild } from "../scripts/vercel-build.mjs";

/**
 * scripts/vercel-build.mjs decides whether a Vercel build migrates a
 * database (2 Dec 2026). Until then every preview build of every pushed
 * branch migrated PRODUCTION. These pin the ways that could come back:
 *
 * - a preview of a feature branch migrates (the staging database this time);
 * - production or staging stops migrating, and new code serves against an
 *   old schema;
 * - a failed migrate does not fail the build, or the build runs anyway
 *   (proved by running the real script on stub npm scripts);
 * - vercel.json stops calling the script, or starts deploying every branch.
 */

const root = process.cwd();

describe("which builds migrate", () => {
  it("migrates production, then builds", () => {
    const plan = planBuild({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" });
    expect(plan.ok).toBe(true);
    expect(plan.ok && plan.steps).toEqual(["db:migrate", "build"]);
  });

  it("migrates production whatever the branch is called", () => {
    // A redeploy or a promotion can carry another ref. Production is
    // production; its schema must match the code going live.
    const plan = planBuild({ VERCEL_ENV: "production" });
    expect(plan.ok && plan.steps).toEqual(["db:migrate", "build"]);
  });

  it("migrates the staging branch's preview, which owns the staging database", () => {
    expect(STAGING_BRANCH).toBe("staging");
    const plan = planBuild({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "staging" });
    expect(plan.ok && plan.steps).toEqual(["db:migrate", "build"]);
  });

  it.each([
    ["a feature branch", "claude/deploy-safety-staging"],
    ["a T3 worktree branch", "t3/some-fix"],
    ["a branch whose name only contains staging", "staging-old"],
    ["a differently cased staging", "Staging"],
    ["main, built as a preview", "main"],
    ["no branch at all", undefined],
  ])("only builds %s", (_label, ref) => {
    const plan = planBuild({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: ref });
    expect(plan.ok && plan.steps).toEqual(["build"]);
  });

  it("only builds a development build, even of staging", () => {
    const plan = planBuild({ VERCEL_ENV: "development", VERCEL_GIT_COMMIT_REF: "staging" });
    expect(plan.ok && plan.steps).toEqual(["build"]);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace", "  "],
  ])("refuses to guess when VERCEL_ENV is %s", (_label, VERCEL_ENV) => {
    // Guessing "not production" would deploy production unmigrated.
    const plan = planBuild({ VERCEL_ENV, VERCEL_GIT_COMMIT_REF: "main" });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? "" : plan.error).toMatch(/VERCEL_ENV is not set/);
  });
});

/** Runs the real scripts/vercel-build.mjs in a scratch project whose steps are stubs. */
const scratch: string[] = [];
function runBuildWith(
  vercel: { VERCEL_ENV?: string; VERCEL_GIT_COMMIT_REF?: string },
  exits: { migrate: number; build: number },
) {
  const dir = mkdtempSync(join(tmpdir(), "pb-vercel-build-"));
  scratch.push(dir);
  copyFileSync(join(root, "scripts/vercel-build.mjs"), join(dir, "vercel-build.mjs"));
  // Markers the script itself never prints, so seeing one proves the step ran.
  const scripts = {
    "db:migrate": `echo MIGRATE-STUB-RAN && exit ${exits.migrate}`,
    build: `echo BUILD-STUB-RAN && exit ${exits.build}`,
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "stub", scripts }));
  // Only the Vercel variables the case names, whatever this shell has.
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VERCEL;
  delete env.VERCEL_ENV;
  delete env.VERCEL_GIT_COMMIT_REF;
  Object.assign(env, vercel);
  const r = spawnSync(process.execPath, [join(dir, "vercel-build.mjs")], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  const out = `${r.stdout}${r.stderr}`;
  return {
    status: r.status,
    out,
    migrated: out.includes("MIGRATE-STUB-RAN"),
    built: out.includes("BUILD-STUB-RAN"),
  };
}
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe("node scripts/vercel-build.mjs", { timeout: 60_000 }, () => {
  const production = { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" };

  it("fails the deploy when the migration fails, and never builds", () => {
    const r = runBuildWith(production, { migrate: 3, build: 0 });
    expect(r.status, r.out).toBe(3);
    expect(r.migrated, r.out).toBe(true);
    expect(r.built, "built after a failed migration").toBe(false);
  });

  it("fails the deploy when the build fails after a good migration", () => {
    const r = runBuildWith(production, { migrate: 0, build: 4 });
    expect(r.status, r.out).toBe(4);
    expect(r.migrated && r.built, r.out).toBe(true);
  });

  it("migrates, then builds, and passes", () => {
    const r = runBuildWith(production, { migrate: 0, build: 0 });
    expect(r.status, r.out).toBe(0);
    // Node 24 (CI and Vercel) warns when spawn gets an args array AND a
    // shell, because the args are joined unescaped. The command is one string.
    expect(r.out).not.toContain("DEP0190");
    expect(r.out.indexOf("MIGRATE-STUB-RAN"), r.out).toBeGreaterThan(-1);
    expect(r.out.indexOf("BUILD-STUB-RAN"), r.out).toBeGreaterThan(
      r.out.indexOf("MIGRATE-STUB-RAN"),
    );
  });

  it("migrates staging's preview", () => {
    const r = runBuildWith(
      { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "staging" },
      { migrate: 0, build: 0 },
    );
    expect(r.status, r.out).toBe(0);
    expect(r.migrated && r.built, r.out).toBe(true);
  });

  it("never migrates a feature branch's preview, and still fails on a failed build", () => {
    const feature = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "claude/some-feature" };
    // The stub migrate would FAIL if it ran, so a green run proves it did not.
    const green = runBuildWith(feature, { migrate: 5, build: 0 });
    expect(green.status, green.out).toBe(0);
    expect(green.migrated, green.out).toBe(false);
    expect(green.built, green.out).toBe(true);

    const red = runBuildWith(feature, { migrate: 0, build: 6 });
    expect(red.status, red.out).toBe(6);
    expect(red.migrated, red.out).toBe(false);
  });

  it("refuses without VERCEL_ENV and runs nothing", () => {
    const r = runBuildWith({ VERCEL_GIT_COMMIT_REF: "main" }, { migrate: 0, build: 0 });
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain("VERCEL_ENV is not set");
    expect(r.migrated || r.built, r.out).toBe(false);
  });
});

describe("vercel.json", () => {
  const config = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")) as {
    buildCommand?: string;
    git?: { deploymentEnabled?: unknown };
  };

  it("builds through the script, not a shell string", () => {
    // `npm run db:migrate && npm run build` is what migrated production from
    // every preview.
    expect(config.buildCommand).toBe("node scripts/vercel-build.mjs");
  });

  it("deploys main and staging and nothing else", () => {
    // Vercel matches branch names with minimatch and deploys when ANY
    // matching rule is true. "**", not "*": a single star stops at a slash,
    // so claude/x and t3/x would match nothing and deploy by default.
    expect(config.git?.deploymentEnabled).toEqual({
      "**": false,
      main: true,
      [STAGING_BRANCH]: true,
    });
  });
});
