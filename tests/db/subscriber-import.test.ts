import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { subscriberImports, subscribers } from "@/db/schema";
import {
  analyseImport,
  runImport,
  selfServeImportedToday,
  type ImportContext,
} from "@/lib/subscriber-import-store";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * Subscriber import against real tables (lib/subscriber-import-store.ts).
 *
 * What the unit suite could not prove: that the chunk statement's anti-joins
 * and ON CONFLICT really leave existing people alone, that each chunk counts
 * itself onto its batch, and that the beta cap reads the batches back. The
 * import writes and sends nothing; tests/db/setup.ts makes sure of the
 * second half regardless.
 */

let ws: ThrowawayWorkspace;
let input: Parameters<typeof runImport>[0];
let first: Awaited<ReturnType<typeof runImport>>;
let ann: string;
let bob: string;

beforeAll(async () => {
  ws = await throwawayWorkspace("import");
  const tag = ws.id;
  ann = `ann-${tag}@example.com`;
  bob = `bob-${tag}@example.com`;
  // Mailchimp's export headers. Bob's address arrives in mixed case and must
  // be stored lower-case; Ann appears twice; one row is not an address.
  const csv = [
    "Email Address,First Name,Last Name,OPTIN_TIME",
    `${ann},Ann,One,2025-03-01 10:00:00`,
    `BOB-${tag}@Example.com,Bob,Two,`,
    `${ann},Ann,Again,`,
    "not-an-email,X,Y,",
  ].join("\r\n");

  const ctx = {
    workspace: { id: ws.id, name: ws.name, plan: "trial" },
    trialEnded: false,
    asOperator: false,
    contactEmail: "hello@example.com",
    now: new Date(),
  } satisfies ImportContext;

  const analysis = await analyseImport(
    ctx,
    { bytes: new TextEncoder().encode(csv), name: "dbtest.csv" },
    null,
  );
  if ("error" in analysis) throw new Error(`analysis refused the file: ${analysis.error}`);
  expect(analysis.preview.refusal).toBeNull();

  input = {
    workspaceId: ws.id,
    actorEmail: ws.ownerEmail,
    byOperator: false,
    fileName: "dbtest.csv",
    fileSha256: analysis.preview.fileSha256,
    source: "mailchimp",
    sourceDetail: null,
    attestation: analysis.preview.attestation,
    rowsInFile: analysis.preview.rowsInFile,
    counts: analysis.preview.counts,
    rows: analysis.rows,
    attestedAt: new Date(),
  };
  first = await runImport(input);
});

afterAll(async () => {
  await ws?.remove();
});

async function heldSubscribers() {
  return db
    .select({
      email: subscribers.email,
      status: subscribers.status,
      consentMethod: subscribers.consentMethod,
      consentAt: subscribers.consentAt,
      importBatchId: subscribers.importBatchId,
      source: subscribers.source,
    })
    .from(subscribers)
    .where(eq(subscribers.workspaceId, ws.id))
    .orderBy(asc(subscribers.email));
}

describe("importing a file", () => {
  it("counts the file the way the preview showed it", () => {
    expect(input.counts).toMatchObject({ new: 2, duplicate: 1, invalid: 1, existing: 0 });
    expect(input.rowsInFile).toBe(4);
  });

  it("writes the two new people, lower-cased", async () => {
    expect(first.imported).toBe(2);
    const rows = await heldSubscribers();
    expect(rows.map((r) => r.email)).toEqual([ann, bob]);
    expect(rows.every((r) => r.status === "subscribed")).toBe(true);
  });

  it("records them as imported, against this batch, from Mailchimp", async () => {
    const rows = await heldSubscribers();
    for (const r of rows) {
      expect(r.consentMethod).toBe("import");
      expect(r.importBatchId).toBe(first.batchId);
      expect(r.source).toBe("mailchimp_import");
    }
  });

  it("keeps the file's opt-in date, and uses the attestation where there was none", async () => {
    const [annRow, bobRow] = await heldSubscribers();
    expect(annRow.consentAt!.getTime()).toBeLessThan(input.attestedAt.getTime() - 24 * 60 * 60 * 1000);
    expect(Math.abs(bobRow.consentAt!.getTime() - input.attestedAt.getTime())).toBeLessThan(1000);
  });

  it("counts them onto the batch, and marks the batch complete", async () => {
    const [batch] = await db
      .select()
      .from(subscriberImports)
      .where(eq(subscriberImports.id, first.batchId));
    expect(batch.workspaceId).toBe(ws.id);
    expect(batch.importedCount).toBe(2);
    expect(batch.newCount).toBe(2);
    expect(batch.completedAt).toBeInstanceOf(Date);
  });
});

describe("running the same import again", () => {
  let second: Awaited<ReturnType<typeof runImport>>;

  beforeAll(async () => {
    second = await runImport({ ...input, attestedAt: new Date() });
  });

  it("writes nobody, and says so on its own batch", async () => {
    expect(second.imported).toBe(0);
    expect(second.batchId).not.toBe(first.batchId);
    const [batch] = await db
      .select({ importedCount: subscriberImports.importedCount })
      .from(subscriberImports)
      .where(eq(subscriberImports.id, second.batchId));
    expect(batch.importedCount).toBe(0);
  });

  it("leaves the people already there untouched", async () => {
    const rows = await heldSubscribers();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.importBatchId === first.batchId)).toBe(true);
  });

  it("the day's self-serve count reads both batches: two people, not four", async () => {
    expect(await selfServeImportedToday(ws.id)).toBe(2);
  });
});
