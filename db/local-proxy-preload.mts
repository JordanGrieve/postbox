/**
 * Loaded into drizzle-kit's process by `npm run db:local:migrate`, before
 * drizzle-kit runs, so its migrations reach the Docker database.
 *
 * ── WHY drizzle-kit NEEDS THIS AND THE APP DOES NOT ──
 * db/index.ts points the driver at the local proxy itself. drizzle-kit never
 * imports db/index.ts: it opens its own Pool, over a WebSocket, from the
 * driver's ES module build. The driver keeps `neonConfig` per build, so a
 * setting made through require() (which is how drizzle.config.ts is loaded)
 * never reaches the copy drizzle-kit uses. This file is an ES module
 * imported before drizzle-kit starts, so its `neonConfig` IS that copy.
 *
 * `npm run db:migrate` is untouched: it is what the production and staging
 * builds run (scripts/vercel-build.mjs), and nothing here should be on that
 * path.
 *
 * ── LOCAL ONLY ──
 * It refuses to go on unless DATABASE_URL is the Docker database, so the
 * command does what its name says. drizzle.config.ts still runs db/guard.ts
 * after this, exactly as for db:migrate.
 */
import "./env";
import { neonConfig } from "@neondatabase/serverless";
import { LOCAL_PROXY_HOST, pointAtLocalProxy } from "./local-proxy";

if (!pointAtLocalProxy(neonConfig, process.env.DATABASE_URL)) {
  console.error(
    [
      "db:local:migrate migrates the Docker database (docker-compose.yml),",
      `and DATABASE_URL does not point at it (host ${LOCAL_PROXY_HOST}).`,
      "For a Neon branch, run npm run db:migrate. See docs/DEV-DATABASE.md.",
    ].join("\n"),
  );
  process.exit(1);
}
