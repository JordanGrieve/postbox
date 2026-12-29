import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";
import { PgDialect } from "drizzle-orm/pg-core";
import type { NewsletterUsage } from "@/lib/newsletter-cap-store";
import { capResets, describeNewsletterCap, monthOf, newsletterCap } from "@/lib/newsletter-cap";
import { diagnoseCampaign, type CampaignHealthInput } from "@/lib/campaign-health";
import { BETA_LIMITS } from "@/lib/pricing";

/**
 * A beta tester's monthly newsletter cap (10 Dec 2026), without a database:
 * the rules, the SQL read as text, and what scheduleCampaign does with each
 * answer. tests/db/newsletter-cap.test.ts runs the same statements against
 * Postgres, races included.
 */

/** The real query builder, with the driver stood in for. */
const h = vi.hoisted(() => ({
  statements: [] as { sql: string; params: unknown[] }[],
  answer: null as null | ((sql: string) => unknown[][]),
  newsletterUsage: vi.fn<() => Promise<NewsletterUsage | null>>(),
}));

vi.mock("@/db", () => ({
  db: drizzle(async (text, params) => {
    h.statements.push({ sql: text.replace(/\s+/g, " "), params });
    return { rows: h.answer?.(text) ?? [] };
  }),
}));
vi.mock("@/lib/outbound-gate-store", () => ({ checkOutbound: vi.fn() }));
vi.mock("@/lib/newsletter-cap-store", async () => ({
  ...(await vi.importActual<typeof import("@/lib/newsletter-cap-store")>("@/lib/newsletter-cap-store")),
  newsletterUsage: h.newsletterUsage,
}));

const { promoteDueStatement, scheduleCampaign } = await import("@/lib/campaign-send");
const { takeNewsletterSlot } = await import("@/lib/newsletter-cap-store");

const dialect = new PgDialect();
const render = (s: Parameters<PgDialect["sqlToQuery"]>[0]) => {
  const q = dialect.sqlToQuery(s);
  return { text: q.sql.replace(/\s+/g, " "), params: q.params };
};

const CAP = BETA_LIMITS.newslettersPerMonth;
const WHEN = new Date("2026-12-31T23:30:00Z");

describe("the rule", () => {
  it("only a beta tester is capped", () => {
    expect(newsletterCap("beta")).toBe(CAP);
    for (const p of ["trial", "starter", "growth", "business"] as const) {
      expect(newsletterCap(p), p).toBeNull();
    }
  });

  it("the month is the UTC calendar month, over a year's end too", () => {
    expect(monthOf(WHEN)).toEqual({
      from: new Date("2026-12-01T00:00:00Z"),
      to: new Date("2027-01-01T00:00:00Z"),
    });
    expect(capResets(WHEN)).toBe("1 January");
  });

  it("the refusal says the cap, how many are used, when it resets, and what carries on", () => {
    const text = describeNewsletterCap({ cap: 4, used: 4, when: WHEN });
    expect(text).toContain("4 newsletters a month");
    expect(text).toContain("sent or scheduled 4 for December 2026");
    expect(text).toContain("1 January");
    expect(text).toMatch(/inbox, replies and welcome emails carry on/);
  });
});

describe("taking a place, as SQL", () => {
  const r = render(takeNewsletterSlot({ workspaceId: 7, campaignId: 9, when: WHEN }));

  it("is bounded by the cap, for this workspace, on the beta only", () => {
    expect(r.params).toContain(CAP);
    expect(r.text).toMatch(/w\.plan = \$\d+/);
    expect(r.params).toContain("beta");
    const bound = [...r.text.matchAll(/workspace_id = \$(\d+)/g)].map((m) => r.params[Number(m[1]) - 1]);
    expect(bound.length).toBeGreaterThanOrEqual(2);
    expect(new Set(bound)).toEqual(new Set([7]));
  });

  it("only moves the fence on from the value it saw, which is what stops two at once", () => {
    expect(r.text).toMatch(/ON CONFLICT \(workspace_id, metric, period\) DO UPDATE SET count = held\.count \+ 1/);
    expect(r.text).toMatch(/WHERE held\.count = \( SELECT seen\.count FROM usage_counters seen/);
    expect(r.params).toContain("2026-12");
  });

  it("leaves out this campaign and imported issues", () => {
    expect(r.text).toMatch(/u\.id <> \$\d+/);
    expect(r.params).toContain(9);
    expect(r.text).toContain("u.import_source IS NULL");
  });
});

describe("the sweep, as SQL", () => {
  const r = render(promoteDueStatement());

  it("starts what is within the cap and sends the rest back to draft, with no date to go out on", () => {
    expect(r.text).toMatch(/plan = \$1 AND place > \$2::int AS over_cap/);
    expect(r.params).toEqual(["beta", CAP, null, null]);
    expect(r.text).toMatch(/SET status = 'sending', updated_at = now\(\) FROM judged j WHERE c\.id = j\.id AND NOT j\.over_cap/);
    expect(r.text).toMatch(/SET status = 'draft', scheduled_at = NULL, updated_at = now\(\) FROM judged j WHERE c\.id = j\.id AND j\.over_cap/);
  });

  it("checks each row is still due as it writes, so a reschedule a moment ago wins", () => {
    expect(r.text.match(/AND c\.status = 'scheduled' AND c\.scheduled_at <= now\(\) (\)|RETURNING)/g)).toHaveLength(2);
  });
});

