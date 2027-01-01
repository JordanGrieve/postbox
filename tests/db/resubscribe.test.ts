import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, like } from "drizzle-orm";
import { db } from "@/db";
import {
  campaignRecipients,
  campaigns,
  listSubscribers,
  lists,
  rateLimits,
  subscribers,
  suppressions,
  workspaces,
  type SuppressionReason,
} from "@/db/schema";
import { encodeConfirmToken } from "@/lib/subscribe";
import type { sendReplyEmail } from "@/lib/email";
import { pruneRateLimits } from "@/lib/rate-limit-store";
import { suppressAddress } from "@/lib/suppressions";
import { generateUnsubscribeToken } from "@/lib/tokens";
import type { WelcomeSendResult } from "@/lib/welcome-store";
import { encodeWelcomeUnsubToken } from "@/lib/welcome";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * Somebody who unsubscribed and signs up again: the real routes, real rows.
 *
 * Until 29 Dec 2026 they were told "You're subscribed" and stayed blocked for
 * good. The way back is a link sent to their own mailbox, because anybody can
 * type an address into a form, and these tests are mostly about who must NOT
 * be able to use it.
 */

const h = vi.hoisted(() => ({
  welcome: vi.fn(),
  email: vi.fn<typeof sendReplyEmail>(),
}));
vi.mock("@/lib/welcome-store", async (original) => ({
  ...(await original<typeof import("@/lib/welcome-store")>()),
  sendWelcomeEmail: h.welcome,
}));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendReplyEmail: h.email,
}));

const signup = await import("@/app/api/subscribe/[key]/route");
const confirm = await import("@/app/api/subscribe-confirm/route");
const unsubscribe = await import("@/app/u/[token]/route");

const SECRET = "db-test-resubscribe-secret";
let ws: ThrowawayWorkspace;
let other: ThrowawayWorkspace;
let key: string;
let email: string;

beforeAll(async () => {
  vi.stubEnv("SUBSCRIBE_TOKEN_SECRET", SECRET);
  ws = await throwawayWorkspace("resubscribe");
  other = await throwawayWorkspace("resubscribe-other");
  const [row] = await db
    .select({ key: workspaces.apiKey })
    .from(workspaces)
    .where(eq(workspaces.id, ws.id));
  key = row!.key;
});

const returnBuckets = () => like(rateLimits.bucket, `long:subscribe-return:${ws.id}:%`);
const clearLimits = async () => {
  await db.delete(rateLimits).where(returnBuckets());
  await db.delete(rateLimits).where(eq(rateLimits.bucket, `subscribe:ws:${ws.id}`));
};

afterAll(async () => {
  vi.unstubAllEnvs();
  if (ws) await clearLimits();
  await ws?.remove();
  await other?.remove();
});

beforeEach(async () => {
  h.welcome.mockReset();
  h.welcome.mockResolvedValue({ sent: true } satisfies WelcomeSendResult);
  h.email.mockReset();
  h.email.mockResolvedValue({ sent: true } satisfies Awaited<ReturnType<typeof sendReplyEmail>>);
  await clearLimits();
  await db
    .update(workspaces)
    .set({ requireSignupConfirmation: false })
    .where(eq(workspaces.id, ws.id));
  for (const id of [ws.id, other.id]) {
    await db.delete(campaigns).where(eq(campaigns.workspaceId, id));
    await db.delete(subscribers).where(eq(subscribers.workspaceId, id));
    await db.delete(suppressions).where(eq(suppressions.workspaceId, id));
  }
  email = testEmail("returning");
});

const signUp = (address = email) =>
  signup.POST(
    new Request(`https://postbox.test/api/subscribe/${key}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: address }),
    }),
    { params: Promise.resolve({ key }) },
  );

/** Presses the unsubscribe link in the welcome email. */
async function leave() {
  const token = encodeWelcomeUnsubToken(ws.id, email, SECRET);
  const res = await unsubscribe.POST(
    new Request(`https://postbox.test/u/${token}`, { method: "POST" }),
    { params: Promise.resolve({ token }) },
  );
  expect(res.status).toBe(200);
}

function press(token: string) {
  const body = new FormData();
  body.set("t", token);
  return confirm.POST(
    new Request("https://postbox.test/api/subscribe-confirm", { method: "POST", body }),
  );
}

