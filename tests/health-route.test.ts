import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChainVerification } from "@/lib/hash-chain";
import { quotaState } from "@/lib/email-quota";
import type { WorkspaceSummary } from "@/lib/data";

/**
 * GET /api/cron/health, called for real with its reads stood in for.
 *
 * Its answer is printed in a public GitHub Actions log, so what it says about
 * clients is checked here. So is that both chained logs are verified each day:
 * /privacy promises the staff access log is, and until 28 Dec 2026 nothing did.
 */

type DomainStore = typeof import("@/lib/sending-domain-store");
type FileStore = typeof import("@/lib/attachment-store");

const h = vi.hoisted(() => ({
  capture: vi.fn(),
  fingerprint: vi.fn(),
  adminLog: vi.fn(),
  accessLog: vi.fn(),
  summaries: vi.fn(),
  sending: vi.fn(),
  domains: vi.fn<DomainStore["refreshSendingDomains"]>(),
  abandoned: vi.fn<DomainStore["dropAbandonedDomains"]>(),
  files: vi.fn<FileStore["tidyFiles"]>(),
  /** The timer that each of the two daily jobs races. */
  timer: vi.fn<(ms: number, value: unknown) => Promise<unknown>>(),
}));

vi.mock("@sentry/nextjs", () => ({
  captureMessage: h.capture,
  withScope: (run: (scope: unknown) => void) =>
    run({ setFingerprint: h.fingerprint, setLevel: vi.fn(), setTag: vi.fn(), setContext: vi.fn() }),
}));
vi.mock("@/lib/cron-monitor", () => ({
  withCronMonitor: (_job: string, run: () => Promise<Response>) => run(),
}));
vi.mock("@/lib/data", () => ({ listWorkspaceSummaries: h.summaries }));
vi.mock("@/lib/campaign-send", () => ({
  listSendingCampaigns: h.sending,
  stampUnconfirmedRecipients: async () => ({ groups: [], stamped: 0 }),
}));
vi.mock("@/lib/admin-audit", () => ({ verifyAdminActionLog: h.adminLog }));
vi.mock("@/lib/impersonation", () => ({ verifyImpersonationLog: h.accessLog }));
vi.mock("@/lib/email-quota-store", () => ({ transactionalSentToday: async () => quotaState(3, 100) }));
vi.mock("@/lib/trial-reminder-store", () => ({
  sendTrialReminders: async () => ({ due: 0, sent: 0, failed: 0 }),
}));
vi.mock("@/lib/rate-limit-store", () => ({ pruneRateLimits: async () => 0 }));
vi.mock("@/lib/subscriber-import-store", () => ({ pruneStagedImportRows: async () => 0 }));
vi.mock("@/lib/trash-store", () => ({ purgeExpiredTrash: async () => ({ purged: 0, workspaceIds: [] }) }));
vi.mock("@/lib/forms", () => ({ contactFormState: async () => "live", contactFormAlert: () => null }));
vi.mock("@/lib/sending-domain-store", () => ({
  refreshSendingDomains: h.domains,
  dropAbandonedDomains: h.abandoned,
}));
vi.mock("@/lib/attachment-store", () => ({ tidyFiles: h.files }));
vi.mock("node:timers/promises", () => ({ setTimeout: h.timer }));

const { GET } = await import("@/app/api/cron/health/route");

const clean = {
  ok: true,
  keyed: true,
  total: 2,
  legacyUnverified: 0,
  verified: 2,
  firstBreak: null,
  note: null,
} satisfies ChainVerification;

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

/** A client who had enquiries most days, then none for a month and a half. */
const quiet = {
  id: 90417,
  name: "Open Door Bakery",
  pending: false,
  createdAt: ago(120),
  totalCount: 60,
  firstTicketAt: ago(110),
  lastTicketAt: ago(45),
} satisfies Partial<WorkspaceSummary> as WorkspaceSummary;

const run = () =>
  GET(new Request("https://postbox.test/api/cron/health", { headers: { authorization: "Bearer s3cret" } }));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "s3cret");
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  h.capture.mockReset();
  h.fingerprint.mockReset();
  h.summaries.mockResolvedValue([quiet] satisfies WorkspaceSummary[]);
  h.sending.mockResolvedValue([]);
  h.adminLog.mockResolvedValue(clean);
  h.accessLog.mockResolvedValue(clean);
  h.domains.mockReset().mockResolvedValue({ checked: 0, changed: 0 });
  h.abandoned.mockReset().mockResolvedValue(0);
  h.files.mockReset().mockResolvedValue({ copiedLate: 0, lost: 0, deleted: 0 });
  h.timer.mockReset().mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("answers with how many of each problem there are, and never whose", async () => {
  h.sending.mockResolvedValue([
    {
      campaignId: 777123,
      campaignName: "August news",
      workspaceId: quiet.id,
      workspaceName: quiet.name,
      queued: 40,
      since: ago(3),
    },
  ]);
  const res = await run();
  expect(res.status).toBe(200);
  const text = await res.text();
  const body = JSON.parse(text) as { alerts: unknown; checked: unknown };
  expect(body.alerts).toEqual({ workspace_silent: 1, campaign_stalled: 1 });
  for (const secret of [quiet.name, String(quiet.id), "August news", "777123"]) {
    expect(text, `the public log would show ${secret}`).not.toContain(secret);
  }
  // Sentry, which is private, still says which client.
  expect(h.capture.mock.calls.map(([title]) => String(title)).join(" ")).toContain(quiet.name);
});

