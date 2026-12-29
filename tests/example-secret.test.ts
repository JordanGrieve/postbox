import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

const { resolveSigningSecret } = await import("../lib/subscribe-store");

afterEach(() => vi.unstubAllEnvs());

/*
  The signing key falls back to INBOUND_WEBHOOK_SECRET. The example file's value
  is public, and until 29 Dec 2026 it was not the one the code refuses, so a
  copied file signed real links with it.
*/
describe("the example INBOUND_WEBHOOK_SECRET", () => {
  it("is never used to sign a link", () => {
    const file = readFileSync(join(process.cwd(), ".env.example"), "utf8");
    const example = /^INBOUND_WEBHOOK_SECRET="([^"]+)"$/m.exec(file)?.[1];
    expect(example, "the line is still there to read").toBeTruthy();

    vi.stubEnv("SUBSCRIBE_TOKEN_SECRET", "");
    vi.stubEnv("INBOUND_WEBHOOK_SECRET", example);
    expect(resolveSigningSecret()).toBeNull();

    vi.stubEnv("INBOUND_WEBHOOK_SECRET", "a-real-secret-of-your-own");
    expect(resolveSigningSecret()).toBe("a-real-secret-of-your-own");
  });
});
