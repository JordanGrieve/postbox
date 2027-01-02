import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/db/schema";
import { sendingDomain } from "./sending-domain-view";

/**
 * A workspace's own address (/api/workspace/sender, and its /check and
 * /connect), called for real with the database and Resend stood in for.
 * tests/db/sending-domain.test.ts has the SQL.
 */

type Store = typeof import("@/lib/sending-domain-store");
type Entitlement = Awaited<ReturnType<typeof import("@/lib/billing-query").getWorkspaceEntitlement>>;

const h = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  hasWorkspace: true,
  plan: "starter" as NonNullable<Entitlement>["plan"],
  record: vi.fn<typeof import("@/lib/operator-actions").recordOperatorAction>(),
  limit: vi.fn<typeof import("@/lib/rate-limit-store").rateLimitDurable>(),
  has: vi.fn<Store["getSendingDomain"]>(),
  set: vi.fn<Store["setSenderAddress"]>(),
  remove: vi.fn<Store["removeSendingDomain"]>(),
  check: vi.fn<Store["checkSendingDomain"]>(),
  link: vi.fn<Store["dnsSetupLink"]>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: h.userId }) }));
vi.mock("@/lib/viewer", () => ({
  activeWorkspace: async () =>
    h.hasWorkspace ? ({ id: 7 } satisfies Partial<Workspace> as Workspace) : null,
}));
vi.mock("@/lib/billing-query", () => ({
  getWorkspaceEntitlement: async () =>
    ({ plan: h.plan }) satisfies Partial<NonNullable<Entitlement>> as NonNullable<Entitlement>,
}));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: h.limit }));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: h.record }));
vi.mock("@/lib/sending-domain-store", () => ({
  getSendingDomain: h.has,
  setSenderAddress: h.set,
  removeSendingDomain: h.remove,
  checkSendingDomain: h.check,
  dnsSetupLink: h.link,
}));

// Read once, when lib/config.ts loads.
vi.stubEnv("INBOUND_EMAIL_DOMAIN", "Inbound.example.net");
vi.stubEnv("EMAIL_FROM_ADDRESS", "replies@mail.example.org");

const { PUT, DELETE } = await import("@/app/api/workspace/sender/route");
const { POST } = await import("@/app/api/workspace/sender/check/route");
const { GET } = await import("@/app/api/workspace/sender/connect/route");

const put = (body: BodyInit) =>
  PUT(new Request("https://postbox.test/api/workspace/sender", { method: "PUT", body }));
const use = (address: unknown) => put(JSON.stringify({ address }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const allowed = { ok: true, remaining: 9, limit: 10, retryAfterSeconds: 0 } as const;
const spent = { ok: false, remaining: 0, limit: 10, retryAfterSeconds: 60 } as const;

beforeEach(() => {
  h.userId = "user_1";
  h.hasWorkspace = true;
  h.plan = "starter";
  h.has.mockReset().mockResolvedValue(null);
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.record.mockReset().mockResolvedValue(null);
  h.limit.mockReset().mockResolvedValue(allowed);
  h.set.mockReset().mockResolvedValue({ ok: true, domain: sendingDomain() });
  h.remove.mockReset().mockResolvedValue(true);
  h.check.mockReset().mockResolvedValue(sendingDomain({ status: "verified" }));
  h.link.mockReset().mockResolvedValue("https://dns.example.com/mail");
});

describe("choosing an address", () => {
  it("saves it to the caller's own workspace, and gives back what to show", async () => {
    const res = await use(" Hello@Shop.Example.com ");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, domain: sendingDomain() });
    expect(h.set).toHaveBeenCalledExactlyOnceWith(7, { localPart: "hello", domain: "shop.example.com" });
  });

  it("is not for a trial, and is for everybody else, a beta tester included", async () => {
    h.plan = "trial";
    expect((await use("hello@shop.example.com")).status).toBe(403);
    expect(h.set).not.toHaveBeenCalled();
    h.plan = "beta";
    expect((await use("hello@shop.example.com")).status).toBe(200);
  });

  it("can be changed on a trial by somebody who has one already", async () => {
    h.plan = "trial";
    h.has.mockResolvedValue(sendingDomain({ status: "verified" }));
    expect((await use("orders@shop.example.com")).status).toBe(200);
    expect(h.has).toHaveBeenCalledWith(7);
  });

  it("is refused in words when it is not one, or no body came at all", async () => {
    for (const body of ["", "address=hello@shop.example.com", "null", "[]", "42", '{"address":42}', '{"address":"hello"}']) {
      const res = await put(body);
      expect(res.status, body).toBe(400);
      expect(await res.json()).toEqual({ error: expect.stringMatching(/email address/) });
    }
    expect(h.set).not.toHaveBeenCalled();
    expect(h.limit, "a typing mistake used up one of the ten").not.toHaveBeenCalled();
  });

  it("is never one of Postbox's own, wherever that is set", async () => {
    for (const domain of ["postbox.help", "mail.postbox.help", "inbound.example.net", "mail.example.org"]) {
      const res = await use(`hello@${domain}`);
      expect(res.status, domain).toBe(400);
      expect(await res.json()).toEqual({ error: expect.stringContaining("Postbox’s own") });
    }
    expect(h.set).not.toHaveBeenCalled();
  });

  it.each([
    ["has_another", 409, /Remove that one first/],
    ["taken", 409, /Get in touch/],
    ["invalid", 400, /Check the spelling/],
    ["full", 503, /^(?!.*Try again).*Get in touch/],
    ["unavailable", 503, /Try again in a few minutes/],
  ] as const)("says what to do when it is refused as %s", async (reason, status, words) => {
    h.set.mockResolvedValue({ ok: false, reason });
    const res = await use("hello@shop.example.com");
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: expect.stringMatching(words) });
  });

  it("is a sentence and not a crash when Resend cannot be asked", async () => {
    h.set.mockRejectedValue(new Error("Missing API key"));
    const res = await use("hello@shop.example.com");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/Try again in a few minutes/) });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("[sending-domain]"), expect.any(Error));
  });

  it("tells us, and not only them, when somebody else has the domain", async () => {
    h.set.mockResolvedValue({ ok: false, reason: "taken" });
    await use("hello@shop.example.com");
    expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("its domain is taken"), 7);
    h.set.mockResolvedValue({ ok: false, reason: "has_another" });
    await use("hello@shop.example.com");
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("is recorded first when it is an operator, with the domain and not the address", async () => {
    await use("hello@shop.example.com");
    expect(h.record).toHaveBeenCalledExactlyOnceWith(
      "operator_settings_changed",
      "Website & email: own address at shop.example.com",
    );
    expect(h.record.mock.invocationCallOrder[0]).toBeLessThan(h.set.mock.invocationCallOrder[0]!);
  });
});

