import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaignRecipients, campaigns, subscribers, workspaces } from "@/db/schema";
import {
  createCampaign,
  materialiseAudience,
  scheduleCampaign,
  type OutboundCampaignEmail,
} from "@/lib/campaign-send";
import { runCampaignSweep } from "@/lib/campaign-sweep-run";
import { CAMPAIGN_FROM_ENV } from "@/lib/campaign-cron";
import { DELIVERY_MODE_ENV } from "@/lib/deliver";
import { removeBrandLogo, saveBrandLogo } from "@/lib/brand-logo-store";
import { pngOf } from "../png";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * The pass that both the cron and "Send now" run, from an armed newsletter to
 * a sent one. Delivery is the product's own log mode, which mails nobody.
 *
 * Every pass here names its campaign, because without one the sweep starts and
 * sends whatever is due in the whole database, and the dev branch is shared.
 */

// The log says who each email went to but not what was in it, so the emails
// themselves are noted on their way to it.
const mail = vi.hoisted((): OutboundCampaignEmail[] => []);
vi.mock("@/lib/deliver", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/deliver")>();
  return {
    ...real,
    createCampaignDeliverer: (...args: Parameters<typeof real.createCampaignDeliverer>) => {
      const deliver = real.createCampaignDeliverer(...args);
      return (email: OutboundCampaignEmail) => {
        mail.push(email);
        return deliver(email);
      };
    },
  };
});

let ws: ThrowawayWorkspace;
let log: string[];

beforeAll(async () => {
  ws = await throwawayWorkspace("sweep");
  await db
    .update(workspaces)
    .set({ postalAddress: "12 Mill Lane, Stroud, GL5 1AB" })
    .where(eq(workspaces.id, ws.id));
});

afterAll(async () => {
  await ws?.remove();
});

beforeEach(() => {
  vi.stubEnv(CAMPAIGN_FROM_ENV, "news@example.com");
  vi.stubEnv(DELIVERY_MODE_ENV, "log");
  log = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    log.push(String(line));
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await db.delete(campaigns).where(eq(campaigns.workspaceId, ws.id));
  await db.delete(subscribers).where(eq(subscribers.workspaceId, ws.id));
});

/** A newsletter with one reader, armed for `at`. */
async function armed(at: Date): Promise<{ id: number; email: string }> {
  const email = testEmail("reader");
  await db.insert(subscribers).values({
    workspaceId: ws.id,
    email,
    status: "subscribed",
    consentMethod: "manual",
    consentAt: new Date(),
  });
  const made = await createCampaign(ws.id, {
    name: "Saturday hours",
    subject: "We open late on Saturdays",
    preheader: null,
    templateKey: "postcard",
    body: "Hello.",
    listId: null,
    heroImageUrl: null,
    heroImageAlt: null,
    products: [],
  });
  if ("error" in made) throw new Error(made.error);
  await materialiseAudience(ws.id, made.id);
  expect(await scheduleCampaign(ws.id, made.id, at)).toMatchObject({ status: "scheduled" });
  return { id: made.id, email };
}

async function state(id: number) {
  const [row] = await db
    .select({ campaign: campaigns.status, recipient: campaignRecipients.status })
    .from(campaigns)
    .innerJoin(campaignRecipients, eq(campaignRecipients.campaignId, campaigns.id))
    .where(eq(campaigns.id, id));
  return row;
}

const HOUR = 60 * 60 * 1000;

describe("a pass of the send loop", () => {
  it("takes a due newsletter all the way to sent, and mails nobody on the next pass", async () => {
    const { id, email } = await armed(new Date(Date.now() - HOUR));

    expect(await runCampaignSweep({ onlyCampaignId: id })).toMatchObject({
      ok: true,
      summary: { campaigns: 1, delivered: 1, failed: 0, completed: 1, errored: 0 },
    });
    expect(await state(id)).toEqual({ campaign: "sent", recipient: "sent" });

    const mailed = () => log.filter((line) => line.includes(`to=${email}`));
    expect(mailed()).toHaveLength(1);
    expect(mailed()[0]).toContain(`from=${ws.name} <news@example.com>`);
    expect(mailed()[0]).toContain("one-click unsubscribe OK");

    expect(await runCampaignSweep({ onlyCampaignId: id })).toMatchObject({
      ok: true,
      summary: { campaigns: 0, delivered: 0 },
    });
    expect(mailed()).toHaveLength(1);
  });

  it("starts each with the workspace's logo, once it has one", async () => {
    const before = await armed(new Date(Date.now() - HOUR));
    await runCampaignSweep({ onlyCampaignId: before.id });
    const logo = await saveBrandLogo(ws.id, "light", pngOf(60, 20), { width: 60, height: 20 });
    const after = await armed(new Date(Date.now() - HOUR));
    await runCampaignSweep({ onlyCampaignId: after.id });
    await removeBrandLogo(ws.id, "light");

    const htmlTo = (email: string) => mail.find((m) => m.to === email)?.html;
    // `after` is a second send, so it goes to the first reader as well.
    expect(htmlTo(before.email)).not.toContain("/logo/");
    expect(htmlTo(after.email)).toContain(`/logo/${logo!.key}.png"`);
  });

  it("sends from the workspace's own address, with ours behind it, once it has one", async () => {
    await db
      .update(workspaces)
      .set({ senderEmail: "hello@shop.example.com" })
      .where(eq(workspaces.id, ws.id));
    const { id, email } = await armed(new Date(Date.now() - HOUR));
    await runCampaignSweep({ onlyCampaignId: id });
    await db.update(workspaces).set({ senderEmail: null }).where(eq(workspaces.id, ws.id));

    expect(mail.find((m) => m.to === email)).toMatchObject({
      from: `${ws.name} <hello@shop.example.com>`,
      backupFrom: `${ws.name} <news@example.com>`,
    });
  });

  it("touches no other newsletter that is due, when it is asked for one", async () => {
    const { id } = await armed(new Date(Date.now() - HOUR));
    const waiting = await armed(new Date(Date.now() - HOUR));
    await runCampaignSweep({ onlyCampaignId: id });
    expect((await state(id)).campaign).toBe("sent");
    expect(await state(waiting.id)).toEqual({ campaign: "scheduled", recipient: "queued" });
  });

  it("leaves one whose time has not come", async () => {
    const { id } = await armed(new Date(Date.now() + HOUR));
    expect(await runCampaignSweep({ onlyCampaignId: id })).toMatchObject({
      ok: true,
      summary: { campaigns: 0 },
    });
    expect(await state(id)).toEqual({ campaign: "scheduled", recipient: "queued" });
  });

  it("refuses with no marketing sender, rather than borrowing the one replies use", async () => {
    vi.stubEnv(CAMPAIGN_FROM_ENV, "");
    vi.stubEnv("EMAIL_FROM_ADDRESS", "replies@example.com");
    const { id } = await armed(new Date(Date.now() - HOUR));
    expect(await runCampaignSweep({ onlyCampaignId: id })).toMatchObject({
      ok: false,
      reason: "not_configured",
    });
    expect(await state(id)).toEqual({ campaign: "scheduled", recipient: "queued" });
  });
});
