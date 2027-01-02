import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Viewer } from "../lib/viewer";

/**
 * The setup questions, apart from the form (tests/setup-questions-form.test.tsx):
 * what counts as an answer, who is asked, what the server does with what it is
 * sent, and which workspaces the migration counts as asked already.
 */

const h = vi.hoisted(() => ({
  viewer: null as unknown,
  listMailPage: vi.fn(async () => []),
  refresh: vi.fn(),
  recordOperatorAction: vi.fn<typeof import("../lib/operator-actions").recordOperatorAction>(),
  saveSetupAnswers: vi.fn<typeof import("../lib/setup-store").saveSetupAnswers>(async () => {}),
  skipSetupQuestions: vi.fn<typeof import("../lib/setup-store").skipSetupQuestions>(async () => {}),
}));

vi.mock("@/lib/viewer", () => ({ resolveViewer: async () => h.viewer }));
vi.mock("@/lib/operator-actions", () => ({ recordOperatorAction: h.recordOperatorAction }));
vi.mock("@/lib/setup-store", () => ({
  saveSetupAnswers: h.saveSetupAnswers,
  skipSetupQuestions: h.skipSetupQuestions,
}));
vi.mock("@/lib/onboarding-query", () => ({ getOnboardingProgress: async () => null }));
vi.mock("next/cache", () => ({ refresh: h.refresh }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirected to ${to}`);
  },
}));
vi.mock("../app/(dashboard)/queries", async (orig) => ({
  ...(await orig<typeof import("../app/(dashboard)/queries")>()),
  listMailPage: h.listMailPage,
  mailCounts: async () =>
    ({ inbox: 0, closed: 0 }) satisfies Awaited<
      ReturnType<typeof import("../app/(dashboard)/queries").mailCounts>
    >,
}));

import {
  saveSetupAnswersAction,
  skipSetupQuestionsAction,
} from "../app/(dashboard)/getting-started/business/actions";
import InboxPage from "../app/(dashboard)/inbox/page";
import { needsSetupQuestions, parseSetupAnswers } from "../lib/setup-answers";
import type { Workspace } from "../db/schema";

const ANSWERS = {
  name: "Open Door Bakery",
  siteBuilder: "shopify",
  hours: { days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" },
  timezone: "Europe/London",
  autoReply: true,
};

const workspace = (setupAskedAt: Date | null) =>
  ({ id: 7, name: "Open Door Bakery", setupAskedAt }) satisfies Partial<Workspace> as Workspace;

type Client = Extract<Viewer, { agentRole: unknown }>;
const client = (over: Partial<Client> = {}): Viewer => ({
  isAdmin: false,
  email: "emma@opendoorbakery.co.uk",
  agentEmail: "emma@opendoorbakery.co.uk",
  workspace: workspace(null),
  agentRole: "owner",
  ...over,
});
const operator: Viewer = {
  isAdmin: true,
  email: "ops@postbox.help",
  workspace: workspace(null),
  impersonation: null,
};
const nobody: Viewer = { isAdmin: false, email: "new@example.com", workspace: null };

beforeEach(() => {
  vi.clearAllMocks();
  h.viewer = client();
  h.recordOperatorAction.mockResolvedValue(null);
});

describe("parseSetupAnswers", () => {
  it("takes the answers as they are, and tidies the name", () => {
    expect(parseSetupAnswers({ ...ANSWERS, name: "  Open Door Bakery " })).toEqual({
      ok: true,
      answers: ANSWERS,
    });
  });

  it("points at the answer that needs changing", () => {
    expect(parseSetupAnswers({ ...ANSWERS, name: "   " })).toMatchObject({ ok: false, field: "name" });
    expect(parseSetupAnswers({ ...ANSWERS, hours: { ...ANSWERS.hours, days: [] } })).toMatchObject({
      ok: false,
      field: "hours",
    });
    expect(parseSetupAnswers({ ...ANSWERS, hours: { ...ANSWERS.hours, end: "09:00" } })).toMatchObject({
      ok: false,
      field: "hours",
    });
  });

  it("takes no answer about the website, and refuses one that is not on the list", () => {
    expect(parseSetupAnswers({ ...ANSWERS, siteBuilder: null })).toMatchObject({
      ok: true,
      answers: { siteBuilder: null },
    });
    for (const siteBuilder of ["geocities", "", 4, undefined]) {
      expect(parseSetupAnswers({ ...ANSWERS, siteBuilder }), String(siteBuilder)).toMatchObject({ ok: false });
    }
  });

  it("keeps an address that was not asked apart from one that was cleared", () => {
    const parsed = parseSetupAnswers(ANSWERS);
    expect(parsed.ok && "postalAddress" in parsed.answers).toBe(false);
    expect(parseSetupAnswers({ ...ANSWERS, postalAddress: "  " })).toMatchObject({
      ok: true,
      answers: { postalAddress: null },
    });
    expect(parseSetupAnswers({ ...ANSWERS, postalAddress: " 12 Mill Lane " })).toMatchObject({
      ok: true,
      answers: { postalAddress: "12 Mill Lane" },
    });
  });

  it("refuses anything that did not come from the form", () => {
    for (const raw of [
      null,
      undefined,
      "x",
      {},
      { ...ANSWERS, autoReply: "yes" },
      { ...ANSWERS, timezone: "Europe/Lundon" },
      { ...ANSWERS, hours: "9 to 5" },
    ]) {
      expect(parseSetupAnswers(raw), JSON.stringify(raw)).toMatchObject({ ok: false });
    }
  });
});

describe("who is asked", () => {
  it("an owner nobody has asked, once", () => {
    expect(needsSetupQuestions(client())).toBe(true);
    expect(needsSetupQuestions(client({ workspace: workspace(new Date()) }))).toBe(false);
  });

  it("not a teammate, an operator looking around, or somebody with no workspace", () => {
    expect(needsSetupQuestions(client({ agentRole: "member" }))).toBe(false);
    expect(needsSetupQuestions(operator)).toBe(false);
    expect(needsSetupQuestions(nobody)).toBe(false);
  });

  const open = () => InboxPage({ searchParams: Promise.resolve({}) });

  it("the inbox opens the questions first, before reading anything", async () => {
    await expect(open()).rejects.toThrow("redirected to /getting-started/business");
    expect(h.listMailPage).not.toHaveBeenCalled();
  });

  it("and opens itself for everybody else", async () => {
    for (const viewer of [client({ workspace: workspace(new Date()) }), client({ agentRole: "member" }), operator]) {
      h.listMailPage.mockClear();
      h.viewer = viewer;
      await open();
      expect(h.listMailPage).toHaveBeenCalledTimes(1);
    }
  });
});

describe("saving", () => {
  it("writes to the workspace in the session, whatever was sent", async () => {
    const sent = { ...ANSWERS, workspaceId: 99, id: 99 };
    expect(await saveSetupAnswersAction(sent)).toEqual({ ok: true });
    expect(h.saveSetupAnswers).toHaveBeenCalledExactlyOnceWith(7, ANSWERS);
    // Or the navigation goes on showing the old name.
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when an answer is refused, nobody is signed in, or an operator cannot be recorded", async () => {
    expect(await saveSetupAnswersAction({ ...ANSWERS, name: "" })).toMatchObject({ ok: false, field: "name" });

    h.recordOperatorAction.mockResolvedValue("Not recorded.");
    expect(await saveSetupAnswersAction(ANSWERS)).toEqual({ ok: false, field: null, error: "Not recorded." });

    h.viewer = nobody;
    expect(await saveSetupAnswersAction(ANSWERS)).toMatchObject({ ok: false, field: null });
    expect(h.saveSetupAnswers).not.toHaveBeenCalled();
  });
});

describe("Skip for now", () => {
  it("is remembered for the owner being asked", async () => {
    await skipSetupQuestionsAction();
    expect(h.skipSetupQuestions).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("does nothing for anybody who was not being asked", async () => {
    for (const viewer of [client({ agentRole: "member" }), operator, nobody]) {
      h.viewer = viewer;
      await skipSetupQuestionsAction();
    }
    expect(h.skipSetupQuestions).not.toHaveBeenCalled();
  });
});

describe("migration 0044", () => {
  const dir = join(process.cwd(), "db", "migrations");
  const file = readdirSync(dir).find((f) => f.startsWith("0044_"));
  const statements = readFileSync(join(dir, file ?? "missing"), "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.replace(/^\s*--.*$/gm, "").replace(/\s+/g, " ").trim());

  it("adds two columns the code already running can ignore", () => {
    expect(statements.slice(0, 2)).toEqual([
      'ALTER TABLE "workspaces" ADD COLUMN "setup_asked_at" timestamp with time zone;',
      'ALTER TABLE "workspaces" ADD COLUMN "site_builder" text;',
    ]);
  });

  /*
    Without this every client already using Postbox would be sent to the
    questions the next time they opened their inbox.
  */
  it("counts a workspace whose owner has an account as asked, and no other", () => {
    expect(statements).toHaveLength(3);
    expect(statements[2]).toBe(
      'UPDATE "workspaces" SET "setup_asked_at" = now() WHERE EXISTS ( SELECT 1 FROM "agents" ' +
        'WHERE "agents"."workspace_id" = "workspaces"."id" ' +
        "AND \"agents\".\"role\" = 'owner' " +
        "AND left(\"agents\".\"clerk_user_id\", 7) <> 'INVITE_' " +
        "AND left(\"agents\".\"clerk_user_id\", 5) <> 'SEED_' );",
    );
  });
});
