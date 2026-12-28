import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { svixHeaders, svixSecret } from "./svix-signature";

/**
 * Who may post mail into the inbound webhook, asked with real requests and
 * the real signature check (lib/svix.ts). Anybody who gets past this can put
 * a made-up email in any client's inbox.
 *
 * Until 23 Dec 2026 this looked for the checks in the route's source text.
 *
 * A caller who is let in is answered 400 "Invalid JSON" here, because the body
 * is deliberately not JSON: past the door, and nothing further runs.
 */

vi.mock("@/lib/notify", () => ({ notifyWorkspace: vi.fn() }));
vi.mock("@/lib/auto-reply-send", () => ({ maybeSendAutoReply: vi.fn() }));

const { POST } = await import("@/app/api/inbound/route");

const SHARED = "inbound-auth-shared-secret";
const SIGNING = svixSecret("inbound-auth-signing-key");
const BODY = "not json";
const LET_IN = 400;

async function deliver(headers: Record<string, string> = {}, query = "", body = BODY) {
  const res = await POST(
    new Request(`https://postbox.test/api/inbound${query}`, { method: "POST", headers, body }),
  );
  return res.status;
}

/** Signed the way Resend signs, unless told otherwise. */
function signed({ secret = SIGNING, body = BODY, ageSeconds = 0 } = {}) {
  return svixHeaders(secret, body, ageSeconds);
}

beforeEach(() => {
  vi.stubEnv("INBOUND_WEBHOOK_SECRET", SHARED);
  vi.stubEnv("RESEND_WEBHOOK_SIGNING_SECRET", SIGNING);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the shared secret", () => {
  it("is accepted in the header", async () => {
    expect(await deliver({ "x-webhook-secret": SHARED })).toBe(LET_IN);
  });

  it("is refused when wrong or missing", async () => {
    expect(await deliver({ "x-webhook-secret": `${SHARED}x` })).toBe(401);
    expect(await deliver()).toBe(401);
  });

  it("is refused in the web address, where every log would keep it", async () => {
    // The ?secret= form was retired on 13 Oct 2026.
    expect(await deliver({}, `?secret=${SHARED}`)).toBe(401);
  });

  it("is refused when it is the published development default", async () => {
    vi.stubEnv("INBOUND_WEBHOOK_SECRET", "dev-secret-change-me");
    expect(await deliver({ "x-webhook-secret": "dev-secret-change-me" })).toBe(401);
  });
});

describe("Resend's signature", () => {
  it("is accepted for the body it signed", async () => {
    expect(await deliver(signed())).toBe(LET_IN);
  });

  it("is refused for a body that was changed", async () => {
    expect(await deliver(signed(), "", `${BODY}, changed`)).toBe(401);
  });

  it("is refused when made with another key", async () => {
    const secret = svixSecret("somebody else");
    expect(await deliver(signed({ secret }))).toBe(401);
  });

  it("is refused once it is old, so a captured delivery cannot be replayed", async () => {
    expect(await deliver(signed({ ageSeconds: 600 }))).toBe(401);
  });
});

it("with neither configured, refuses everything rather than accepting it", async () => {
  vi.stubEnv("INBOUND_WEBHOOK_SECRET", "");
  vi.stubEnv("RESEND_WEBHOOK_SIGNING_SECRET", "");
  expect(await deliver({ "x-webhook-secret": "" })).toBe(503);
  expect(await deliver(signed())).toBe(503);
});
