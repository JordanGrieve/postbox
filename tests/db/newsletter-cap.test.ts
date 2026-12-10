import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  campaignRecipients,
  campaigns,
  subscribers,
  workspaces,
  type CampaignStatus,
  type PlanState,
  type RecipientStatus,
} from "@/db/schema";
import {
  cancelCampaignSchedule,
  promoteDueStatement,
  requeueFailedRecipients,
  scheduleCampaign,
} from "@/lib/campaign-send";
import { newsletterUsage } from "@/lib/newsletter-cap-store";
import { BETA_LIMITS } from "@/lib/pricing";
import { generateUnsubscribeToken } from "@/lib/tokens";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * A beta tester's monthly newsletter cap against real tables: the arming
 * statement (scheduleCampaign), the sweep's (promoteDueStatement), and what
 * happens when several arrive at once, which no test without Postgres can
 * show. Nothing is sent: no provider is ever called.
 */

const CAP = BETA_LIMITS.newslettersPerMonth;
// Next year, so no clock running during the test can reach them.
const YEAR = new Date().getUTCFullYear() + 1;
const march = new Date(Date.UTC(YEAR, 2, 10, 9));
const lastOfMarch = new Date(Date.UTC(YEAR, 2, 31, 23, 59, 59));
const april = new Date(Date.UTC(YEAR, 3, 1));

let ws: ThrowawayWorkspace;
let subscriberId: number;

beforeAll(async () => {
  ws = await throwawayWorkspace("newsletter-cap");
  const [s] = await db
    .insert(subscribers)
    .values({
      workspaceId: ws.id,
      email: testEmail("cap-subscriber"),
      status: "subscribed",
      subscribedAt: new Date(),
      consentMethod: "manual",
      consentAt: new Date(),
      consentSource: "db test",
    })
    .returning({ id: subscribers.id });
  subscriberId = s!.id;
});

afterAll(async () => {
  await ws?.remove();
});

async function plan(p: PlanState) {
  await db.update(workspaces).set({ plan: p }).where(eq(workspaces.id, ws.id));
}

beforeEach(async () => {
  await db.delete(campaigns).where(eq(campaigns.workspaceId, ws.id));
  await plan("beta");
});

/** A newsletter with one recipient, ready to be armed. */
async function newsletter(
  over: Partial<typeof campaigns.$inferInsert> = {},
  recipient: RecipientStatus = "queued",
): Promise<number> {
  const [c] = await db
    .insert(campaigns)
    .values({
      workspaceId: ws.id,
      name: "Cap test",
      subject: "Hello",
      templateKey: "plain",
      body: "Hello.",
      status: "draft",
      ...over,
    })
    .returning({ id: campaigns.id });
  await db.insert(campaignRecipients).values({
    campaignId: c!.id,
    subscriberId,
    email: testEmail("cap-recipient"),
    unsubscribeToken: generateUnsubscribeToken(),
    status: recipient,
  });
  return c!.id;
}

async function statusOf(id: number): Promise<CampaignStatus> {
  const [row] = await db
    .select({ status: campaigns.status })
    .from(campaigns)
    .where(and(eq(campaigns.id, id), eq(campaigns.workspaceId, ws.id)));
  return row!.status;
}

async function fill(n: number = CAP) {
  const ids: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const id = await newsletter();
    expect(await scheduleCampaign(ws.id, id, march)).toMatchObject({ status: "scheduled" });
    ids.push(id);
  }
  return ids;
}

