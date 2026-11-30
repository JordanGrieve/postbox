import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Workspace } from "../db/schema";
import type { RateLimitResult } from "../lib/rate-limit";
import type { ImportPreview, ImportResult } from "../lib/subscriber-import";
import type { runImport as RunImport } from "../lib/subscriber-import-store";
import { makeZip } from "./stubs/make-zip";

/**
 * POST /api/subscribers/import, driven for real.
 *
 * The route, the CSV reader, the classifier and the limits all run as they
 * ship. Only the IO is stood in: the two reads analyseImport takes as
 * injected dependencies (what the workspace already holds, how many are
 * subscribed), and runImport, whose input is what this file asserts on. No
 * fake database: the write's SQL is checked by rendering it, in
 * tests/subscriber-import-store.test.ts.
 */

const h = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  viewer: vi.fn(),
  rate: vi.fn(),
  record: vi.fn(),
  entitlement: vi.fn(),
  runImport: vi.fn(),
  existing: [] as string[],
  suppressed: [] as string[],
  subscribed: 0,
  importedToday: 0,
  order: [] as string[],
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: h.userId }) }));
vi.mock("@/lib/viewer", () => ({ resolveViewer: h.viewer }));
vi.mock("@/lib/rate-limit-store", () => ({ rateLimitDurable: h.rate }));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: h.record }));
vi.mock("@/lib/billing-query", () => ({ getWorkspaceEntitlement: h.entitlement }));
vi.mock("@/lib/config", () => ({ PUBLIC_CONTACT_EMAIL: "hello@postbox.help" }));

/*
  Nothing on this path may send mail: no welcome email for imported people,
  no confirmation, nothing through the campaign deliverer. These factories
  throw, so if the route or anything it imports ever loads one of these
  modules, this whole file fails to import.
*/
vi.mock("@/lib/welcome-store", () => {
  throw new Error("the import loaded the welcome email");
});
vi.mock("@/lib/email", () => {
  throw new Error("the import loaded the transactional mailer");
});
vi.mock("@/lib/deliver", () => {
  throw new Error("the import loaded the campaign deliverer");
});

vi.mock("@/lib/subscriber-import-store", async () => {
  const real = await vi.importActual<typeof import("../lib/subscriber-import-store")>(
    "../lib/subscriber-import-store",
  );
  return {
    ...real,
    analyseImport: (...args: Parameters<typeof real.analyseImport>) =>
      real.analyseImport(args[0], args[1], args[2], {
        knownAddresses: async () => ({
          existing: new Set(h.existing),
          suppressed: new Set(h.suppressed),
        }),
        subscribedCount: async () => h.subscribed,
        selfServeImportedToday: async () => h.importedToday,
      }),
    runImport: h.runImport,
  };
});

import { POST } from "../app/api/subscribers/import/route";

type Viewer = Awaited<ReturnType<typeof import("../lib/viewer").resolveViewer>>;

const ws = (plan: Workspace["plan"]) =>
  ({ id: 3, name: "Open Door Bakery", plan }) satisfies Partial<Workspace> as Workspace;

const client = (plan: Workspace["plan"] = "growth") =>
  ({
    isAdmin: false,
    email: "owner@bakery.example",
    workspace: ws(plan),
    agentEmail: "owner@bakery.example",
    agentRole: "owner",
  }) satisfies Viewer;

const operator = (plan: Workspace["plan"] = "growth") =>
  ({ isAdmin: true, email: "ops@postbox.example", workspace: ws(plan), impersonation: null }) satisfies Viewer;

const allowed = { ok: true, remaining: 10, limit: 30, retryAfterSeconds: 0 } satisfies RateLimitResult;

const MAILCHIMP =
  "Email Address,First Name,Last Name,OPTIN_TIME\n" +
  "new@example.com,New,Person,2023-04-21 11:16:57\n" +
  "Mixed@Example.com,Old,Hand,2023-04-21 11:16:57\n" +
  "blocked@example.com,Blocked,One,2023-04-21 11:16:57\n";

const csv = (text: string, name = "subscribed_members.csv") => new File([text], name, { type: "text/csv" });

function post(fields: Record<string, string | File>, headers: Record<string, string> = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return POST(new Request("http://localhost/api/subscribers/import", { method: "POST", body: fd, headers }));
}

async function previewOf(text: string): Promise<ImportPreview> {
  const res = await post({ file: csv(text) });
  expect(res.status).toBe(200);
  return (await res.json()) as ImportPreview;
}

beforeEach(() => {
  h.userId = "user_1";
  h.viewer.mockReset().mockResolvedValue(client());
  h.rate.mockReset().mockResolvedValue(allowed);
  h.order.length = 0;
  h.record.mockReset().mockImplementation(async () => {
    h.order.push("record");
    return null;
  });
  h.entitlement.mockReset().mockResolvedValue(null);
  h.runImport.mockReset().mockImplementation(async () => {
    h.order.push("write");
    return { ok: true, batchId: 7, imported: 1 } satisfies Awaited<ReturnType<typeof RunImport>>;
  });
  h.existing = ["mixed@example.com"];
  h.suppressed = ["blocked@example.com"];
  h.subscribed = 0;
  h.importedToday = 0;
});

