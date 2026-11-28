import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The secret in an invite email's link (28 Nov 2026), and the route that
 * carries it from the email to the claim.
 *
 * An invite used to be claimed by a verified address alone. Now the claim
 * also needs this secret, so what has to hold:
 *  - it is unguessable, and only its hash is ever stored;
 *  - a presented secret matches only its own hash, compared in constant time,
 *    and nothing matches a missing hash (an invite sent before links);
 *  - the link's route stores it in an httpOnly cookie and sends the browser
 *    on with NOTHING in the URL, and never runs Clerk's proxy, which could
 *    copy the URL into a redirect;
 *  - a malformed value is not stored, and every request gets one answer.
 */

const tokensEqual = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tokens", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/tokens")>();
  tokensEqual.mockImplementation(real.tokensEqual);
  return { ...real, tokensEqual };
});

const {
  INVITE_COOKIE,
  hashInviteSecret,
  inviteLinkUrl,
  inviteSecretMatches,
  looksLikeInviteSecret,
  newInviteSecret,
} = await import("@/lib/invite-link");
const { GET } = await import("@/app/invite/[secret]/route");
const { INVITE_TTL_HOURS } = await import("@/lib/invite-expiry");

const SECRET = "0123456789abcdef".repeat(4);

describe("the secret", () => {
  it("is 64 hex characters (256 bits), different every time, stored only as its SHA-256", () => {
    const a = newInviteSecret();
    const b = newInviteSecret();
    expect(a.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(a.secret).not.toBe(b.secret);
    expect(a.hash).toBe(createHash("sha256").update(a.secret).digest("hex"));
    expect(a.hash).not.toBe(a.secret);
  });

  it("matches only its own hash", () => {
    const { secret, hash } = newInviteSecret();
    expect(inviteSecretMatches(secret, hash)).toBe(true);
    expect(inviteSecretMatches(newInviteSecret().secret, hash)).toBe(false);
    // Holding the stored hash is not holding the secret.
    expect(inviteSecretMatches(hash, hash)).toBe(false);
  });

  it("matches nothing when either side is missing or malformed", () => {
    const hash = hashInviteSecret(SECRET);
    expect(inviteSecretMatches(null, hash)).toBe(false);
    expect(inviteSecretMatches(undefined, hash)).toBe(false);
    expect(inviteSecretMatches("", hash)).toBe(false);
    // An invite sent before links carried a secret has no hash: unclaimable.
    expect(inviteSecretMatches(SECRET, null)).toBe(false);
    expect(inviteSecretMatches(SECRET.toUpperCase(), hash)).toBe(false);
    expect(inviteSecretMatches(`${SECRET} `, hash)).toBe(false);
  });

  it("is compared in constant time, through tokensEqual", () => {
    tokensEqual.mockClear();
    const hash = hashInviteSecret(SECRET);
    inviteSecretMatches(SECRET, hash);
    expect(tokensEqual).toHaveBeenCalledWith(hash, hash);
  });

  it("has a shape check that takes only what the generator makes", () => {
    expect(looksLikeInviteSecret(SECRET)).toBe(true);
    for (const bad of ["", "abc", SECRET.slice(1), `${SECRET}0`, SECRET.replace("a", "g"), "../sign-in"]) {
      expect(looksLikeInviteSecret(bad), bad).toBe(false);
    }
  });

  it("travels as /invite/<secret> on the app's own origin", () => {
    expect(inviteLinkUrl(SECRET)).toMatch(new RegExp(`^https?://[^/]+/invite/${SECRET}$`));
  });
});

async function open(secret: string) {
  return GET(new Request(`https://postbox.help/invite/${secret}`), {
    params: Promise.resolve({ secret }),
  });
}

describe("GET /invite/<secret>", () => {
  it("puts the secret in an httpOnly, lax, path-wide cookie that lasts as long as an invite can", async () => {
    const res = await open(SECRET);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${INVITE_COOKIE}=${SECRET}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toContain(`Max-Age=${INVITE_TTL_HOURS * 60 * 60}`);
  });

  it("sends the browser to sign-up with nothing in the URL, uncached and with no referrer", async () => {
    const res = await open(SECRET);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/sign-up");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("stores nothing for a malformed secret, and answers it the same way", async () => {
    const res = await open("not-a-secret");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/sign-up");
  });

  it("neither logs nor touches the database", () => {
    const src = readFileSync(join(process.cwd(), "app", "invite", "[secret]", "route.ts"), "utf8");
    expect(src).not.toMatch(/console\./);
    expect(src).not.toMatch(/@\/db|lib\/data|lib\/workspace/);
  });
});
