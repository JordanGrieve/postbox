import { neon, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "./schema";
import { assertDatabaseIsSafe } from "./guard";
import { pointAtLocalProxy } from "./local-proxy";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Add your Neon Postgres connection string to .env.local (see .env.example).",
  );
}

/**
 * Refuse to connect to an undeclared database from a developer's machine.
 *
 * On a Vercel production deployment it allows production, which is what
 * should be connected there. Any other Vercel deployment (staging) must
 * declare DATABASE_ENV=staging or development, or it is refused (since
 * 2 Dec 2026, when Preview stopped sharing production's DATABASE_URL).
 * Locally it demands that .env.local say which database it points at, because
 * until now it silently pointed at production and every dev server, seed
 * script and ad-hoc query ran against a live client's customer records.
 *
 * Throwing HERE rather than in each script is deliberate: this module is the
 * single chokepoint every query passes through, so there is no path that
 * forgets to ask. See ./guard.ts.
 */
assertDatabaseIsSafe({
  vercel: process.env.VERCEL,
  vercelEnv: process.env.VERCEL_ENV,
  databaseEnv: process.env.DATABASE_ENV,
  allowProduction: process.env.ALLOW_PRODUCTION_DB,
  databaseUrl: connectionString,
});

/**
 * The Docker database (docker-compose.yml) only: its connection string names
 * db.localtest.me, and the driver is sent to the proxy on this machine. Any
 * other URL, production's included, assigns nothing and leaves the driver's
 * defaults as they were. After the guard, so it only routes a connection
 * the guard has already allowed. See ./local-proxy.ts.
 */
pointAtLocalProxy(neonConfig, connectionString);

const sql = neon(connectionString);

export const db = drizzle(sql, { schema });

export { schema };
