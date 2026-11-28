import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { checkDatabaseSafety } from "@/db/guard";

/**
 * The walls tests/db/setup.ts puts up, asserted from inside a test file —
 * which is where they have to hold. A wall that only stood in the setup
 * module's own scope (a mock that did not reach the test's imports, say)
 * would let every other file here send real mail while setup reported
 * success.
 */
describe("the database suite cannot send mail", () => {
  it("runs with no Resend key", () => {
    expect(process.env.RESEND_API_KEY).toBeUndefined();
  });

  it("cannot construct a Resend client even if a key came back", async () => {
    const { Resend } = await import("resend");
    expect(() => new Resend("re_would_be_real")).toThrow(/database suite reached the Resend SDK/);
  });
});

describe("the database suite cannot reach Clerk", () => {
  it("refuses any Clerk call", async () => {
    const clerk = await import("@clerk/nextjs/server");
    expect(() => clerk.auth()).toThrow(/database suite reached Clerk/);
  });
});

describe("the database is a declared development one", () => {
  it("passes db/guard.ts as development, not as Vercel or the production override", () => {
    expect(
      checkDatabaseSafety({
        vercel: process.env.VERCEL,
        vercelEnv: process.env.VERCEL_ENV,
        databaseEnv: process.env.DATABASE_ENV,
        allowProduction: process.env.ALLOW_PRODUCTION_DB,
        databaseUrl: process.env.DATABASE_URL,
      }),
    ).toEqual({ ok: true, reason: "declared-dev" });
  });

  it("and connects", async () => {
    const { db } = await import("@/db");
    const res = await db.execute(sql`SELECT 1 AS one`);
    expect(res.rows).toEqual([{ one: 1 }]);
  });
});
