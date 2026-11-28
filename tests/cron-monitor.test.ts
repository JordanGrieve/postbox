import { describe, expect, it, vi, afterEach } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkInsEnabled,
  CRON_MONITORS,
  sweepSchedule,
  withCronMonitor,
  type CheckInDeps,
  type CronJob,
} from "@/lib/cron-monitor";

/**
 * Sentry Cron Monitors for the scheduled jobs (lib/cron-monitor.ts).
 *
 * Two promises, both checked here:
 *  1. each monitor expects runs on the schedule its workflow actually has —
 *     a monitor on the wrong schedule alerts on healthy runs or sleeps
 *     through dead ones, and nothing else would notice the drift;
 *  2. a check-in never changes what the job does or answers, whatever Sentry
 *     does.
 */

const ROOT = process.cwd();
const WORKFLOWS = join(ROOT, ".github/workflows");

type ScheduledWorkflow = { file: string; crons: string[]; jobs: string[] };

/** Every workflow with a schedule, the crontabs it lists and the cron route(s) it calls. */
function scheduledWorkflows(): ScheduledWorkflow[] {
  return readdirSync(WORKFLOWS)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((file) => {
      const text = readFileSync(join(WORKFLOWS, file), "utf8");
      const crons = [...text.matchAll(/^\s*-\s*cron:\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
      const jobs = [...new Set([...text.matchAll(/\/api\/cron\/([a-z0-9-]+)/g)].map((m) => m[1]))];
      return { file, crons, jobs };
    })
    .filter((w) => w.crons.length > 0);
}

const MONITORED = Object.keys(CRON_MONITORS) as CronJob[];

describe("every scheduled job has a monitor on its workflow's schedule", () => {
  const workflows = scheduledWorkflows();

  it("finds the scheduled workflows (a discovery that finds nothing proves nothing)", () => {
    expect(workflows.map((w) => w.file).sort()).toEqual(
      expect.arrayContaining(["auto-reply-sweep.yml", "campaign-sweep.yml", "health-check.yml"]),
    );
  });

  for (const w of workflows) {
    describe(w.file, () => {
      it("has one schedule and calls one cron route", () => {
        expect(w.crons).toHaveLength(1);
        expect(w.jobs).toHaveLength(1);
      });

      it("that route has a monitor", () => {
        expect(MONITORED).toContain(w.jobs[0]);
      });

      it("whose crontab is the workflow's, character for character", () => {
        const monitor = CRON_MONITORS[w.jobs[0] as CronJob];
        expect(monitor.config.schedule).toEqual({ type: "crontab", value: w.crons[0] });
      });
    });
  }

  it("and no monitor waits for a workflow that does not exist", () => {
    const driven = workflows.flatMap((w) => w.jobs);
    for (const job of MONITORED) expect(driven).toContain(job);
  });

  it("every cron route is monitored", () => {
    const routes = readdirSync(join(ROOT, "app/api/cron")).filter((d) =>
      existsSync(join(ROOT, "app/api/cron", d, "route.ts")),
    );
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.sort()).toEqual([...MONITORED].sort());
  });

  it("monitors are in UTC, as GitHub's cron is, with unique slugs", () => {
    const slugs = MONITORED.map((j) => CRON_MONITORS[j].slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const job of MONITORED) {
      const { config } = CRON_MONITORS[job];
      expect(config.timezone).toBe("UTC");
      expect(config.maxRuntime).toBeGreaterThanOrEqual(1);
      expect(config.checkinMargin).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("each cron route checks in, after its secret check", () => {
  for (const job of MONITORED) {
    it(`/api/cron/${job}`, () => {
      const src = readFileSync(join(ROOT, "app/api/cron", job, "route.ts"), "utf8");
      const auth = src.indexOf("authorizeCronRequest(");
      const monitor = src.indexOf(`withCronMonitor("${job}"`);
      expect(auth).toBeGreaterThan(-1);
      expect(monitor).toBeGreaterThan(-1);
      // A check-in before the secret would let any stranger's request count
      // as a run and satisfy the monitor.
      expect(monitor).toBeGreaterThan(auth);
    });
  }
});

describe("sweepSchedule", () => {
  it("writes the two shapes campaign-sweep.yml uses", () => {
    expect(sweepSchedule(24)).toEqual({ type: "crontab", value: "0 * * * *" });
    expect(sweepSchedule(288)).toEqual({ type: "crontab", value: "*/5 * * * *" });
    expect(sweepSchedule(96)).toEqual({ type: "crontab", value: "*/15 * * * *" });
  });

  it("falls back to an interval rather than throwing for anything else", () => {
    expect(sweepSchedule(7)).toEqual({ type: "interval", value: 206, unit: "minute" });
  });
});

// ── The wrapper ───────────────────────────────────────────────────

type Captured = Parameters<CheckInDeps["captureCheckIn"]>;

function fakeDeps(overrides: Partial<CheckInDeps> = {}) {
  const calls: Captured[] = [];
  const flushes: number[] = [];
  const deps = {
    enabled: () => true,
    captureCheckIn: (checkIn, config) => {
      calls.push([checkIn, config]);
      return "check-in-1";
    },
    flush: async (ms) => {
      flushes.push(ms);
      return true;
    },
    afterResponse: (task) => {
      void task();
    },
    ...overrides,
  } satisfies CheckInDeps;
  return { deps, calls, flushes };
}

const ok = () => Promise.resolve(new Response("{}", { status: 200 }));

describe("withCronMonitor", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("checks in when the run starts and when it ends, with the monitor's config", async () => {
    const { deps, calls } = fakeDeps();
    const res = await withCronMonitor("campaigns", ok, deps);
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual([
      { monitorSlug: "postbox-campaign-sweep", status: "in_progress" },
      CRON_MONITORS.campaigns.config,
    ]);
    expect(calls[1][0]).toMatchObject({
      monitorSlug: "postbox-campaign-sweep",
      status: "ok",
      checkInId: "check-in-1",
    });
    expect(calls[1][1]).toEqual(CRON_MONITORS.campaigns.config);
  });

  it("leaves the flush until after the response", async () => {
    const tasks: (() => Promise<void>)[] = [];
    const { deps, flushes } = fakeDeps({ afterResponse: (task) => void tasks.push(task) });
    await withCronMonitor("health", ok, deps);
    expect(flushes).toEqual([]);
    expect(tasks).toHaveLength(1);
    await tasks[0]();
    expect(flushes).toEqual([2000]);
  });

  it("a job that answers 503 is a failed run, and its 503 is returned untouched", async () => {
    const { deps, calls } = fakeDeps();
    const refusal = new Response('{"error":"Campaign sending not configured."}', { status: 503 });
    const res = await withCronMonitor("campaigns", async () => refusal, deps);
    expect(res).toBe(refusal);
    expect(calls[1][0]).toMatchObject({ status: "error" });
  });

  it("a job that throws is a failed run, and the same error is thrown", async () => {
    const { deps, calls } = fakeDeps();
    const boom = new Error("database down");
    await expect(withCronMonitor("auto-replies", () => Promise.reject(boom), deps)).rejects.toBe(
      boom,
    );
    expect(calls[1][0]).toMatchObject({ monitorSlug: "postbox-auto-reply-sweep", status: "error" });
  });

  it("checks in nothing outside production", async () => {
    const { deps, calls, flushes } = fakeDeps({ enabled: () => false });
    const res = await withCronMonitor("health", ok, deps);
    expect(res.status).toBe(200);
    expect(calls).toEqual([]);
    expect(flushes).toEqual([]);
  });

  it("only VERCEL_ENV=production counts as production", () => {
    // A preview or a dev server with the DSN would otherwise create a monitor
    // per environment, each expecting runs that never come there.
    expect(checkInsEnabled("production")).toBe(true);
    expect(checkInsEnabled("preview")).toBe(false);
    expect(checkInsEnabled("development")).toBe(false);
    expect(checkInsEnabled(undefined)).toBe(false);
  });
});

describe("Sentry can never break the job", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("an SDK that throws on every check-in: the job runs once and answers as it would have", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const run = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    const { deps } = fakeDeps({
      captureCheckIn: () => {
        throw new Error("Sentry SDK exploded");
      },
    });
    const res = await withCronMonitor("campaigns", run, deps);
    expect(run).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("an SDK that throws does not swallow the job's own error either", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const boom = new Error("the job's own failure");
    const { deps } = fakeDeps({
      captureCheckIn: () => {
        throw new Error("Sentry SDK exploded");
      },
    });
    await expect(withCronMonitor("health", () => Promise.reject(boom), deps)).rejects.toBe(boom);
  });

  it("an unreachable Sentry (the flush rejects) changes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps } = fakeDeps({ flush: () => Promise.reject(new Error("ECONNREFUSED")) });
    const res = await withCronMonitor("auto-replies", ok, deps);
    expect(res.status).toBe(200);
    // Let the background flush settle: it must not surface as a rejection.
    await new Promise((r) => setTimeout(r, 0));
  });

  it("outside a request, where after() throws, the flush still runs in the background", async () => {
    const { deps, flushes } = fakeDeps({
      afterResponse: () => {
        throw new Error("`after` was called outside a request scope");
      },
    });
    const res = await withCronMonitor("health", ok, deps);
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(flushes).toEqual([2000]);
  });

  it("a gate that throws runs the job without a check-in", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, calls } = fakeDeps({
      enabled: () => {
        throw new Error("env unreadable");
      },
    });
    expect((await withCronMonitor("health", ok, deps)).status).toBe(200);
    expect(calls).toEqual([]);
  });

  it("the real SDK with no DSN: production, no client, and the response is untouched", async () => {
    // No Sentry.init has run in this process, which is exactly a deployment
    // with SENTRY_DSN unset. captureCheckIn finds no client and returns; the
    // real `after` throws outside a request and the flush goes background.
    vi.stubEnv("VERCEL_ENV", "production");
    const body = '{"ok":true,"checked":3}';
    const res = await withCronMonitor(
      "health",
      async () => new Response(body, { status: 200 }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(body);
  });
});
