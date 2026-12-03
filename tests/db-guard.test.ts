import { describe, it, expect } from "vitest";
import {
  checkDatabaseSafety,
  commandTouchesDatabase,
  assertDatabaseIsSafeForCommand,
  type GuardEnv,
} from "../db/guard";

/**
 * A guard nobody can test is a guard nobody can trust — and this one's whole
 * job is to fail CLOSED. The tests that matter are the ones proving it refuses,
 * because a guard that quietly waves everything through looks identical to a
 * working one right up until the moment it matters.
 */

const PROD_URL =
  "postgresql://user:secret@ep-cool-glade-12345.eu-central-1.aws.neon.tech/neondb?sslmode=require";

/** A laptop by default: no Vercel signal, a production URL, nothing declared. */
const env = (over: Partial<GuardEnv> = {}): GuardEnv => ({
  vercelEnv: undefined,
  databaseUrl: PROD_URL,
  ...over,
});

describe("refusing by default", () => {
  it("refuses an undeclared database", () => {
    // The state that produced the problem: .env.local with a production URL
    // and nothing saying so. Silence must not be permission.
    const r = checkDatabaseSafety(env());
    expect(r.ok).toBe(false);
  });

  it("refuses even when DATABASE_URL is unset", () => {
    // A missing URL is not a safe one — db/index.ts has its own error for
    // that, and this guard must not accidentally authorise the empty case.
    expect(checkDatabaseSafety(env({ databaseUrl: undefined })).ok).toBe(false);
  });

  it.each([
    ["production", "production"],
    ["prod", "prod"],
    ["dev-ish but wrong", "develop"],
    ["empty", ""],
    ["whitespace", "   "],
  ])("refuses DATABASE_ENV=%s", (_label, databaseEnv) => {
    expect(checkDatabaseSafety(env({ databaseEnv })).ok).toBe(false);
  });

  it("refuses a truthy-looking but non-'1' override", () => {
    // "true"/"yes" would be a plausible thing to type and must not work, or
    // the override becomes ambient rather than deliberate.
    expect(checkDatabaseSafety(env({ allowProduction: "true" })).ok).toBe(false);
    expect(checkDatabaseSafety(env({ allowProduction: "yes" })).ok).toBe(false);
    expect(checkDatabaseSafety(env({ allowProduction: "0" })).ok).toBe(false);
  });
});