/** The link out of the last email sent, as its reader would press it. */
function linkInEmail(): string {
  const text = h.email.mock.lastCall?.[0].text ?? "";
  const url = text.split(/\s+/).find((word) => word.includes("/s/confirm?t="));
  expect(url, `no confirmation link in: ${text}`).toBeTruthy();
  const token = new URL(url!).searchParams.get("t");
  expect(token).toBeTruthy();
  return token!;
}

const linkIssued = (issuedAt: number) =>
  encodeConfirmToken(
    { workspaceId: ws.id, email, name: null, consentSource: null, issuedAt, nonce: "dbtest-nonce-0002" },
    SECRET,
  );

const people = () => db.select().from(subscribers).where(eq(subscribers.workspaceId, ws.id));
const blocks = (id = ws.id) =>
  db.select().from(suppressions).where(eq(suppressions.workspaceId, id));
const block = (reason: SuppressionReason, id = ws.id) =>
  db.insert(suppressions).values({
    workspaceId: id,
    email,
    reason,
    createdAt: new Date(Date.now() - 60_000),
  });

/**
 * A minute goes by after they unsubscribe. The link is dated by this machine
 * and the block by the database, whose clocks differ by a fraction of a second,
 * which is all these tests would otherwise leave between the two.
 */
const aMinutePasses = () =>
  db
    .update(suppressions)
    .set({ createdAt: new Date(Date.now() - 60_000) })
    .where(eq(suppressions.workspaceId, ws.id));

/** Whether a campaign to the signup list would find them. */
async function onTheList(): Promise<boolean> {
  const rows = await db
    .select({ email: subscribers.email })
    .from(listSubscribers)
    .innerJoin(lists, eq(lists.id, listSubscribers.listId))
    .innerJoin(subscribers, eq(subscribers.id, listSubscribers.subscriberId))
    .where(eq(lists.workspaceId, ws.id));
  return rows.some((row) => row.email === email);
}

describe("signing up again after unsubscribing", () => {
  it("sends them a link, and pressing it puts them back on the list", async () => {
    await signUp();
    await leave();
    await aMinutePasses();
    expect(await people()).toMatchObject([{ status: "unsubscribed" }]);
    expect(h.email).not.toHaveBeenCalled();

    await signUp();
    expect(h.email).toHaveBeenCalledTimes(1);
    expect(h.email.mock.lastCall![0]).toMatchObject({ to: email, workspaceId: ws.id });
    expect(h.email.mock.lastCall![0].text).toContain("unsubscribed from");
    // Not yet: a form is not proof of who filled it in.
    expect(await people()).toMatchObject([{ status: "unsubscribed" }]);
    expect(await blocks()).toHaveLength(1);

    h.welcome.mockClear();
    await press(linkInEmail());
    expect(await blocks()).toEqual([]);
    expect(await people()).toMatchObject([
      {
        email,
        status: "subscribed",
        unsubscribedAt: null,
        consentSource: expect.stringContaining("Double opt-in confirmed"),
      },
    ]);
    expect(h.welcome).toHaveBeenCalledTimes(1);
    expect(await onTheList()).toBe(true);
  });

  it("works through the usual confirmation on double opt-in", async () => {
    await db
      .update(workspaces)
      .set({ requireSignupConfirmation: true })
      .where(eq(workspaces.id, ws.id));
    await block("manual");
    await signUp();
    expect(await blocks()).toHaveLength(1);
    await press(linkInEmail());
    expect(await blocks()).toEqual([]);
    expect(await people()).toMatchObject([{ status: "subscribed" }]);
  });

  it("they can unsubscribe again afterwards, and the used link cannot undo that", async () => {
    await signUp();
    await leave();
    await aMinutePasses();
    await signUp();
    const used = linkInEmail();
    await press(used);
    await leave();
    expect(await people()).toMatchObject([{ status: "unsubscribed" }]);

    await press(used);
    expect(await people()).toMatchObject([{ status: "unsubscribed" }]);
    expect(await blocks()).toHaveLength(1);
  });

  it("answers a stranger exactly as it answers for a new address", async () => {
    await block("manual");
    const returning = await signUp();
    const fresh = await signUp(testEmail("fresh"));
    expect(returning.status).toBe(fresh.status);
    expect(await returning.json()).toEqual(await fresh.json());
  });

  it("sends at most three of these, however often the form is filled in", async () => {
    await block("manual");
    for (let i = 0; i < 5; i += 1) expect((await signUp()).status).toBe(202);
    expect(h.email).toHaveBeenCalledTimes(3);
    const kept = await db
      .select({ bucket: rateLimits.bucket })
      .from(rateLimits)
      .where(returnBuckets());
    expect(kept).toHaveLength(1);
    expect(kept[0]!.bucket).not.toContain("@");

    // The daily prune drops counts after a day; this one lasts thirty.
    const daysAgo = (days: number) =>
      db
        .update(rateLimits)
        .set({ windowStart: new Date(Date.now() - days * 86_400_000) })
        .where(returnBuckets());
    await daysAgo(29);
    await pruneRateLimits();
    await signUp();
    expect(h.email).toHaveBeenCalledTimes(3);
    await daysAgo(31);
    await signUp();
    expect(h.email).toHaveBeenCalledTimes(4);
  });

  it("does not count an email that never went out", async () => {
    await block("manual");
    h.email.mockResolvedValue({ sent: false, error: "provider down" });
    for (let i = 0; i < 4; i += 1) await signUp();
    expect(h.email).toHaveBeenCalledTimes(4);
  });
});

