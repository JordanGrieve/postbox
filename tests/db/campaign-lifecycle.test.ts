import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  campaignRecipients,
  campaigns,
  subscribers,
  suppressions,
  workspaces,
  type CampaignStatus,
} from "@/db/schema";
import {
  abortCampaignSend,
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  materialiseAudience,
  scheduleCampaign,
  sendCampaignBatch,
  settleCampaign,
  type OutboundCampaignEmail,
} from "@/lib/campaign-send";
import type { CampaignDraftInput } from "@/lib/newsletter";
import { generateUnsubscribeToken } from "@/lib/tokens";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * A newsletter from draft to sent, against real tables: who is on it, when it
 * may be armed, that nobody gets it twice, and what may be deleted.
 *
 * These rules are predicates inside single statements. Until 23 Dec 2026 the
 * unit suite matched their source text (campaign-delete, campaign-arming and
 * half of campaign-duplicate), which passes on a predicate that is spelled
 * right and wrong. Those tests are gone; this is what replaced them.
 *
 * Nothing is sent: `deliver` is a list the test reads.
 */

let ws: ThrowawayWorkspace;
let other: ThrowawayWorkspace;

beforeAll(async () => {
  ws = await throwawayWorkspace("campaign");
  other = await throwawayWorkspace("campaign-other");
});

afterAll(async () => {
  await ws?.remove();
  await other?.remove();
});

beforeEach(async () => {
  for (const id of [ws.id, other.id]) {
    await db.delete(campaigns).where(eq(campaigns.workspaceId, id));
    await db.delete(subscribers).where(eq(subscribers.workspaceId, id));
    await db.delete(suppressions).where(eq(suppressions.workspaceId, id));
  }
});

const DRAFT = {
  name: "Saturday hours",
  subject: "We open late on Saturdays",
  preheader: "From this week",
  templateKey: "postcard",
  body: "Hello.\n\nWe are open until eight.",
  listId: null,
  heroImageUrl: "https://images.example.com/shop.jpg",
  heroImageAlt: "The shop at dusk",
  products: [],
} satisfies CampaignDraftInput;

async function draft(workspaceId = ws.id, over: Partial<CampaignDraftInput> = {}): Promise<number> {
  const made = await createCampaign(workspaceId, { ...DRAFT, ...over });
  if ("error" in made) throw new Error(made.error);
  return made.id;
}

async function subscriber(
  label: string,
  over: Partial<typeof subscribers.$inferInsert> = {},
): Promise<{ id: number; email: string }> {
  const [row] = await db
    .insert(subscribers)
    .values({
      workspaceId: ws.id,
      email: testEmail(label),
      status: "subscribed",
      consentMethod: "manual",
      consentAt: new Date(),
      ...over,
    })
    .returning({ id: subscribers.id, email: subscribers.email });
  return row!;
}

async function setStatus(id: number, status: CampaignStatus) {
  await db.update(campaigns).set({ status }).where(eq(campaigns.id, id));
}

async function campaign(id: number) {
  const [row] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  return row;
}

async function recipients(id: number): Promise<Record<string, string>> {
  const rows = await db
    .select({ email: campaignRecipients.email, status: campaignRecipients.status })
    .from(campaignRecipients)
    .where(eq(campaignRecipients.campaignId, id));
  return Object.fromEntries(rows.map((r) => [r.email, r.status]));
}

/** One pass of the send loop, the way the sweep calls it. The provider refuses `refused`. */
function send(id: number, inbox: OutboundCampaignEmail[], refused?: string) {
  return sendCampaignBatch({
    workspaceId: ws.id,
    campaignId: id,
    limit: 50,
    deliver: async (email) => {
      if (email.to === refused) throw new Error("mailbox does not exist");
      inbox.push(email);
      return { id: `re_dbtest_${inbox.length}` };
    },
    from: "news@example.com",
    workspaceName: "Open Door Bakery",
    appUrl: "https://postbox.test",
    unsubscribeMailto: null,
    replyTo: null,
    sender: {
      workspaceName: "Open Door Bakery",
      legalName: null,
      postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
    },
    brand: { accentHex: null, signOff: null },
  });
}

