import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { SWEEPS_PER_DAY } from "./campaign-schedule";

/**
 * Sentry Cron Monitors for the scheduled jobs, so a job that STOPS RUNNING
 * raises an alert instead of nothing.
 *
 * ── WHY ──
 * The three jobs are driven by GitHub Actions cron (.github/workflows), which
 * is best effort: ticks are delayed, dropped under load with no retry, and
 * the whole schedule is disabled after 60 days without a commit. Each
 * workflow goes red when a run FAILS, but a run that never starts is not red,
 * it is absent — and absence is what nothing noticed. A Sentry monitor
 * expects a check-in on a schedule and alerts when one does not come.
 *
 * ── SENTRY CREATES THEM ──
 * Every check-in carries its monitor's config (schedule, margin, runtime,
 * timezone), so the first production run creates the monitor and every run
 * after keeps it in step with this file. Nothing is set up by hand in Sentry
 * except who receives the alert (HUMAN_ACTIONS.md).
 *
 * ── THE SCHEDULES COME FROM THE WORKFLOWS' OWN SOURCE ──
 * The campaign sweep's crontab is derived from SWEEPS_PER_DAY, the constant
 * tests/campaign-schedule.test.ts already pins to campaign-sweep.yml. The
 * other two have no constant; their crontabs are written here once.
 * tests/cron-monitor.test.ts fails if any monitor's crontab differs from its
 * workflow's, and if a scheduled workflow has no monitor at all.
 *
 * ── IT CAN NEVER BREAK THE JOB ──
 * Every call into Sentry is wrapped: with no DSN the SDK has no client and
 * does nothing; if Sentry is unreachable the flush times out after the
 * response has gone; if the SDK itself throws, the job runs and answers
 * exactly as it would have. The job's own result, status and exceptions pass
 * through untouched.
 *
 * ── PRODUCTION ONLY ──
 * Monitors are per environment in Sentry. One local `curl` of a cron route
 * with the dev DSN would create a "development" monitor that then expects a
 * check-in every hour, for ever, and alerts on every one it misses. So only a
 * production deployment checks in, and only after the caller has proved it
 * holds CRON_SECRET: a stranger hitting the URL must neither satisfy the
 * monitor nor mark it failed.
 */

export type CronJob = "campaigns" | "auto-replies" | "health";

type CheckIn = Parameters<typeof Sentry.captureCheckIn>[0];
type MonitorConfig = NonNullable<Parameters<typeof Sentry.captureCheckIn>[1]>;
type MonitorSchedule = MonitorConfig["schedule"];

export type CronMonitor = { slug: string; config: MonitorConfig };

/**
 * The crontab for `runsPerDay` evenly spaced runs, in the two shapes the
 * sweep workflow uses (and tests/campaign-schedule.test.ts accepts): once an
 * hour on the hour, or a step of minutes that divides the hour.
 *
 * Any other count comes back as an interval rather than a throw. A throw
 * here would happen at import, inside the route, and take the sweep down;
 * an interval still monitors, and the test above fails because it is not
 * the workflow's crontab.
 */
export function sweepSchedule(runsPerDay: number): MonitorSchedule {
  const minutes = 1440 / runsPerDay;
  if (minutes === 60) return { type: "crontab", value: "0 * * * *" };
  if (Number.isInteger(minutes) && minutes > 0 && minutes < 60 && 60 % minutes === 0) {
    return { type: "crontab", value: `*/${minutes} * * * *` };
  }
  return { type: "interval", value: Math.max(1, Math.round(minutes)), unit: "minute" };
}

