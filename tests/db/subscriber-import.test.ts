import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { subscriberImportRows, subscriberImports, subscribers } from "@/db/schema";
import {
  analyseImport,
  promoteStatement,
  runImport,
  selfServeImportedToday,
  stageChunkStatement,
  stopBatchStatement,
  type ImportContext,
  type RunImportResult,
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
type Imported = Extract<RunImportResult, { ok: true }>;
let first: Imported;

/** A run that a check-in stopped is a failed test here, with its reason. */
function passed(r: RunImportResult): Imported {
  if (!r.ok) throw new Error(`a check-in stopped the import: ${r.reason}`);
  return r;
}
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
  first = passed(await runImport(input));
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

  it("held and counted both people first, then cleared the holding table", async () => {
    const [batch] = await db
      .select({ stagedCount: subscriberImports.stagedCount, failedAt: subscriberImports.failedAt })
      .from(subscriberImports)
      .where(eq(subscriberImports.id, first.batchId));
    expect(batch.stagedCount).toBe(2);
    expect(batch.failedAt).toBeNull();
    const held = await db
      .select({ id: subscriberImportRows.id })
      .from(subscriberImportRows)
      .where(eq(subscriberImportRows.batchId, first.batchId));
    expect(held).toHaveLength(0);
  });
});

describe("a count that does not match", () => {
  /*
   * The preview approved three; the write is handed the same two people.
   * Check-in 1 must stop it before subscribers is touched, keep the held
   * rows as the record, and say why on the batch.
   */
  let stopped: RunImportResult;
  const carol = () => `carol-${ws.id}@example.com`;

  beforeAll(async () => {
    const rows = input.rows.map((r) =>
      r.class === "new" && r.email === ann ? { ...r, email: carol() } : r,
    );
    stopped = await runImport({
      ...input,
      rows,
      counts: { ...input.counts, new: 3 },
      attestedAt: new Date(),
    });
  });

  it("is stopped, with both numbers", () => {
    expect(stopped).toMatchObject({ ok: false, reason: "staging: 2 rows to write for 3 approved" });
  });

  it("adds nobody", async () => {
    const rows = await heldSubscribers();
    expect(rows.map((r) => r.email)).not.toContain(carol());
    expect(rows).toHaveLength(2);
  });

  it("marks the batch failed, never complete, and keeps what it was going to write", async () => {
    const [batch] = await db
      .select()
      .from(subscriberImports)
      .where(eq(subscriberImports.id, stopped.batchId));
    expect(batch.failedAt).toBeInstanceOf(Date);
    expect(batch.completedAt).toBeNull();
    expect(batch.importedCount).toBe(0);
    expect(batch.failureReason).toBe("staging: 2 rows to write for 3 approved");
    const held = await db
      .select({ email: subscriberImportRows.email })
      .from(subscriberImportRows)
      .where(eq(subscriberImportRows.batchId, stopped.batchId));
    expect(held.map((r) => r.email).sort()).toEqual([bob, carol()].sort());
  });

  it("cannot be moved afterwards", async () => {
    const res = await db.execute(
      promoteStatement({ workspaceId: ws.id, batchId: stopped.batchId, sourceTag: "mailchimp_import" }),
    );
    expect((res.rows[0] as { inserted: number }).inserted).toBe(0);
    expect((await heldSubscribers()).map((r) => r.email)).not.toContain(carol());
  });
});

describe("taking a moved batch back out", () => {
  /*
   * What runImport does when check-in 2 fails: the batch's own rows leave
   * subscribers, and the people who were there before do not.
   */
  const dave = () => `dave-${ws.id}@example.com`;
  let batchId: number;

  beforeAll(async () => {
    const [b] = await db
      .insert(subscriberImports)
      .values({
        workspaceId: ws.id,
        actorEmail: ws.ownerEmail,
        fileName: "undo.csv",
        fileSha256: "0".repeat(64),
        sourceTool: "mailchimp",
        attestation: "test",
        rowsInFile: 2,
        newCount: 1,
        existingCount: 1,
        suppressedCount: 0,
        optedOutCount: 0,
        invalidCount: 0,
        duplicateCount: 0,
      })
      .returning({ id: subscriberImports.id });
    batchId = b.id;
    const now = new Date().toISOString();
    await db.execute(
      stageChunkStatement({
        workspaceId: ws.id,
        batchId,
        rows: [
          { email: dave(), name: "Dave", consentAt: now, evidence: "test" },
          // Already a subscriber from the first import: the move skips him.
          { email: bob, name: "Bob", consentAt: now, evidence: "test" },
        ],
      }),
    );
    const moved = await db.execute(promoteStatement({ workspaceId: ws.id, batchId, sourceTag: "mailchimp_import" }));
    expect((moved.rows[0] as { inserted: number }).inserted).toBe(1);
    expect((await heldSubscribers()).map((r) => r.email)).toContain(dave());

    const res = await db.execute(stopBatchStatement({ workspaceId: ws.id, batchId, reason: "test undo" }));
    expect((res.rows[0] as { removed: number }).removed).toBe(1);
  });

  it("removes what the batch added", async () => {
    expect((await heldSubscribers()).map((r) => r.email)).not.toContain(dave());
  });

  it("leaves everyone who was there before exactly as they were", async () => {
    const rows = await heldSubscribers();
    expect(rows.map((r) => r.email)).toEqual([ann, bob]);
    expect(rows.every((r) => r.importBatchId === first.batchId && r.status === "subscribed")).toBe(true);
  });
});

describe("running the same import again", () => {
  let second: Imported;

  beforeAll(async () => {
    second = passed(await runImport({ ...input, attestedAt: new Date() }));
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