it("raises nothing about the two logs while both hold together", async () => {
  h.summaries.mockResolvedValue([]);
  await run();
  expect(h.accessLog).toHaveBeenCalledTimes(1);
  expect(h.adminLog).toHaveBeenCalledTimes(1);
  expect(h.capture).not.toHaveBeenCalled();
});

it("raises a broken staff access log as an error, as one issue that repeats", async () => {
  h.accessLog.mockResolvedValue({
    ...clean,
    ok: false,
    verified: 1,
    firstBreak: { index: 1, id: 8, kind: "row_removed", detail: "The entry before #8 is gone." },
  } satisfies ChainVerification);
  h.summaries.mockResolvedValue([]);
  await run();
  expect(h.capture).toHaveBeenCalledWith("The staff access log's hash chain is broken", "error");
  expect(h.fingerprint).toHaveBeenCalledWith(["impersonation-chain-broken"]);
});

it("raises a staff access log that could not be read as a warning", async () => {
  h.accessLog.mockResolvedValue({
    ...clean,
    ok: false,
    total: 0,
    verified: 0,
    note: "The access log could not be read.",
  } satisfies ChainVerification);
  h.summaries.mockResolvedValue([]);
  await run();
  expect(h.capture).toHaveBeenCalledWith("The staff access log could not be verified", "warning");
});

it("looks at every client's own domain, then gives up the abandoned ones, and says only how many", async () => {
  h.domains.mockResolvedValue({ checked: 4, changed: 2 });
  h.abandoned.mockImplementation(async () => {
    expect(h.domains, "one finished today would be given up").toHaveResolved();
    return 1;
  });
  const res = await run();
  expect(await res.json()).toMatchObject({ ok: true, ownDomains: { checked: 4, changed: 2, dropped: 1 } });
  expect(h.domains).toHaveBeenCalledExactlyOnceWith("all");
});

it("still raises everything else when that look fails or never ends", async () => {
  const silent = expect.stringContaining(quiet.name);
  h.domains.mockRejectedValueOnce(new Error("Resend did not list the domains"));
  expect(await (await run()).json()).toMatchObject({ ok: true, ownDomains: "unchecked", alerts: { workspace_silent: 1 } });
  expect(h.abandoned, "given up without being looked at").not.toHaveBeenCalled();
  expect(h.capture).toHaveBeenCalledWith(silent, expect.anything());

  h.capture.mockClear();
  h.abandoned.mockRejectedValueOnce(new Error("no database"));
  expect(await (await run()).json()).toMatchObject({ ok: true, ownDomains: "unchecked" });

  h.capture.mockClear();
  h.domains.mockReturnValueOnce(new Promise(() => {}));
  // The domains' job starts first, so the first timer is its own.
  h.timer.mockImplementationOnce(async (_ms, late) => late);
  expect(await (await run()).json()).toMatchObject({ ok: true, ownDomains: "unchecked" });
  expect(h.capture).toHaveBeenCalledWith(silent, expect.anything());
  expect(h.capture.mock.invocationCallOrder[0], "the alerts waited for Resend").toBeLessThan(
    h.domains.mock.invocationCallOrder.at(-1)!,
  );
  expect(h.timer.mock.calls.at(-1)![0]).toBeLessThanOrEqual(20_000);
});

it("tidies clients' files, and is not stopped by it", async () => {
  h.files.mockResolvedValueOnce({ copiedLate: 2, lost: 1, deleted: 3 });
  expect(await (await run()).json()).toMatchObject({ files: { copiedLate: 2, lost: 1, deleted: 3 } });

  h.files.mockRejectedValueOnce(new Error("the store is down"));
  expect(await (await run()).json()).toMatchObject({
    ok: true,
    files: "unchecked",
    ownDomains: { checked: 0 },
    alerts: { workspace_silent: 1 },
  });
});

it("says there is nowhere to keep files, not that it could not look", async () => {
  h.files.mockResolvedValueOnce(null);
  expect(await (await run()).json()).toMatchObject({ files: null });
});
