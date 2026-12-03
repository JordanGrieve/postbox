/**
 * Loads env vars for CLI scripts (seed, migrations). Next.js loads
 * .env.local automatically at runtime, so this is only imported by scripts.
 * Import this BEFORE ./index so DATABASE_URL is present when the pool builds.
 */
import { config } from "dotenv";

// quiet: dotenv 18 writes its "injected env" line to stderr, and a script's
// stderr is for errors (tests/local-proxy.test.ts asserts it stays empty).
config({ path: ".env.local", quiet: true });
config({ quiet: true }); // fall back to .env
