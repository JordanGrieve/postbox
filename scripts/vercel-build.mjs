/**
 * What every Vercel build runs (vercel.json's buildCommand).
 *
 *   production, and the staging branch → npm run db:migrate, then npm run build
 *   every other build                   → npm run build
 *
 * ── WHY ──
 * Until 2 Dec 2026 the build command was `npm run db:migrate && npm run build`
 * and Production and Preview shared ONE DATABASE_URL. Every preview build of
 * every pushed branch therefore ran that branch's migrations against the
 * PRODUCTION database, before anybody had reviewed them.
 *
 * Preview has its own database now (the Neon `staging` branch). That fixed
 * production but not the shape of the problem: a shell `&&` would still let
 * any preview migrate staging with whatever half-finished migration its
 * branch carried, and staging is the one database every merged change is
 * tested against together. So the decision is made here, where it can be
 * tested, rather than in a shell string nothing reads.
 *
 * ── THE DECISION ──
 * Migrate when VERCEL_ENV is "production", or when it is "preview" AND the
 * branch is `staging`. Staging's schema is then exactly the schema of what
 * has been merged into staging, and production's is what has been merged
 * into main.
 *
 * No VERCEL_ENV refuses the build. This file only ever runs on Vercel, where
 * Vercel always sets it, so its absence means the system env vars stopped
 * being exposed. Guessing "not production" there would build a production
 * deploy with no migration and serve new code against an old schema; failing
 * keeps the previous deploy serving and says why.
 *
 * ── EXIT CODES ARE THE CONTRACT ──
 * Vercel fails the deploy exactly when this process exits non-zero. A failed
 * migrate stops before the build, so new code never goes live against a
 * schema it needs and does not have. tests/vercel-build-script.test.ts runs
 * this file against stub npm scripts to prove a failure is never swallowed.
 *
 * db/guard.ts is the second lock. drizzle.config.ts runs it before migrate
 * connects, and on a non-production Vercel build it refuses any database not
 * declared DATABASE_ENV=staging or development.
 */

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** The one branch besides production whose build migrates its database. */
export const STAGING_BRANCH = "staging";

/**
 * @typedef {{ VERCEL_ENV?: string; VERCEL_GIT_COMMIT_REF?: string }} BuildEnv
 * @typedef {{ ok: true; steps: string[]; reason: string } | { ok: false; error: string }} BuildPlan
 */

/**
 * Which npm scripts this build runs, in order. Pure, so the decision is
 * tested without running anything.
 *
 * @param {BuildEnv} env
 * @returns {BuildPlan}
 */
export function planBuild(env) {
  const target = (env.VERCEL_ENV ?? "").trim().toLowerCase();
  const branch = (env.VERCEL_GIT_COMMIT_REF ?? "").trim();

  if (target === "") {
    return {
      ok: false,
      error: [
        "VERCEL_ENV is not set, so this build cannot tell production from a",
        "preview, and will not guess whether to migrate.",
        "On Vercel: Settings → Environment Variables → turn on \"Automatically",
        "expose System Environment Variables\". This script is for Vercel",
        "builds only; locally, run `npm run build`.",
      ].join("\n"),
    };
  }

  if (target === "production") {
    return { ok: true, steps: ["db:migrate", "build"], reason: "production build" };
  }

  if (target === "preview" && branch === STAGING_BRANCH) {
    return {
      ok: true,
      steps: ["db:migrate", "build"],
      reason: `preview build of ${STAGING_BRANCH}, which owns the staging database`,
    };
  }

  return {
    ok: true,
    steps: ["build"],
    reason: `${target} build of ${branch || "an unknown branch"}; only production and ${STAGING_BRANCH} migrate`,
  };
}

/**
 * @param {string} step
 * @returns {number}
 */
function run(step) {
  console.log(`\n── vercel-build: npm run ${step} ──`);
  // shell: npm is npm.cmd on Windows, which spawn cannot start directly.
  // One string, not an args array: Node 24 deprecates args with a shell
  // (DEP0190), because they are joined unescaped. `step` comes from
  // planBuild, never from the environment.
  const result = spawnSync(`npm run ${step}`, {
    stdio: "inherit",
    env: process.env,
    shell: true,
  });
  // A null status means a signal killed it. That is a failure, not a pass.
  return result.status ?? 1;
}

function main() {
  const plan = planBuild(process.env);
  if (!plan.ok) {
    console.error(`vercel-build: refusing to build.\n${plan.error}`);
    process.exit(1);
  }
  console.log(`vercel-build: ${plan.steps.join(" → ")} (${plan.reason})`);
  for (const step of plan.steps) {
    const code = run(step);
    if (code !== 0) {
      // A leading newline: drizzle-kit's spinner leaves the line unfinished.
      console.error(`\nvercel-build: npm run ${step} failed with exit code ${code}.`);
      process.exit(code);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