describe("who a newsletter goes to", () => {
  it("is everyone subscribed with consent, and nobody else", async () => {
    const yes = await subscriber("yes");
    await subscriber("left", { status: "unsubscribed" });
    await subscriber("bounced", { status: "bounced" });
    const blocked = await subscriber("blocked");
    // Stored the way rows were before lib/suppressions.ts normalised them.
    await db.insert(suppressions).values({
      workspaceId: ws.id,
      email: ` ${blocked.email.toUpperCase()} `,
      reason: "complaint",
    });
    await subscriber("elsewhere", { workspaceId: other.id });

    const id = await draft();
    expect(await materialiseAudience(ws.id, id)).toMatchObject({ inserted: 1, total: 1 });
    expect(await recipients(id)).toEqual({ [yes.email]: "queued" });
  });

  it("adding them twice adds nobody twice", async () => {
    await subscriber("once");
    const id = await draft();
    await materialiseAudience(ws.id, id);
    expect(await materialiseAudience(ws.id, id)).toMatchObject({ inserted: 0, total: 1 });
  });

  it("the database itself refuses a recipient who has not consented", async () => {
    // Migration 0035's trigger, reached by a write that skips our code.
    const left = await subscriber("trigger", { status: "unsubscribed" });
    const id = await draft();
    await expect(
      db.insert(campaignRecipients).values({
        campaignId: id,
        subscriberId: left.id,
        email: left.email,
        unsubscribeToken: generateUnsubscribeToken(),
      }),
    ).rejects.toThrow();
    expect(await recipients(id)).toEqual({});
  });
});

describe("arming", () => {
  it("needs somebody queued, and does not need a list", async () => {
    // Requiring a list made every campaign unschedulable (11 Sep 2026).
    await subscriber("armed");
    const id = await draft();
    // People queued for a different newsletter do not count.
    await materialiseAudience(ws.id, await draft());
    expect(await scheduleCampaign(ws.id, id, new Date())).toEqual({ error: "no_recipients" });

    await materialiseAudience(ws.id, id);
    // Nor do people this one has already been sent to.
    const theirs = eq(campaignRecipients.campaignId, id);
    await db.update(campaignRecipients).set({ status: "sent" }).where(theirs);
    expect(await scheduleCampaign(ws.id, id, new Date())).toEqual({ error: "no_recipients" });

    await db.update(campaignRecipients).set({ status: "queued" }).where(theirs);
    expect(await scheduleCampaign(ws.id, id, new Date())).toMatchObject({
      status: "scheduled",
      listId: null,
    });
  });

  it("is refused once a campaign is sending, sent or failed", async () => {
    await subscriber("late");
    const id = await draft();
    await materialiseAudience(ws.id, id);
    for (const status of ["sending", "sent", "failed"] satisfies CampaignStatus[]) {
      await setStatus(id, status);
      expect(await scheduleCampaign(ws.id, id, new Date()), status).toEqual({
        error: "not_schedulable",
      });
      expect((await campaign(id))?.status).toBe(status);
    }
  });

  it("cannot reach another workspace's campaign", async () => {
    await subscriber("mine");
    const id = await draft();
    await materialiseAudience(ws.id, id);
    expect(await scheduleCampaign(other.id, id, new Date())).toBeNull();
    expect((await campaign(id))?.status).toBe("draft");
  });
});

describe("sending", () => {
  async function sending(...labels: string[]) {
    const people = [];
    for (const l of labels) people.push(await subscriber(l));
    const id = await draft();
    await materialiseAudience(ws.id, id);
    await setStatus(id, "sending");
    return { id, people };
  }

  it("mails each person once, with their own way out, then settles as sent", async () => {
    const { id, people } = await sending("a", "b");
    const inbox: OutboundCampaignEmail[] = [];

    expect(await send(id, inbox)).toMatchObject({ claimed: 2, delivered: 2, failed: 0 });
    expect(inbox.map((m) => m.to).sort()).toEqual(people.map((p) => p.email).sort());
    const links = inbox.map((m) => m.headers["List-Unsubscribe"]);
    expect(new Set(links).size).toBe(2);
    for (const l of links) expect(l).toContain("https://postbox.test/u/");

    // A second pass finds nobody left.
    expect(await send(id, inbox)).toMatchObject({ claimed: 0, delivered: 0 });
    expect(inbox).toHaveLength(2);

    expect(await settleCampaign(ws.id, id)).toEqual({ completed: true });
    expect(await campaign(id)).toMatchObject({ status: "sent", sentAt: expect.any(Date) });
  });

  it("two passes at once still mail nobody twice", async () => {
    const { id, people } = await sending("c", "d", "e", "f");
    const inbox: OutboundCampaignEmail[] = [];
    await Promise.all([send(id, inbox), send(id, inbox), send(id, inbox)]);
    expect(inbox.map((m) => m.to).sort()).toEqual(people.map((p) => p.email).sort());
  });

  it("skips somebody who was blocked after they were queued", async () => {
    const { id, people } = await sending("stays", "leaves");
    await db
      .insert(suppressions)
      .values({ workspaceId: ws.id, email: people[1]!.email, reason: "manual" });
    const inbox: OutboundCampaignEmail[] = [];
    await send(id, inbox);
    expect(inbox.map((m) => m.to)).toEqual([people[0]!.email]);
  });

  it("one refused address does not stop the rest, and is recorded as failed", async () => {
    const { id, people } = await sending("bad", "good");
    const inbox: OutboundCampaignEmail[] = [];
    const result = await send(id, inbox, people[0]!.email);
    expect(result).toMatchObject({ delivered: 1, failed: 1 });
    expect(await recipients(id)).toEqual({
      [people[0]!.email]: "failed",
      [people[1]!.email]: "sent",
    });
  });

  it("is not settled while somebody is still waiting", async () => {
    const { id } = await sending("waiting");
    expect(await settleCampaign(ws.id, id)).toEqual({ completed: false });
    expect((await campaign(id))?.status).toBe("sending");
  });

  it("stopping it fails the people still queued and leaves the ones already sent", async () => {
    const { id, people } = await sending("gone", "queued");
    await db
      .update(campaignRecipients)
      .set({ status: "sent" })
      .where(
        and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.email, people[0]!.email)),
      );
    expect(await abortCampaignSend(other.id, id)).toBeNull();
    expect(await abortCampaignSend(ws.id, id)).toEqual({ stopped: 1, alreadySent: 1 });
    expect(await recipients(id)).toEqual({
      [people[0]!.email]: "sent",
      [people[1]!.email]: "failed",
    });
  });
});