describe("what the link cannot do", () => {
  it("undo an unsubscribe made after it was sent", async () => {
    await block("manual");
    await press(linkIssued(Date.now() - 10 * 60_000));
    expect(await people()).toEqual([]);
    expect(await blocks()).toHaveLength(1);
  });

  it("undo the latest of two unsubscribes, when it was sent between them", async () => {
    await block("manual");
    const between = linkIssued(Date.now() - 30_000);
    await leave();
    expect(await blocks()).toHaveLength(1);
    await press(between);
    expect(await people()).toEqual([]);
    expect(await blocks()).toHaveLength(1);
  });

  it.each(["complaint", "hard_bounce"] as const)(
    "lift an unsubscribe that a %s followed",
    async (reason) => {
      await block("manual");
      const again = await suppressAddress({ workspaceId: ws.id, email, reason });
      expect(again.created).toBe(false);
      expect(await blocks()).toMatchObject([{ reason }]);
      // Nor does unsubscribing afterwards soften it.
      await leave();
      expect(await blocks()).toMatchObject([{ reason }]);

      await signUp();
      expect(h.email).not.toHaveBeenCalled();
      await press(linkIssued(Date.now() + 60_000));
      expect(await people()).toEqual([]);
      expect(await blocks()).toHaveLength(1);
    },
  );

  it.each(["complained", "bounced"] as const)(
    "lift an unsubscribe when the send log says %s, from before that was filed",
    async (status) => {
      await signUp();
      const [person] = await people();
      const [campaign] = await db
        .insert(campaigns)
        .values({ workspaceId: ws.id, name: "News", subject: "News", templateKey: "postcard", body: "Hi" })
        .returning({ id: campaigns.id });
      await db.insert(campaignRecipients).values({
        campaignId: campaign!.id,
        subscriberId: person!.id,
        email,
        unsubscribeToken: generateUnsubscribeToken(),
        status,
      });
      await leave();
      await aMinutePasses();
      expect(await blocks()).toMatchObject([{ reason: "manual" }]);

      await signUp();
      expect(h.email).not.toHaveBeenCalled();
      await press(linkIssued(Date.now()));
      expect(await people()).toMatchObject([{ status: "unsubscribed" }]);
      expect(await blocks()).toHaveLength(1);
    },
  );

  it.each(["complaint", "hard_bounce"] as const)("lift a %s", async (reason) => {
    await block(reason);
    await signUp();
    expect(h.email, "nobody blocked for this reason should be mailed").not.toHaveBeenCalled();
    await press(linkIssued(Date.now()));
    expect(await people()).toEqual([]);
    expect(await blocks()).toMatchObject([{ reason }]);
  });

  it("touch the block another client holds on the same address", async () => {
    await block("manual");
    await block("manual", other.id);
    await press(linkIssued(Date.now()));
    expect(await blocks()).toEqual([]);
    expect(await blocks(other.id)).toHaveLength(1);
  });
});