describe("arming a beta tester's newsletters", () => {
  it("allows the cap and refuses the next one, leaving it a draft", async () => {
    await fill();
    const id = await newsletter();
    expect(await scheduleCampaign(ws.id, id, march)).toEqual({
      error: "newsletter_cap",
      cap: CAP,
      used: CAP,
    });
    expect(await statusOf(id)).toBe("draft");
  });

  it("is counted by the UTC month it is scheduled for", async () => {
    await fill();
    const late = await newsletter();
    expect(await scheduleCampaign(ws.id, late, lastOfMarch)).toMatchObject({ error: "newsletter_cap" });
    expect(await scheduleCampaign(ws.id, late, april)).toMatchObject({ status: "scheduled" });
  });

  it("several at once get the places that are left, and no more", async () => {
    await fill(CAP - 2);
    const ids = await Promise.all(Array.from({ length: 5 }, () => newsletter()));
    const results = await Promise.all(ids.map((id) => scheduleCampaign(ws.id, id, march)));
    const armed = results.filter((r) => r && "status" in r);
    expect(armed).toHaveLength(2);
    expect(await newsletterUsage(ws.id, march)).toEqual({ cap: CAP, used: CAP });
  });

  it("does not count one against itself when its time is changed", async () => {
    const [first] = await fill();
    expect(await scheduleCampaign(ws.id, first!, lastOfMarch)).toMatchObject({ status: "scheduled" });
  });

  it("gives the place back when a schedule is cancelled", async () => {
    const [first] = await fill();
    await cancelCampaignSchedule(ws.id, first!);
    const id = await newsletter();
    expect(await scheduleCampaign(ws.id, id, march)).toMatchObject({ status: "scheduled" });
  });

  it("counts sent ones and a stopped one that reached somebody, not a failure nobody got or an import", async () => {
    await newsletter({ status: "sent", scheduledAt: march, sentAt: march }, "delivered");
    await newsletter({ status: "failed", scheduledAt: march }, "sent");
    const nobody = await newsletter({ status: "failed", scheduledAt: march }, "failed");
    await newsletter({ status: "sent", scheduledAt: march, importSource: "substack", importSourceId: "1" }, "sent");
    expect(await newsletterUsage(ws.id, march)).toEqual({ cap: CAP, used: 2 });

    // And the failure can be put back and sent: it was never counted.
    await fill(CAP - 2);
    expect(await requeueFailedRecipients(ws.id, nobody)).toEqual({ requeued: 1 });
    expect(await scheduleCampaign(ws.id, nobody, march)).toMatchObject({ error: "newsletter_cap" });
    expect(await scheduleCampaign(ws.id, nobody, april)).toMatchObject({ status: "scheduled" });
  });

  it("does not apply to anybody else", async () => {
    for (const p of ["trial", "growth"] as const) {
      await db.delete(campaigns).where(eq(campaigns.workspaceId, ws.id));
      await plan(p);
      await fill(CAP + 1);
      expect(await newsletterUsage(ws.id, march)).toBeNull();
    }
  });

  it("still says so when nobody has been added", async () => {
    const id = await newsletter({}, "failed");
    expect(await scheduleCampaign(ws.id, id, march)).toEqual({ error: "no_recipients" });
  });
});

describe("the sweep", () => {
  // Two minutes ago, whatever the month: these have to be due.
  const due = new Date(Date.now() - 120_000);

  it("starts as many as the month has room for, and returns the rest to draft for good", async () => {
    await newsletter({ status: "sent", scheduledAt: due, sentAt: due }, "sent");
    const ids: number[] = [];
    for (let i = 0; i < CAP; i += 1) ids.push(await newsletter({ status: "scheduled", scheduledAt: due }));
    const over = ids[CAP - 1]!;
    const res = await db.execute(promoteDueStatement());
    expect(res.rows).toContainEqual({ id: over, workspace_id: ws.id });
    const statuses = await Promise.all(ids.map(statusOf));
    expect(statuses).toEqual([...Array<CampaignStatus>(CAP - 1).fill("sending"), "draft"]);

    // No date, and its recipients kept, as a cancelled schedule leaves it.
    const [row] = await db
      .select({ scheduledAt: campaigns.scheduledAt, recipient: campaignRecipients.status })
      .from(campaigns)
      .innerJoin(campaignRecipients, eq(campaignRecipients.campaignId, campaigns.id))
      .where(and(eq(campaigns.id, over), eq(campaigns.workspaceId, ws.id)));
    expect(row).toEqual({ scheduledAt: null, recipient: "queued" });

    // Changing plan later does not send it.
    await plan("growth");
    await db.execute(promoteDueStatement());
    expect(await statusOf(over)).toBe("draft");
  });

  it("starts everything due for anybody else, and nothing before its time", async () => {
    await plan("growth");
    const ids: number[] = [];
    for (let i = 0; i < CAP + 1; i += 1) ids.push(await newsletter({ status: "scheduled", scheduledAt: due }));
    const later = await newsletter({ status: "scheduled", scheduledAt: march });
    await db.execute(promoteDueStatement());
    expect(new Set(await Promise.all(ids.map(statusOf)))).toEqual(new Set(["sending"]));
    expect(await statusOf(later)).toBe("scheduled");
  });
});