/*
  Margins and thresholds, per job.

  checkinMargin: minutes late a check-in may be before the slot counts as
  missed. GitHub delays scheduled runs, worst at the top of the hour, so the
  hourly sweep gets half an hour. Sentry advises keeping it no wider than the
  interval, which is why the quarter-hour job gets fifteen.

  maxRuntime: minutes a run may stay in progress before it counts as failed.
  Each route's maxDuration is sixty seconds and each workflow gives up after
  five minutes; a run still going at five is dead.

  failureIssueThreshold: consecutive missed or failed runs before an issue.
  GitHub drops single ticks as a matter of course, so the frequent jobs alert
  on a pattern rather than on one lost tick: two hours with no campaign sweep,
  an hour with no auto-reply sweep. The daily check alerts on its first miss.
*/
export const CRON_MONITORS = {
  campaigns: {
    slug: "postbox-campaign-sweep",
    config: {
      schedule: sweepSchedule(SWEEPS_PER_DAY),
      checkinMargin: 30,
      maxRuntime: 5,
      timezone: "UTC",
      failureIssueThreshold: 2,
      recoveryThreshold: 1,
    },
  },
  "auto-replies": {
    slug: "postbox-auto-reply-sweep",
    config: {
      // Every fifteen minutes, as .github/workflows/auto-reply-sweep.yml says.
      schedule: { type: "crontab", value: "*/15 * * * *" },
      checkinMargin: 15,
      maxRuntime: 5,
      timezone: "UTC",
      failureIssueThreshold: 4,
      recoveryThreshold: 1,
    },
  },
  health: {
    slug: "postbox-health-check",
    config: {
      // Daily at 09:00 UTC, as .github/workflows/health-check.yml says.
      schedule: { type: "crontab", value: "0 9 * * *" },
      checkinMargin: 60,
      maxRuntime: 5,
      timezone: "UTC",
      failureIssueThreshold: 1,
      recoveryThreshold: 1,
    },
  },
} as const satisfies Record<CronJob, CronMonitor>;

/** How long the flush after the response may wait for Sentry. */
const FLUSH_TIMEOUT_MS = 2000;

/** The IO, injectable so a test can stand in a Sentry that fails. */
export type CheckInDeps = {
  /** Whether this deployment checks in at all. */
  enabled: () => boolean;
  captureCheckIn: (checkIn: CheckIn, config?: MonitorConfig) => string;
  flush: (timeoutMs: number) => PromiseLike<boolean>;
  /** Run a task once the response has been sent (next/server's `after`). */
  afterResponse: (task: () => Promise<void>) => void;
};

/** Production deployments check in; previews, dev servers and scripts do not. */
export function checkInsEnabled(vercelEnv: string | undefined): boolean {
  return vercelEnv === "production";
}

const realDeps: CheckInDeps = {
  enabled: () => checkInsEnabled(process.env.VERCEL_ENV),
  captureCheckIn: (checkIn, config) => Sentry.captureCheckIn(checkIn, config),
  flush: (timeoutMs) => Sentry.flush(timeoutMs),
  afterResponse: (task) => after(task),
};

function safely<T>(what: string, fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (err) {
    console.error("[cron-monitor] %s failed; the job is unaffected:", what, err);
    return fallback;
  }
}

/**
 * Run one scheduled job inside a Sentry check-in, and return its response
 * unchanged.
 *
 * Call it AFTER the cron secret has been checked. The check-in is `ok` when
 * the job answers 2xx and `error` when it answers anything else (the sweep's
 * 503 when sending is not configured) or throws; a throw is re-thrown as it
 * was. The final check-in is sent, then the flush is left to run after the
 * response — on Vercel, `after` keeps the function alive for it.
 */
export async function withCronMonitor(
  job: CronJob,
  run: () => Promise<Response>,
  deps: CheckInDeps = realDeps,
): Promise<Response> {
  if (!safely("deciding whether to check in", () => deps.enabled(), false)) return run();

  const { slug, config } = CRON_MONITORS[job];
  const startedAt = Date.now();
  const checkInId = safely<string | null>(
    "the in-progress check-in",
    () => deps.captureCheckIn({ monitorSlug: slug, status: "in_progress" }, config),
    null,
  );

  let status: "ok" | "error" = "error";
  try {
    const res = await run();
    status = res.ok ? "ok" : "error";
    return res;
  } finally {
    safely(
      "the closing check-in",
      () =>
        deps.captureCheckIn(
          checkInId
            ? { monitorSlug: slug, status, checkInId, duration: (Date.now() - startedAt) / 1000 }
            : { monitorSlug: slug, status },
          config,
        ),
      null,
    );
    const flush = async () => {
      try {
        await deps.flush(FLUSH_TIMEOUT_MS);
      } catch (err) {
        console.error("[cron-monitor] could not flush the check-in:", err);
      }
    };
    // Outside a request (a script, a test) `after` throws; flush in the
    // background instead. Either way the response is already decided.
    try {
      deps.afterResponse(flush);
    } catch {
      void flush();
    }
  }
}
