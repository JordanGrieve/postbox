import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

/**
 * The database suite: real lib/ functions against real Postgres.
 *
 * `npm run test:db`. Locally it runs against the DEV branch named in
 * .env.local; in CI (the `db-tests` job in .github/workflows/ci.yml) against a
 * throwaway Neon branch made from dev for that one run and deleted after it.
 *
 * ── WHY A SECOND CONFIG ──
 * The unit suite (vitest.config.mts) aliases `@/db` to a stub that throws on
 * any use, so no unit test can reach a query — and so no unit test proves a
 * query works. Every SQL statement in the product was checked only by
 * reading it. This config is the other half: NO `@/db` alias, so `@/db` is
 * db/index.ts itself, with db/guard.ts running exactly as it does for the dev
 * server.
 *
 * The unit config excludes tests/db/**, and this one includes nothing else,
 * so neither run picks up the other's files.
 *
 * ── WHAT tests/db/setup.ts DOES FIRST ──
 * Loads .env.local, deletes RESEND_API_KEY and stands in for the Resend SDK
 * and Clerk with modules that throw, all before any test file imports app
 * code. .env.local holds a real Resend key; this suite must be unable to
 * send mail, not merely careful not to.
 */
export default defineConfig({
  test: {
    include: ["tests/db/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/.claude/**"],
    setupFiles: ["tests/db/setup.ts"],
    environment: "node",
    /*
      One file at a time. Each file makes its own workspace, so they could
      run together, but they share one Neon compute — on the Free plan, and
      woken from cold by the first query — and a failure is far easier to
      read when the files did not interleave.
    */
    fileParallelism: false,
    /*
      A suspended Neon compute takes a few seconds to wake, and the first
      query of a run pays for it. The unit suite's five-second default would
      fail on that rather than on anything the test asserts.
    */
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: [
      {
        // The same alias as the unit config, for the same reason: lib/
        // modules import `server-only`, which throws under plain Node.
        find: "server-only",
        replacement: fileURLToPath(
          new URL("./node_modules/server-only/empty.js", import.meta.url),
        ),
      },
      {
        find: /^@\//,
        replacement: fileURLToPath(new URL("./", import.meta.url)),
      },
    ],
  },
});
