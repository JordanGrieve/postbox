import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { Campaign } from "@/db/schema";
import type { DueCampaign } from "@/lib/campaign-send";
import type { OutboundVerdict } from "@/lib/outbound-gate-store";

/**
 * One shop's broken domain must not stop another shop's newsletter.
 *
 * Resend answers an unverified domain with a 403, which the deliverer calls
 * `paused`, and the sweep stops for everybody on a `paused`, because every
 * newsletter leaves through the same account. That is right when the address
 * refused is Postbox's. When it is one shop's own it would let that shop's DNS
 * stop the whole product's newsletters, every hour, until they fixed it.
 *
 * The sweep, the batch, the deliverer and the sender are all the real ones.
 * Only the database and Resend are stood in for. The SQL is tested against a
 * real database in tests/db/campaign-sweep.test.ts.
 */

const h = vi.hoisted(() => ({
  /** What each select answers, in the order the sweep asks. */
  selects: [] as unknown[][],
  execute: vi.fn(),
  send: vi.fn(),
  retireSender: vi.fn(async () => {}),
  captureMessage: vi.fn(),
}));

vi.mock("@/db", () => {
  const select = () => {
    const query = {
      then: (resolve: (rows: unknown[]) => void) => resolve(h.selects.shift() ?? []),
      from: () => query,
      innerJoin: () => query,
      where: () => query,
      orderBy: () => query,
      limit: () => query,
    };
    return query;
  };
  const update = () => ({ set: () => ({ where: async () => {} }) });
  return { db: { select, update, execute: h.execute } };
});
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: h.send };
  },
}));
vi.mock("@/lib/sending-domain-store", () => ({ retireSender: h.retireSender }));
vi.mock("@/lib/outbound-gate-store", () => ({
  checkOutbound: async () => ({ ok: true, monthlyRemaining: 400 }) satisfies OutboundVerdict,
}));
vi.mock("@/lib/usage-store", () => ({ recordUsage: vi.fn() }));
vi.mock("@/lib/email-quota-store", () => ({ recordTransactionalSend: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({
  withScope: (run: (scope: Record<string, () => void>) => void) =>
    run({ setFingerprint: () => {}, setTag: () => {}, setContext: () => {} }),
  captureMessage: h.captureMessage,
}));

const { runCampaignSweep } = await import("@/lib/campaign-sweep-run");

type Payload = { from: string; to: string[] };
type Answer = Awaited<ReturnType<import("resend").Resend["emails"]["send"]>>;

const SHARED = "news@news.postbox.test";

/** Resend, with these domains unverified. */
function unverified(...domains: string[]) {
  h.send.mockImplementation(async (payload: Payload): Promise<Answer> => {
    const broken = domains.find((d) => payload.from.endsWith(`@${d}>`));
    if (!broken) return { data: { id: "em_1" }, error: null, headers: null };
    return {
      data: null,
      error: {
        name: "validation_error",
        message: `The ${broken} domain is not verified. Please, add and verify your domain`,
        statusCode: 403,
      },
      headers: null,
    };
  });
}

function due(id: number, workspaceName: string, senderEmail: string | null): DueCampaign {
  return {
    id,
    workspaceId: id * 10,
    workspaceName,
    senderEmail,
    legalName: null,
    postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
    brandAccentHex: null,
    brandSignOff: null,
    brandLogo: null,
    inboundEmail: `shop-${id}@postbox.test`,
  };
}

function campaign(id: number): Campaign {
  return {
    id,
    workspaceId: id * 10,
    status: "sending",
    subject: "We open late on Saturdays",
    preheader: null,
    templateKey: "postcard",
    body: "Hello.",
    heroImageUrl: null,
    heroImageAlt: null,
    products: null,
    scheduledAt: new Date("2027-01-01T09:00:00Z"),
  } satisfies Partial<Campaign> as Campaign;
}

const queued = (...emails: string[]) =>
  emails.map((email, i) => ({ id: i + 1, email, token: `token-${email}`, subscriberId: null }));

const sent = () =>
  h.send.mock.calls.map((call) => {
    const payload = call[0] as Payload;
    return [payload.from, payload.to[0]];
  });

/** A whole pass, with the deliverer's pacing waited out at once. */
async function sweep() {
  const run = runCampaignSweep();
  await vi.runAllTimersAsync();
  return run;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubEnv("CAMPAIGN_FROM_ADDRESS", SHARED);
  vi.stubEnv("CAMPAIGN_DELIVERY_MODE", "resend");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  h.selects.length = 0;
  const dialect = new PgDialect();
  h.execute.mockImplementation(async (statement: SQL) => {
    const text = dialect.sqlToQuery(statement).sql;
    // Claiming a person, putting one back, and closing the campaign.
    if (text.includes("AS unclear_since")) return { rows: [{ unclear_since: null }] };
    if (text.includes("row_back")) return { rows: [{ status: "queued" }] };
    if (text.includes("RETURNING c.status")) return { rows: [{ status: "sent" }] };
    return { rows: [] };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("two shops' newsletters in one sweep", () => {
  const BROKEN = "Open Door Bakery <hello@bakery.example>";

  it("both go out when the first shop's domain has stopped working", async () => {
    h.selects.push(
      [due(1, "Open Door Bakery", "hello@bakery.example"), due(2, "Corner Shop", null)],
      [campaign(1)],
      queued("a@example.com", "b@example.com"),
      [campaign(2)],
      queued("c@example.com"),
    );
    unverified("bakery.example");

    expect(await sweep()).toMatchObject({
      ok: true,
      summary: { campaigns: 2, delivered: 3, failed: 0, putBack: 0, completed: 2, errored: 0 },
    });
    expect(sent()).toEqual([
      [BROKEN, "a@example.com"],
      [`Open Door Bakery <${SHARED}>`, "a@example.com"],
      [`Open Door Bakery <${SHARED}>`, "b@example.com"],
      [`Corner Shop <${SHARED}>`, "c@example.com"],
    ]);
    expect(h.retireSender.mock.calls).toEqual([[BROKEN]]);
    expect(h.captureMessage).not.toHaveBeenCalled();
  });

  it("each is from its own shop's address while that works", async () => {
    h.selects.push(
      [due(1, "Open Door Bakery", "hello@bakery.example"), due(2, "Corner Shop", null)],
      [campaign(1)],
      queued("a@example.com"),
      [campaign(2)],
      queued("c@example.com"),
    );
    unverified();
    await sweep();
    expect(sent()).toEqual([
      [BROKEN, "a@example.com"],
      [`Corner Shop <${SHARED}>`, "c@example.com"],
    ]);
    expect(h.retireSender).not.toHaveBeenCalled();
  });

  it("the sweep still stops for everybody when the address refused is ours", async () => {
    h.selects.push(
      [due(1, "Open Door Bakery", null), due(2, "Corner Shop", null)],
      [campaign(1)],
      queued("a@example.com", "b@example.com"),
      [campaign(2)],
      queued("c@example.com"),
    );
    unverified("news.postbox.test");

    expect(await sweep()).toMatchObject({
      ok: true,
      summary: { campaigns: 1, delivered: 0, failed: 0, putBack: 1 },
    });
    expect(sent()).toEqual([[`Open Door Bakery <${SHARED}>`, "a@example.com"]]);
    expect(h.captureMessage).toHaveBeenCalledTimes(1);
  });
});