describe("scheduleCampaign", () => {
  const queued: { of: number } = { of: 1 };
  const armings = () => h.statements.filter((s) => s.sql.includes('update "campaigns"'));

  beforeEach(() => {
    h.statements.length = 0;
    h.newsletterUsage.mockReset();
    queued.of = 1;
    h.answer = (text) => {
      if (text.includes('update "campaigns"')) return [];
      if (text.includes('"campaign_recipients"')) return queued.of ? [["queued", queued.of]] : [];
      // getCampaign: a value per column selected. Only the status is read.
      const columns = text.slice(text.indexOf("select") + 6, text.indexOf("from")).split(",");
      return [columns.map((c) => (c.includes('"status"') ? "draft" : null))];
    };
  });

  it("takes the place and arms the campaign in ONE statement", async () => {
    h.newsletterUsage.mockResolvedValue({ cap: CAP, used: CAP });
    await scheduleCampaign(7, 9, WHEN);
    expect(armings()).toHaveLength(1);
    const { sql } = armings()[0]!;
    expect(sql).toMatch(/^with "slot" as \( INSERT INTO usage_counters/);
    expect(sql).toMatch(/and \( EXISTS \(SELECT 1 FROM slot\) OR NOT EXISTS \( SELECT 1 FROM workspaces w/);
  });

  it("says the cap is reached, with the numbers, without trying again", async () => {
    h.newsletterUsage.mockResolvedValue({ cap: CAP, used: CAP });
    expect(await scheduleCampaign(7, 9, WHEN)).toEqual({ error: "newsletter_cap", cap: CAP, used: CAP });
    expect(armings()).toHaveLength(1);
  });

  it("asks again when it lost a race for a place that is still there", async () => {
    h.newsletterUsage
      .mockResolvedValueOnce({ cap: CAP, used: CAP - 1 })
      .mockResolvedValueOnce({ cap: CAP, used: CAP });
    expect(await scheduleCampaign(7, 9, WHEN)).toMatchObject({ error: "newsletter_cap" });
    expect(armings()).toHaveLength(2);
  });

  it("gives up rather than go round for ever", async () => {
    h.newsletterUsage.mockResolvedValue({ cap: CAP, used: 0 });
    expect(await scheduleCampaign(7, 9, WHEN)).toEqual({ error: "busy" });
    expect(armings().length).toBeLessThanOrEqual(5);
  });

  it("without a cap, nobody queued is still the answer", async () => {
    queued.of = 0;
    h.newsletterUsage.mockResolvedValue(null);
    expect(await scheduleCampaign(7, 9, WHEN)).toEqual({ error: "no_recipients" });
    expect(armings()).toHaveLength(1);
  });
});

describe("what the composer is told", () => {
  const input = (over: Partial<CampaignHealthInput>): CampaignHealthInput => ({
    status: "draft",
    recipients: { queued: 3, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 },
    postalAddress: "1 Example Street",
    emailAllowance: null,
    newsletterCap: { cap: 4, used: 4, when: WHEN },
    env: { sweepConfigured: true, senderConfigured: true, deliveryLive: true },
    ...over,
  });
  const messages = (over: Partial<CampaignHealthInput>) =>
    diagnoseCampaign(input(over))
      .blockers.filter((b) => b.code === "newsletter_cap_reached")
      .map((b) => b.message);

  it("a draft hears the cap; one already scheduled has its place", () => {
    expect(messages({})).toEqual([describeNewsletterCap({ cap: 4, used: 4, when: WHEN })]);
    expect(messages({ status: "scheduled" })).toEqual([]);
  });

  it("one that is sending is never called stuck by it", () => {
    expect(messages({ status: "sending" })).toEqual([]);
    expect(diagnoseCampaign(input({ status: "sending" })).state).toBe("sending");
  });

  it("says nothing with room left, or no cap", () => {
    expect(messages({ newsletterCap: { cap: 4, used: 3, when: WHEN } })).toEqual([]);
    expect(messages({ newsletterCap: null })).toEqual([]);
  });
});
