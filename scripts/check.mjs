/**
 * Everything a change must pass, in one command: `npm run check`.
 *
 *   typecheck → lint (zero warnings) → unit tests → production build
 *
 * CI runs exactly this (the test-and-build job in .github/workflows/ci.yml),
 * so "it passed locally" and "it passed in CI" are the same claim.
 *
 * ── THE ORDER IS THE POINT ──
 * Typecheck first. Both build breakages this repo has had were characters
 * in a comment that closed the thing the comment lived inside, which are
 * parse errors no linter can see (AGENTS.md). Run first, they fail in
 * seconds as the one-line syntax error they are, not minutes into a build.
 * It stops at the first failure for the same reason: a red typecheck makes
 * every later step's output noise.
 *
 * ── THE BUILD NEEDS ENV TO EXIST, NOT TO WORK ──
 * `next build` evaluates route modules while collecting page data, so
 * db/index.ts runs and db/guard.ts asks what database this is. Nothing
 * connects. CI declares throwaway values for that; BUILD_ENV below is the
 * same set, and fills only what the environment does not already have, so
 * a fresh worktree with no .env.local still gets a real build.
 * tests/check-script.test.ts fails if this list and ci.yml's drift apart.
 *
 * The real-SQL suite (`npm run test:db`) is not here: it needs a Neon
 * branch, and CI runs it as its own job (db-tests).
 */

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** In order. Each is an npm script in package.json. */
export const STEPS = ["typecheck", "lint", "test", "build"];

/** The test-and-build job's env block in ci.yml, value for value. */
export const BUILD_ENV = {
  DATABASE_URL: "postgresql://ci:ci@localhost:5432/ci?sslmode=disable",
  DATABASE_ENV: "development",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_Y2ktZHVtbXkuY2xlcmsuYWNjb3VudHMuZGV2JA",
  CLERK_SECRET_KEY: "sk_test_ci_dummy",
  RESEND_API_KEY: "re_placeholder",
  INBOUND_WEBHOOK_SECRET: "dev-secret-change-me",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  INBOUND_EMAIL_DOMAIN: "ci.invalid",
};

function run(step) {
  const env =
    step === "build" ? { ...BUILD_ENV, ...process.env } : process.env;
  const started = Date.now();
  console.log(`\n── check: ${step} ──`);
  // shell: npm is npm.cmd on Windows, which spawn cannot start directly.
  const result = spawnSync("npm", ["run", step], {
    stdio: "inherit",
    env,
    shell: true,
  });
  return {
    step,
    code: result.status ?? 1,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

function main() {
  const results = [];
  for (const step of STEPS) {
    const r = run(step);
    results.push(r);
    if (r.code !== 0) break;
  }

  console.log("\n── check: summary ──");
  for (const r of results) {
    console.log(`${r.code === 0 ? "pass" : "FAIL"}  ${r.step} (${r.seconds}s)`);
  }
  const failed = results.find((r) => r.code !== 0);
  if (failed) {
    const skipped = STEPS.slice(results.length);
    if (skipped.length) console.log(`not run: ${skipped.join(", ")}`);
    process.exit(failed.code);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