describe("the preview", () => {
  it("classifies every row against the workspace and writes nothing", async () => {
    const p = await previewOf(MAILCHIMP);
    expect(p.counts).toEqual({ new: 1, existing: 1, suppressed: 1, source_opted_out: 0, invalid: 0, duplicate: 0 });
    expect(p.refusal).toBeNull();
    expect(p.detectedSource).toBe("mailchimp");
    expect(p.attestation).toContain("Open Door Bakery");
    expect(p.fileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(p.newWithOptInDate).toBe(1);
    expect(h.runImport).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("counts what the client already imported today against the beta cap", async () => {
    // The cap was per file, so a big list split into files got through in a
    // day (review, 28 Nov 2026). One new person on top of a full day refuses.
    h.importedToday = 1000;
    const p = await previewOf(MAILCHIMP);
    expect(p.counts.new).toBe(1);
    expect(p.refusal).toMatch(/imported 1,000 people in the last day/);
  });

  it("takes the client's column corrections, and refuses ones that do not fit", async () => {
    const res = await post({ file: csv(MAILCHIMP), mapping: JSON.stringify({ email: 0, fullName: 1 }) });
    const p = (await res.json()) as ImportPreview;
    expect(p.mapping).toEqual({ email: 0, fullName: 1 });
    const bad = await post({ file: csv(MAILCHIMP), mapping: JSON.stringify({ email: 9 }) });
    expect(bad.status).toBe(400);
  });

  it("refuses a ZIP it cannot open with a sentence attached to the file field", async () => {
    const zip = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])], "export.zip");
    const res = await post({ file: zip });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "We could not open that ZIP file. Open it yourself and upload the CSV of subscribed people inside it.",
      field: "file",
    });
  });

  it("asks which file when a ZIP holds lists it cannot tell apart", async () => {
    const zip = makeZip([
      { name: "march.csv", text: MAILCHIMP },
      { name: "april.csv", text: MAILCHIMP },
    ]);
    const res = await post({ file: new File([zip], "export.zip") });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/march\.csv, april\.csv/), field: "file" });
  });
});

describe("a Mailchimp ZIP, as Mailchimp exports it", () => {
  // 30 Nov 2026: refused until now, with "open it and upload the CSV inside".
  const UNSUBSCRIBED =
    "Email Address,First Name,Last Name,OPTIN_TIME,UNSUB_TIME\n" +
    "gone@example.com,Gone,Away,2022-01-01 10:00:00,2023-01-01 10:00:00\n";
  const zipFile = () =>
    new File(
      [
        makeZip([
          { name: "cleaned_email_audience_export_3f9c.csv", text: "Email Address,CLEAN_TIME\n" },
          { name: "subscribed_email_audience_export_3f9c.csv", text: MAILCHIMP },
          { name: "unsubscribed_email_audience_export_3f9c.csv", text: UNSUBSCRIBED },
        ]),
      ],
      "mailchimp_export.zip",
      { type: "application/zip" },
    );

  it("previews the subscribed file and nothing else", async () => {
    const res = await post({ file: zipFile() });
    expect(res.status).toBe(200);
    const p = (await res.json()) as ImportPreview;
    expect(p.fileName).toBe("mailchimp_export.zip / subscribed_email_audience_export_3f9c.csv");
    expect(p.counts).toEqual({ new: 1, existing: 1, suppressed: 1, source_opted_out: 0, invalid: 0, duplicate: 0 });
    expect(p.detectedSource).toBe("mailchimp");
  });

  it("imports it, recording which file in the archive was vouched for", async () => {
    const p = (await (await post({ file: zipFile() })).json()) as ImportPreview;
    const res = await post({
      file: zipFile(),
      step: "confirm",
      fileSha256: p.fileSha256,
      source: "mailchimp",
      attest: "yes",
    });
    expect(res.status).toBe(200);
    const input = h.runImport.mock.calls[0][0] as Parameters<typeof RunImport>[0];
    expect(input.fileName).toBe("mailchimp_export.zip / subscribed_email_audience_export_3f9c.csv");
    expect(input.rows.filter((r) => r.class === "new").map((r) => r.email)).toEqual(["new@example.com"]);
    expect(input.rows.some((r) => r.email === "gone@example.com")).toBe(false);
  });
});

describe("the preview's limits", () => {

  it("refuses a file over 4 MB before reading it", async () => {
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "big.csv");
    const res = await post({ file: big });
    expect(res.status).toBe(413);
  });

  it("is signed-in only, and rate limited", async () => {
    h.userId = null;
    expect((await post({ file: csv(MAILCHIMP) })).status).toBe(401);
    h.userId = "user_1";
    h.rate.mockResolvedValue({ ...allowed, ok: false } satisfies RateLimitResult);
    expect((await post({ file: csv(MAILCHIMP) })).status).toBe(429);
  });
});

