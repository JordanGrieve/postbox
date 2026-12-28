import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { svixHeaders, svixSecret } from "./svix-signature";

/**
 * Who may tell us what happened to an email. The route is public and it
 * writes, so the signature is all the authorisation there is: anybody past it
 * can mark mail delivered, or stop a client writing to their customers.
 *
 * What it writes is tests/db/resend-webhook.test.ts. A caller who is let in is
 * answered "Bad payload" here, because the body is deliberately not JSON.
 */

const { POST } = await import("@/app/api/webhooks/resend/route");

const OWN = svixSecret("delivery-endpoint");
const INBOUND = svixSecret("inbound-endpoint");
const BODY = "not json";
const LET_IN = "Bad payload";
const REFUSED = "Bad signature";

async function deliver(headers: Record<string, string>, body = BODY) {
  const res = await POST(
    new Request("https://postbox.test/api/webhooks/resend", { method: "POST", headers, body }),
  );
  return { status: res.status, said: await res.text() };
}

beforeEach(() => {
  vi.stubEnv("RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET", OWN);
  vi.stubEnv("RESEND_WEBHOOK_SIGNING_SECRET", INBOUND);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("accepts the body Resend signed, with this endpoint's own secret", async () => {
  expect(await deliver(svixHeaders(OWN, BODY))).toEqual({ status: 400, said: LET_IN });
});

it("refuses a missing, foreign, stale or altered signature", async () => {
  const refused = { status: 400, said: REFUSED };
  expect(await deliver({})).toEqual(refused);
  expect(await deliver(svixHeaders(svixSecret("somebody else"), BODY))).toEqual(refused);
  // Resend issues one secret per endpoint; the inbound one is not this one's.
  expect(await deliver(svixHeaders(INBOUND, BODY))).toEqual(refused);
  expect(await deliver(svixHeaders(OWN, BODY, 600))).toEqual(refused);
  expect(await deliver(svixHeaders(OWN, BODY), `${BODY}, changed`)).toEqual(refused);
});

it("answers 200 to what it has no use for, or Resend retries and switches the endpoint off", async () => {
  for (const event of [
    { type: "email.opened", data: { email_id: "re_unknown" } },
    { type: "email.invented_tomorrow", data: { email_id: "re_unknown" } },
    { type: "email.delivered", data: {} },
    {},
  ]) {
    const body = JSON.stringify(event);
    expect((await deliver(svixHeaders(OWN, body), body)).status, body).toBe(200);
  }
});

it("with no secret set, refuses everything rather than trusting it", async () => {
  vi.stubEnv("RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET", undefined);
  vi.stubEnv("RESEND_WEBHOOK_SIGNING_SECRET", undefined);
  expect((await deliver(svixHeaders(OWN, BODY))).status).toBe(503);
});