describe("going back to Postbox's address", () => {
  it("removes the caller's own, and is no error when there is none", async () => {
    expect((await DELETE()).status).toBe(200);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(7);
    expect(h.record).toHaveBeenCalledExactlyOnceWith(
      "operator_settings_changed",
      "Website & email: own address removed",
    );
    h.remove.mockResolvedValue(false);
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("checking now", () => {
  it("gives back how it looks now", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, domain: sendingDomain({ status: "verified" }) });
    expect(h.check).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("says so when there is nothing to check, or Resend does not answer", async () => {
    h.check.mockResolvedValue(null);
    const none = await POST();
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: expect.stringContaining("no address") });
    h.check.mockRejectedValue(new Error("Resend did not check the domain"));
    const silent = await POST();
    expect(silent.status).toBe(503);
    expect(await silent.json()).toEqual({ error: expect.stringMatching(/Try again in a few minutes/) });
  });
});

describe("having the records added", () => {
  const goesTo = async () => {
    const res = await GET();
    expect(res.status).toBe(303);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    return res.headers.get("Location");
  };

  it("goes to the DNS provider's page, and back to our settings without one", async () => {
    expect(await goesTo()).toBe("https://dns.example.com/mail");
    expect(h.link).toHaveBeenCalledExactlyOnceWith(7);
    h.link.mockResolvedValue(null);
    expect(await goesTo()).toBe("/settings/website");
    h.link.mockRejectedValue(new Error("Missing API key"));
    expect(await goesTo()).toBe("/settings/website");
  });

  it("does not ask Resend again once there have been too many", async () => {
    h.limit.mockResolvedValue(spent);
    expect(await goesTo()).toBe("/settings/website");
    expect(h.link).not.toHaveBeenCalled();
  });
});

describe("all of them", () => {
  const CALLS = [
    ["PUT", () => use("hello@shop.example.com"), h.set],
    ["DELETE", () => DELETE(), h.remove],
    ["check", () => POST(), h.check],
    ["connect", () => GET(), h.link],
  ] as const;

  it.each(CALLS)("%s does nothing for somebody signed out, or in no workspace", async (_name, call, work) => {
    h.hasWorkspace = false;
    expect((await call()).status).toBe(400);
    h.userId = null;
    expect((await call()).status).toBe(401);
    expect(work).not.toHaveBeenCalled();
  });

  it.each(CALLS.slice(0, 2))("%s does nothing for an operator it cannot record", async (_name, call, work) => {
    h.record.mockResolvedValue("Couldn’t record that.");
    expect((await call()).status).toBe(503);
    expect(work).not.toHaveBeenCalled();
  });

  it("are counted by workspace, and adding one is the scarce thing", async () => {
    for (const [, call] of CALLS) await call();
    expect(h.limit.mock.calls).toEqual([
      ["sender:7", { max: 10, windowMs: HOUR }],
      ["sender-remove:7", { max: 10, windowMs: HOUR }],
      ["sender-check:7", { max: 4, windowMs: MINUTE }],
      ["sender-connect:7", { max: 4, windowMs: MINUTE }],
    ]);
    h.set.mockClear();
    h.remove.mockClear();
    h.check.mockClear();
    h.limit.mockResolvedValue(spent);
    expect((await use("hello@shop.example.com")).status).toBe(429);
    expect((await DELETE()).status).toBe(429);
    expect((await POST()).status).toBe(429);
    for (const work of [h.set, h.remove, h.check]) expect(work).not.toHaveBeenCalled();
  });
});