describe("the confirm", () => {
  async function confirm(over: Record<string, string> = {}, text = MAILCHIMP) {
    const p = await previewOf(text);
    return post({
      file: csv(text),
      step: "confirm",
      fileSha256: p.fileSha256,
      source: "mailchimp",
      attest: "yes",
      ...over,
    });
  }

  it("imports the new people, with the attestation, after recording an operator", async () => {
    const res = await confirm();
    expect(res.status).toBe(200);
    expect((await res.json()) as ImportResult).toEqual({
      imported: 1,
      counts: { new: 1, existing: 1, suppressed: 1, source_opted_out: 0, invalid: 0, duplicate: 0 },
    });
    expect(h.runImport).toHaveBeenCalledTimes(1);
    const input = h.runImport.mock.calls[0][0] as Parameters<typeof RunImport>[0];
    expect(input).toMatchObject({
      workspaceId: 3,
      actorEmail: "owner@bakery.example",
      byOperator: false,
      fileName: "subscribed_members.csv",
      source: "mailchimp",
      sourceDetail: null,
    });
    expect(input.attestation).toContain("agreed to receive marketing emails from Open Door Bakery");
    const fresh = input.rows.filter((r) => r.class === "new");
    expect(fresh.map((r) => r.email)).toEqual(["new@example.com"]);
    expect(fresh[0].optInAt?.toISOString()).toBe("2023-04-21T11:16:57.000Z");
    // A client's own import is not an operator action, but the route asked.
    expect(h.order).toEqual(["record", "write"]);
  });

  it("an operator inside the workspace is recorded BEFORE the write, and refused if it cannot be", async () => {
    h.viewer.mockResolvedValue(operator());
    await confirm();
    expect(h.record).toHaveBeenCalledWith(
      "operator_subscribers_imported",
      "Subscribers imported from subscribed_members.csv: 1 new",
    );
    expect(h.order).toEqual(["record", "write"]);
    expect((h.runImport.mock.calls[0][0] as Parameters<typeof RunImport>[0]).byOperator).toBe(true);

    h.runImport.mockClear();
    h.record.mockResolvedValue("Could not record this in the client's access log, so it has not been done. Try again.");
    const res = await confirm();
    expect(res.status).toBe(503);
    expect(h.runImport).not.toHaveBeenCalled();
  });

  it("says nothing changed when a count check stops the import", async () => {
    h.runImport.mockResolvedValue({
      ok: false,
      batchId: 7,
      reason: "staging: counted 0 held for 1 approved",
    } satisfies Awaited<ReturnType<typeof RunImport>>);
    const res = await confirm();
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/numbers did not match, so nobody was added and nothing has changed/);
    // The numbers are for the console, not the client.
    expect(body.error).not.toContain("staging:");
  });

  it("will not run without the attestation", async () => {
    const res = await confirm({ attest: "" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ field: "attest" });
    expect(h.runImport).not.toHaveBeenCalled();
  });

  it("needs a source, and words when it is somewhere else", async () => {
    expect(await (await confirm({ source: "myspace" })).json()).toMatchObject({ field: "source" });
    expect(await (await confirm({ source: "other", sourceDetail: "  " })).json()).toMatchObject({
      field: "sourceDetail",
    });
    const ok = await confirm({ source: "other", sourceDetail: "A paper sign-up sheet" });
    expect(ok.status).toBe(200);
    expect((h.runImport.mock.calls[0][0] as Parameters<typeof RunImport>[0]).sourceDetail).toBe(
      "A paper sign-up sheet",
    );
  });

  it("refuses a file that is not the one that was checked", async () => {
    const p = await previewOf(MAILCHIMP);
    const res = await post({
      file: csv(MAILCHIMP + "sneaky@example.com,S,N,2023-04-21 11:16:57\n"),
      step: "confirm",
      fileSha256: p.fileSha256,
      source: "mailchimp",
      attest: "yes",
    });
    expect(res.status).toBe(409);
    expect(h.runImport).not.toHaveBeenCalled();
  });

  it("enforces the trial cap on the server, whatever the browser sends", async () => {
    h.viewer.mockResolvedValue(client("trial"));
    h.subscribed = 99;
    const res = await confirm();
    expect(res.status).toBe(422);
    expect((await res.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("free trial stops sending newsletters at 100"),
    });
    expect(h.runImport).not.toHaveBeenCalled();
  });

  it("a large list needs Postbox during the beta; an operator can import it", async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => `p${i}@example.com`).join("\n");
    const big = `Email\n${rows}\n`;
    h.viewer.mockResolvedValue(client("business"));
    const refused = await confirm({}, big);
    expect(refused.status).toBe(422);
    expect(h.runImport).not.toHaveBeenCalled();

    h.viewer.mockResolvedValue(operator("business"));
    const done = await confirm({}, big);
    expect(done.status).toBe(200);
    expect(h.runImport).toHaveBeenCalledTimes(1);
  });

  it("allows five imports a day per workspace", async () => {
    h.rate.mockImplementation(async (key: string) =>
      key.startsWith("subscriber-import:") ? ({ ...allowed, ok: false } satisfies RateLimitResult) : allowed,
    );
    const res = await confirm();
    expect(res.status).toBe(429);
    expect(h.runImport).not.toHaveBeenCalled();
  });
});