describe("deleting", () => {
  it("removes a draft", async () => {
    const id = await draft();
    expect(await deleteCampaign(ws.id, id)).toEqual({ deleted: true });
    expect(await campaign(id)).toBeUndefined();
  });

  it("refuses anything that is not a draft: a sent one is the only record of what was said", async () => {
    const id = await draft();
    for (const status of ["scheduled", "sending", "sent", "failed"] satisfies CampaignStatus[]) {
      await setStatus(id, status);
      expect(await deleteCampaign(ws.id, id), status).toEqual({ error: "not_deletable" });
      expect(await campaign(id), status).toBeDefined();
    }
  });

  it("cannot reach another workspace's draft, and says only that it is not there", async () => {
    const id = await draft();
    expect(await deleteCampaign(other.id, id)).toBeNull();
    expect(await campaign(id)).toBeDefined();
  });
});

describe("duplicating", () => {
  const products = [
    {
      name: "Sourdough",
      price: "£4.50",
      imageUrl: "https://images.example.com/loaf.jpg",
      url: "https://shop.example.com/loaf",
    },
  ];

  it("copies all the content and none of the history", async () => {
    const id = await draft(ws.id, { products });
    await db
      .update(campaigns)
      .set({ status: "sent", sentAt: new Date(), scheduledAt: new Date(), recipientCount: 9 })
      .where(eq(campaigns.id, id));

    const copy = await duplicateCampaign(ws.id, id);
    // The first save once dropped the hero image and the products.
    expect(copy).toMatchObject({
      ...DRAFT,
      products,
      name: "Saturday hours (copy)",
      workspaceId: ws.id,
      status: "draft",
      sentAt: null,
      scheduledAt: null,
      recipientCount: 0,
    });
    expect(copy?.id).not.toBe(id);
  });

  it("cannot copy another workspace's", async () => {
    const id = await draft();
    expect(await duplicateCampaign(other.id, id)).toBeNull();
    const theirs = await db.select().from(campaigns).where(eq(campaigns.workspaceId, other.id));
    expect(theirs).toEqual([]);
  });
});

describe("a lapsed workspace", () => {
  it("sends nothing and keeps everybody queued", async () => {
    const one = await subscriber("lapsed");
    const id = await draft();
    await materialiseAudience(ws.id, id);
    await setStatus(id, "sending");
    const [was] = await db
      .select({ at: workspaces.trialStartedAt })
      .from(workspaces)
      .where(eq(workspaces.id, ws.id));
    await db
      .update(workspaces)
      .set({ trialStartedAt: new Date("2025-01-01") })
      .where(eq(workspaces.id, ws.id));
    try {
      const inbox: OutboundCampaignEmail[] = [];
      expect(await send(id, inbox)).toMatchObject({ claimed: 0, more: true });
      expect(inbox).toEqual([]);
      expect(await recipients(id)).toEqual({ [one.email]: "queued" });
    } finally {
      await db
        .update(workspaces)
        .set({ trialStartedAt: was!.at })
        .where(eq(workspaces.id, ws.id));
    }
  });
});