describe("allowing deliberately", () => {
  it("allows on Vercel, where production IS the right database", () => {
    const r = checkDatabaseSafety(env({ vercel: "1" }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.reason).toBe("vercel");
  });

  it("allows when only VERCEL_ENV is set, not VERCEL", () => {
    // Two independent deploy signals on purpose: this guard runs during
    // db:migrate in the Vercel build, and a guard that can break the deploy is
    // worse than the problem it solves. Neither var is ever set on a laptop.
    const r = checkDatabaseSafety(env({ vercelEnv: "production" }));
    expect(r.ok).toBe(true);
  });

  it("is not fooled by an empty VERCEL_ENV", () => {
    expect(checkDatabaseSafety(env({ vercelEnv: "" })).ok).toBe(false);
    expect(checkDatabaseSafety(env({ vercelEnv: "  " })).ok).toBe(false);
  });

  it("allows a declared development database", () => {
    const r = checkDatabaseSafety(env({ databaseEnv: "development" }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.reason).toBe("declared-dev");
  });

  it("is case- and whitespace-tolerant on the declaration", () => {
    expect(checkDatabaseSafety(env({ databaseEnv: " Development " })).ok).toBe(
      true,
    );
  });

  it("allows an explicit one-command override", () => {
    const r = checkDatabaseSafety(env({ allowProduction: "1" }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.reason).toBe("explicit-override");
  });
});

describe("a Vercel deployment that is not production", () => {
  // Until 2 Dec 2026 Preview shared Production's DATABASE_URL and every
  // preview build ran db:migrate, so every pushed branch migrated production.
  // Preview has its own database now; this makes it say so.
  const preview = (over: Partial<GuardEnv> = {}) =>
    env({ vercel: "1", vercelEnv: "preview", ...over });

  it("refuses a preview that declares nothing", () => {
    const r = checkDatabaseSafety(preview());
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.message).toMatch(/Vercel preview deployment/);
  });

  it.each([
    ["production", "production"],
    ["prod", "prod"],
    ["empty", ""],
    ["whitespace", "   "],
    ["dev-ish but wrong", "stage"],
  ])("refuses a preview declaring DATABASE_ENV=%s", (_label, databaseEnv) => {
    expect(checkDatabaseSafety(preview({ databaseEnv })).ok).toBe(false);
  });

  it("does not take the laptop override", () => {
    // ALLOW_PRODUCTION_DB=1 is one deliberate command on a laptop. Set in a
    // Vercel environment it would be on for every build and every request.
    expect(checkDatabaseSafety(preview({ allowProduction: "1" })).ok).toBe(false);
  });

  it("treats a Vercel development deployment like a preview", () => {
    expect(checkDatabaseSafety(env({ vercelEnv: "development" })).ok).toBe(false);
    expect(
      checkDatabaseSafety(env({ vercelEnv: "development", databaseEnv: "development" })).ok,
    ).toBe(true);
  });

  it.each(["staging", "development", " Staging "])(
    "allows a preview declaring DATABASE_ENV=%s",
    (databaseEnv) => {
      expect(checkDatabaseSafety(preview({ databaseEnv }))).toEqual({
        ok: true,
        reason: "vercel-preview",
      });
    },
  );

  it("never reports a preview as declared-dev, which the real-SQL suite requires", () => {
    // tests/db/setup.ts runs the suite only on "declared-dev" and promises
    // that is never on Vercel.
    const r = checkDatabaseSafety(preview({ databaseEnv: "development" }));
    expect(r.ok && r.reason).toBe("vercel-preview");
  });

  it("still allows production with nothing declared", () => {
    expect(checkDatabaseSafety(env({ vercel: "1", vercelEnv: "production" }))).toEqual({
      ok: true,
      reason: "vercel",
    });
  });

  it("lets the staging build's db:migrate through the check drizzle.config.ts runs, and no other preview's", () => {
    // drizzle.config.ts passes process.env to this wrapper before
    // drizzle-kit connects. vercelEnv being a required field is what makes
    // that file (and db/index.ts) fail to compile if it stops passing it.
    const argv = ["node", "drizzle-kit", "migrate"];
    expect(() =>
      assertDatabaseIsSafeForCommand(preview({ databaseEnv: "staging" }), argv),
    ).not.toThrow();
    expect(() => assertDatabaseIsSafeForCommand(preview(), argv)).toThrow(
      /Refusing to connect/,
    );
  });

  it("names the deployment and the fix, and never prints the password", () => {
    const r = checkDatabaseSafety(preview({ databaseEnv: "production" }));
    const m = r.ok ? "" : r.message;
    expect(m).toContain("ep-cool-glade-12345");
    expect(m).toMatch(/DATABASE_ENV {2}production/);
    expect(m).toMatch(/DATABASE_ENV=staging/);
    expect(m).not.toContain("secret");
    expect(m).not.toContain(PROD_URL);
  });
});

describe("the refusal message", () => {
  const message = () => {
    const r = checkDatabaseSafety(env());
    return r.ok ? "" : r.message;
  };

  it("never prints the password", () => {
    // This message exists to be pasted into a terminal, a CI log, or a
    // screenshot attached to a question. A connection string carries
    // credentials; host and database name are enough to identify it.
    expect(message()).not.toContain("secret");
    expect(message()).not.toContain(PROD_URL);
  });

  it("still identifies WHICH database was refused", () => {
    // Refusing without saying what was refused makes the guard feel broken
    // rather than protective.
    expect(message()).toContain("ep-cool-glade-12345");
    expect(message()).toContain("/neondb");
  });

  it("says how to fix it, both ways", () => {
    const m = message();
    expect(m).toMatch(/DATABASE_ENV=development/);
    expect(m).toMatch(/ALLOW_PRODUCTION_DB=1/);
    expect(m).toMatch(/branch/i);
  });

  it("handles an unparseable URL without throwing", () => {
    const r = checkDatabaseSafety(env({ databaseUrl: "not a url at all" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("unparseable");
  });
});

describe("which drizzle-kit commands are guarded", () => {
  // A false positive here is worse than no guard: it teaches you to type
  // ALLOW_PRODUCTION_DB=1 for harmless commands until it stops meaning
  // anything, and then you type it for db:push.
  it.each(["generate", "check", "up"])(
    "does NOT guard %s — it never opens a connection",
    (cmd) => {
      expect(commandTouchesDatabase(["node", "drizzle-kit", cmd])).toBe(false);
    },
  );

  it.each(["migrate", "push", "studio", "pull", "introspect"])(
    "guards %s",
    (cmd) => {
      expect(commandTouchesDatabase(["node", "drizzle-kit", cmd])).toBe(true);
    },
  );

  it("guards an unrecognised subcommand", () => {
    // Default GUARDED, so a subcommand added by a future drizzle-kit version
    // is protected until somebody deliberately decides otherwise.
    expect(commandTouchesDatabase(["node", "drizzle-kit", "teleport"])).toBe(true);
  });

  it("guards a bare invocation with no subcommand", () => {
    expect(commandTouchesDatabase(["node", "drizzle-kit"])).toBe(true);
  });

  it("skips the guard for the offline command via the wrapper", () => {
    // The whole point, end to end: production URL, nothing declared, and it
    // still does not throw for `generate`.
    expect(() =>
      assertDatabaseIsSafeForCommand(
        env({ databaseUrl: "postgresql://u:p@prod.neon.tech/db" }),
        ["node", "drizzle-kit", "generate"],
      ),
    ).not.toThrow();

    expect(() =>
      assertDatabaseIsSafeForCommand(
        env({ databaseUrl: "postgresql://u:p@prod.neon.tech/db" }),
        ["node", "drizzle-kit", "push"],
      ),
    ).toThrow(/Refusing to connect/);
  });
});
