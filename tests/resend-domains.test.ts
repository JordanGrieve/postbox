import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resendDomains } from "@/lib/resend-domains";

/**
 * lib/resend-domains.ts through Resend's real SDK, with only the network stood
 * in for. So what is checked is what Resend would be sent, and what its own
 * words come back as.
 */

vi.mock("server-only", () => ({}));

type Answer = { status?: number; body?: unknown };

const asked: { method: string; path: string; body: unknown }[] = [];
let answers: Answer[] = [];

const refusal = (statusCode: number, message: string, name = "validation_error"): Answer => ({
  status: statusCode,
  body: { statusCode, name, message },
});

const RECORD = { record: "SPF", name: "send", type: "MX", ttl: "Auto", value: "feedback-smtp.example", priority: 10 };
const domain = (id: string, status = "not_started") => ({
  id,
  name: "shop.example.com",
  status,
  // As Resend writes it, which is not quite the way its SDK's own notes say.
  created_at: "2027-01-01 23:27:29.576843+00",
  records: [{ ...RECORD, status: "pending" }],
});
const OUR_RECORD = { type: "MX", name: "send", value: "feedback-smtp.example", priority: 10, found: false };

beforeEach(() => {
  asked.length = 0;
  answers = [];
  for (const level of ["warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push({
      method: init.method!,
      path: url.replace("https://api.resend.com", ""),
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const answer = answers.shift();
    if (!answer) throw new Error("the network is down");
    return Response.json(answer.body ?? {}, { status: answer.status ?? 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const resend = () => resendDomains("re_test");

describe("adding a domain", () => {
  it("asks for one that only sends, in Ireland, with nothing tracked", async () => {
    answers = [{ body: domain("dom_1") }];
    expect(await resend().create("shop.example.com")).toEqual({
      ok: true,
      domain: { id: "dom_1", name: "shop.example.com", status: "not_started", records: [OUR_RECORD] },
    });
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/domains",
        body: {
          name: "shop.example.com",
          region: "eu-west-1",
          // Receiving would ask for an MX record on the domain itself, and the
          // shop's own email would stop arriving.
          capabilities: { sending: "enabled", receiving: "disabled" },
          open_tracking: false,
          click_tracking: false,
        },
      },
    ]);
  });

  it.each([
    ["registered", refusal(403, "The shop.example.com domain has been registered already.")],
    ["invalid", refusal(422, "The `name` field is not a valid domain.")],
    ["full", refusal(403, "You have reached the domain limit of your plan. Upgrade to add more.")],
    ["unavailable", refusal(429, "Too many requests.", "rate_limit_exceeded")],
    ["unavailable", { status: 502, body: "<html>" }],
  ])("is refused as %s", async (reason, answer) => {
    answers = [answer];
    expect(await resend().create("shop.example.com")).toEqual({ ok: false, reason });
  });

  it("says in the log why, when it is not the address that was wrong", async () => {
    answers = [
      refusal(403, "You have reached the domain limit of your plan. Upgrade to add more."),
      refusal(403, "This API key is restricted to only send emails"),
    ];
    await resend().create("shop.example.com");
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^\[sending-domain\] .*no room for another domain/),
    );
    await resend().create("shop.example.com");
    expect(console.error).toHaveBeenLastCalledWith(
      expect.stringContaining("[sending-domain]"),
      expect.objectContaining({ message: expect.stringContaining("restricted") }),
    );
  });
});

describe("one domain", () => {
  it("is read by its id", async () => {
    answers = [{ body: domain("dom_1", "verified") }];
    expect(await resend().get("dom_1")).toEqual({
      id: "dom_1",
      name: "shop.example.com",
      status: "verified",
      records: [OUR_RECORD],
    });
    expect(asked[0]).toMatchObject({ method: "GET", path: "/domains/dom_1" });
  });

  it("is null once Resend does not have it, and only then", async () => {
    answers = [refusal(404, "Domain not found", "not_found"), refusal(500, "Oops", "internal_server_error")];
    expect(await resend().get("dom_1")).toBeNull();
    await expect(resend().get("dom_1")).rejects.toThrow(/Oops/);
  });

  it("is looked for when asked, and a missing one is left for get to say", async () => {
    answers = [{ body: { id: "dom_1" } }, refusal(404, "Domain not found", "not_found"), refusal(429, "Slow down")];
    await resend().verify("dom_1");
    expect(asked[0]).toMatchObject({ method: "POST", path: "/domains/dom_1/verify" });
    await resend().verify("dom_1");
    await expect(resend().verify("dom_1")).rejects.toThrow(/Slow down/);
  });

  it("is gone when Resend removed it or never had it, and not when it refused", async () => {
    answers = [{ body: { id: "dom_1", deleted: true } }, refusal(404, "Domain not found"), refusal(401, "No")];
    expect(await resend().remove("dom_1")).toBe(true);
    expect(asked[0]).toMatchObject({ method: "DELETE", path: "/domains/dom_1" });
    expect(await resend().remove("dom_1")).toBe(true);
    expect(await resend().remove("dom_1")).toBe(false);
  });
});

describe("the whole list", () => {
  it("is every page of it", async () => {
    const createdAt = new Date("2027-01-01T23:27:29.576Z");
    answers = [
      { body: { object: "list", has_more: true, data: [domain("dom_1", "verified"), domain("dom_2", "pending")] } },
      { body: { object: "list", has_more: false, data: [domain("dom_3", "failed")] } },
    ];
    expect(await resend().list()).toEqual([
      { id: "dom_1", name: "shop.example.com", status: "verified", createdAt },
      { id: "dom_2", name: "shop.example.com", status: "pending", createdAt },
      { id: "dom_3", name: "shop.example.com", status: "failed", createdAt },
    ]);
    expect(asked.map((a) => a.path)).toEqual(["/domains?limit=100", "/domains?limit=100&after=dom_2"]);
  });

  it("is never half of it, which would read as domains that have gone", async () => {
    answers = [
      { body: { object: "list", has_more: true, data: [domain("dom_1", "verified")] } },
      refusal(500, "Oops", "internal_server_error"),
    ];
    await expect(resend().list()).rejects.toThrow(/Oops/);
  });
});

describe("the page that adds the records", () => {
  const link = (over: object = {}) => ({
    body: {
      supported: true,
      dns_provider: "godaddy",
      links: [
        { purpose: "tracking", url: "https://dns.example.com/tracking" },
        { purpose: "mail", url: "https://dns.example.com/mail" },
      ],
      ...over,
    },
  });

  it("is the one for email", async () => {
    answers = [link()];
    expect(await resend().connectLink("dom_1")).toEqual({
      provider: "godaddy",
      url: "https://dns.example.com/mail",
    });
    expect(asked[0]).toMatchObject({ method: "GET", path: "/domains/dom_1/connect-link" });
  });

  it.each([
    ["the DNS provider has none", { body: { supported: false } }],
    ["it is not supported, whatever else came with it", link({ supported: false })],
    ["nobody says whose it is", link({ dns_provider: undefined })],
    ["there is no link for email", link({ links: [{ purpose: "tracking", url: "https://dns.example.com/t" }] })],
    ["it is not https", link({ links: [{ purpose: "mail", url: "http://dns.example.com/mail" }] })],
    ["it is not a page at all", link({ links: [{ purpose: "mail", url: "javascript:alert(1)" }] })],
    ["Resend would not say", refusal(500, "Oops", "internal_server_error")],
  ])("is nothing when %s", async (_why, answer) => {
    answers = [answer];
    expect(await resend().connectLink("dom_1")).toBeNull();
  });
});

it("gives up on a Resend that never answers, whatever it was asked", async () => {
  const waits: number[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    waits.push(ms);
    return AbortSignal.abort(new DOMException("Timed out", "TimeoutError"));
  });
  // Hangs unless it is told when to stop.
  vi.stubGlobal(
    "fetch",
    (_url: string, { signal }: RequestInit) =>
      new Promise((_, reject) => {
        if (signal?.aborted) reject(signal.reason);
      }),
  );
  expect(await resend().create("shop.example.com")).toEqual({ ok: false, reason: "unavailable" });
  await expect(resend().get("dom_1")).rejects.toThrow();
  await expect(resend().verify("dom_1")).rejects.toThrow();
  await expect(resend().list()).rejects.toThrow();
  expect(await resend().remove("dom_1")).toBe(false);
  expect(await resend().connectLink("dom_1")).toBeNull();
  // "Check now" makes up to five of these, and its route has sixty seconds.
  expect(waits).toEqual(Array.from({ length: 6 }, () => 10_000));
});
