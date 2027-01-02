import { createSign, generateKeyPairSync } from "node:crypto";
import { verifyToken } from "@clerk/backend";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authorizedParties } from "@/lib/authorized-parties";

/**
 * Which addresses a sign-in may come from (lib/authorized-parties.ts).
 *
 * Staging was never on the list, so Clerk refused every session made there:
 * nobody could get past the sign-in page (Jordan, 2 Jan 2027: "i cant get to
 * the dashboard on that link").
 *
 * Asked of Clerk's own token check, with the options proxy.ts really passes,
 * so this fails if the list is right and nothing uses it.
 */

const STAGING = "postbox-git-staging-example.vercel.app";
const THIS_BUILD = "postbox-abc123-example.vercel.app";

const passed = vi.hoisted(() => ({ options: null as { authorizedParties?: string[] } | null }));
vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware: (_handler: unknown, options: { authorizedParties?: string[] }) => {
    passed.options = options;
    return () => undefined;
  },
  createRouteMatcher: () => () => false,
}));

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwtKey = publicKey.export({ type: "spki", format: "pem" }).toString();

/** A session token as Clerk makes one for a browser at `origin`. */
function sessionFrom(origin: string): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = [
    part({ alg: "RS256", typ: "JWT", kid: "ins_test" }),
    part({ azp: origin, sub: "user_test", sid: "sess_test", iss: "https://clerk.example", iat: now, nbf: now - 10, exp: now + 60 }),
  ].join(".");
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url")}`;
}

/** Whether proxy.ts, started with this environment, lets a session from `origin` in. */
async function letsIn(origin: string, env: Record<string, string>): Promise<boolean> {
  vi.resetModules();
  passed.options = null;
  for (const name of ["VERCEL_ENV", "VERCEL_BRANCH_URL", "VERCEL_URL"]) vi.stubEnv(name, env[name]);
  await import("@/proxy");
  const { authorizedParties } = passed.options as unknown as { authorizedParties: string[] };
  expect(authorizedParties.length, "an empty list lets every address in").toBeGreaterThan(0);
  try {
    const claims = await verifyToken(sessionFrom(origin), { jwtKey, authorizedParties });
    expect(claims.sub).toBe("user_test");
    return true;
  } catch (error) {
    // Refused for the address, and not because the token is a bad one.
    expect(String((error as { reason?: string }).reason)).toBe("token-invalid-authorized-parties");
    return false;
  }
}

afterEach(() => vi.unstubAllEnvs());

describe("on staging", () => {
  const env = { VERCEL_ENV: "preview", VERCEL_BRANCH_URL: STAGING, VERCEL_URL: THIS_BUILD };

  it("a sign-in at staging's own address gets in", async () => {
    expect(await letsIn(`https://${STAGING}`, env)).toBe(true);
  });
  it("so does one at the address of this one build", async () => {
    expect(await letsIn(`https://${THIS_BUILD}`, env)).toBe(true);
  });
  it.each(["https://somebody-else.vercel.app", `http://${STAGING}`])("one from %s does not", async (origin) => {
    expect(await letsIn(origin, env)).toBe(false);
  });
  it("a missing address adds nothing", async () => {
    expect(await letsIn("https://undefined", { VERCEL_ENV: "preview" })).toBe(false);
    expect(await letsIn("https://", { VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "" })).toBe(false);
  });
});

describe("in production", () => {
  // Vercel gives a production build addresses of its own too.
  const env = { VERCEL_ENV: "production", VERCEL_BRANCH_URL: STAGING, VERCEL_URL: THIS_BUILD };

  it("a sign-in at postbox.help gets in", async () => {
    expect(await letsIn("https://postbox.help", env)).toBe(true);
  });
  it.each([STAGING, THIS_BUILD])("one at %s does not", async (host) => {
    expect(await letsIn(`https://${host}`, env)).toBe(false);
  });
  it("the list is these three and no more", () => {
    expect(authorizedParties(env)).toEqual(["https://postbox.help", "http://localhost:3000", "http://localhost:8080"]);
  });
});

it.each([undefined, "", "Production", "development"])("only a preview adds its addresses, not VERCEL_ENV=%s", (VERCEL_ENV) => {
  const env = { VERCEL_ENV, VERCEL_BRANCH_URL: STAGING, VERCEL_URL: THIS_BUILD };
  expect(authorizedParties(env)).toEqual(authorizedParties({ VERCEL_ENV: "production" }));
});

it("a laptop still gets in at localhost", async () => {
  expect(await letsIn("http://localhost:3000", {})).toBe(true);
});
