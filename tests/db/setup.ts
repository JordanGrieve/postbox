/**
 * Runs before every file of the database suite (vitest.db.config.mts), and
 * before that file imports anything from the app.
 *
 * Three walls, in order, each of which stops the run if it does not hold.
 *
 * 1. NO MAIL. .env.local holds a real Resend key, and several lib/ modules
 *    send the moment a key is present. The key is deleted here, before any
 *    module that reads it is loaded, and asserted gone. The Resend SDK is
 *    also replaced with one that throws on construction, so a code path that
 *    found a key some other way (a second dotenv load, say) still cannot
 *    reach the provider.
 *
 * 2. NO CLERK. Nothing here should talk to Clerk either; its server module is
 *    stood in for by one that throws on use. (It also cannot load under
 *    plain Node: it imports `server-only` from inside node_modules, where the
 *    config's alias does not reach.)
 *
 * 3. A DECLARED DEVELOPMENT DATABASE, and only that. db/guard.ts accepts
 *    four reasons to connect: a Vercel production deployment, a Vercel
 *    preview that declared its database (`vercel-preview`),
 *    DATABASE_ENV=development, or the one-command production override. This
 *    suite accepts `declared-dev` alone. A run on Vercel or under ALLOW_PRODUCTION_DB=1 is refused before
 *    db/index.ts is ever imported, so the production override cannot be used
 *    to point these writes at customer data. The guard itself is untouched.
 */
import { config } from "dotenv";
import { vi } from "vitest";

// Locally the dev branch comes from .env.local. In CI there is no such file
// and the job's environment already carries the temporary branch; dotenv
// never overrides a variable that is already set.
config({ path: ".env.local", quiet: true });
config({ quiet: true });

// ── 1. No mail ──
delete process.env.RESEND_API_KEY;
if (process.env.RESEND_API_KEY !== undefined) {
  throw new Error("The database suite must run with RESEND_API_KEY unset.");
}

const NO_MAIL =
  "The database suite reached the Resend SDK. Nothing here may send mail: " +
  "test the SQL, and leave sending to the unit suite's injected deliverers.";

vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      throw new Error(NO_MAIL);
    }
  },
}));

// ── 2. No Clerk ──
const NO_CLERK =
  "The database suite reached Clerk. Pass a Clerk id in; do not call Clerk.";

vi.mock("@clerk/nextjs/server", () => {
  const refuse = () => {
    throw new Error(NO_CLERK);
  };
  return { auth: refuse, currentUser: refuse, clerkClient: refuse };
});

// ── 3. A declared development database ──
const { checkDatabaseSafety } = await import("@/db/guard");

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is not set. Locally, .env.local must point at the dev branch; " +
      "in CI, the db-tests job sets it from the branch it created.",
  );
}

const verdict = checkDatabaseSafety({
  vercel: process.env.VERCEL,
  vercelEnv: process.env.VERCEL_ENV,
  databaseEnv: process.env.DATABASE_ENV,
  allowProduction: process.env.ALLOW_PRODUCTION_DB,
  databaseUrl: process.env.DATABASE_URL,
});
if (!verdict.ok || verdict.reason !== "declared-dev") {
  throw new Error(
    "The database suite runs only against a database declared with " +
      "DATABASE_ENV=development, never on Vercel and never under " +
      `ALLOW_PRODUCTION_DB. db/guard.ts said: ${
        verdict.ok ? verdict.reason : verdict.message
      }`,
  );
}
if ((process.env.ALLOW_PRODUCTION_DB ?? "").trim() !== "") {
  throw new Error("Unset ALLOW_PRODUCTION_DB before running the database suite.");
}
