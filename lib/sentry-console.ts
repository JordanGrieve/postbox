import * as Sentry from "@sentry/nextjs";
import type { Breadcrumb } from "@sentry/nextjs";
import { scrubText } from "./sentry-scrub";

/**
 * Which console calls become Sentry events, and what they may carry. Used by
 * the server and edge configs (sentry.server.config.ts, sentry.edge.config.ts).
 *
 * ── WHY ──
 * Most failures here are caught and logged rather than thrown: a failed
 * unsubscribe write answers 500 (app/u/[token]/route.ts), a provider refusal
 * returns `{ sent: false }` (lib/email.ts). Until 2 Dec 2026 those lines went
 * only to Vercel's logs, while lib/config.ts said they reached Sentry. Nothing
 * captured the console.
 *
 * ── WHAT IS CAPTURED ──
 * console.error lines that start with this codebase's "[area]" prefix, in
 * production builds (Vercel production and previews).
 *  - Not console.warn. Here a warn is an expected refusal handled where it
 *    happened: a rate limit hit, a bad webhook signature, a rejected
 *    confirmation link, an unrouted reply. Those arrive as often as strangers
 *    send them. They still ride along as breadcrumbs on a real error.
 *  - Not a line without "[area]". In production Next logs every request error
 *    as console.error(" ⨯", err) and THEN calls onRequestError
 *    (instrumentation.ts), which reports it unhandled, with its route. The
 *    SDK's own captureConsoleIntegration took that error first and marked it
 *    captured, so the real report was skipped and every crash arrived as a
 *    handled console line with no route. Libraries' lines are left out for
 *    the same reason: what matters from them is thrown, and is reported there.
 *  - Not EXPECTED_REFUSALS, the error-level lines that are a refusal working.
 *  - Not an area in REPORTED_ELSEWHERE, whose lines sit beside their own
 *    Sentry call with its own fingerprint and level.
 *  - Not in development, where React and Next report dev-only warnings
 *    through console.error.
 *
 * ── DO NOT LOG AN ERROR AND THEN THROW IT ──
 * Capturing a logged Error marks it captured, which is how the SDK avoids
 * reporting one error twice. Rethrown into Next, it then reaches
 * onRequestError, which skips it: the crash arrives as a handled console line
 * with no route. Log it or throw it. tests/console-calls.test.ts fails on a
 * catch block that does both with its own error.
 *
 * ── WHAT AN EVENT CARRIES ──
 * A logged Drizzle error carries its query's bound values (an address, a
 * name, a message body) in `params`, and a Postgres error its row in
 * `detail`. So each argument is cut down to name, message, code and status
 * before it is attached, and lib/sentry-scrub.ts then takes addresses and
 * query values out of the text. Console breadcrumbs, which every level
 * produces, get the same cut.
 *
 * ── STACKS (3 Dec 2026) ──
 * The SDK's Node parser reads every line of a stack after the first as a
 * possible frame, and " at " anywhere in a line is enough. A query's values
 * sit in its error's message, which V8 writes at the top of the stack, so
 * "see you at the cafe" became a frame whose filename was "the cafe", and a
 * frame-shaped line put an address in a frame's function. beforeSend does not
 * scrub frames: their paths are code. So the SDK is given a copy of a logged
 * error (sentryCopyOf): its name, its message (scrubbed in beforeSend), only
 * the frame lines V8 wrote below the message, and its causes copied the same
 * way. The console prints the original, untouched but for the mark the SDK
 * would have put on it. A message's synthetic stack is made without the
 * message, for the same reason.
 *
 * ── GROUPING ──
 * A line with an Error in it is captured as that error and groups by its
 * stack, like a thrown one. A line without one groups by its call site: the
 * first argument, numbers folded, so "workspace 41" and "workspace 42" are one
 * issue and not one per tenant. Its message is printf-formatted the way Node
 * prints it, so the issue title reads like the log line. Either way the area
 * becomes the log_area tag.
 */

/** The SDK's integration type, which @sentry/nextjs does not export by name. */
type SentryInitOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;
type Integration = Extract<NonNullable<SentryInitOptions["integrations"]>, readonly unknown[]>[number];

/**
 * console.error lines that are a refusal working, not a fault, and so are not
 * sent. Each is matched against the call's first argument.
 *
 * - The cron routes are public URLs. A missing or wrong bearer token is anyone
 *   on the internet trying one; a real CRON_SECRET drift shows as the job's
 *   missed check-in (lib/cron-monitor.ts) and a red workflow run.
 */
export const EXPECTED_REFUSALS: readonly RegExp[] = [
  /rejected an invocation with a missing or wrong bearer token/,
];

/**
 * Areas whose console.error lines are already reported by a Sentry call beside
 * them, so capturing the line as well would send each finding twice, at error
 * level, under one shared fingerprint.
 *
 * - The daily health check (app/api/cron/health/route.ts) raises each alert
 *   with its own fingerprint and level: "near the daily cap" is a warning on
 *   purpose. tests/console-calls.test.ts checks every such line still has its
 *   Sentry call within a few lines.
 */
export const REPORTED_ELSEWHERE: readonly string[] = ["cron/health"];

/** The keys of a logged object or error that are kept. None are personal. */
const KEPT_KEYS = ["name", "message", "code", "status", "statusCode"] as const;

const AREA = /^\[([^\]]+)\]/;
const DIGITS = /\d+/g;
const PLACEHOLDER = /%[sdifjoOc%]/g;

/**
 * One console argument as an event may carry it. Primitives stay, for
 * lib/sentry-scrub.ts to clean. An object or error keeps only KEPT_KEYS, read
 * by property so an Error's own message and its class's name both count. An
 * array is replaced by its length.
 *
 * Never mutates: the arguments are the ones the console prints.
 */
export function sanitizeConsoleArgument(value: unknown): unknown {
  if (Array.isArray(value)) return `[array(${value.length})]`;
  if (value === null || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const kept: Record<string, string | number> = {};
  for (const key of KEPT_KEYS) {
    const v = source[key];
    if (typeof v === "string" || typeof v === "number") kept[key] = v;
  }
  return kept;
}

function show(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return String(value);
  const { name, message } = value as { name?: unknown; message?: unknown };
  if (typeof message === "string") {
    return typeof name === "string" ? `${name}: ${message}` : message;
  }
  return JSON.stringify(value);
}

/**
 * The console line as Node would print it: "%s" and friends filled from the
 * arguments that follow, the rest joined with spaces. Built from the
 * sanitized arguments, so an object shows as its message, never its fields.
 */
export function formatConsoleMessage(args: readonly unknown[]): string {
  const values = args.map(sanitizeConsoleArgument);
  const [first, ...rest] = values;
  if (typeof first !== "string") return values.map(show).join(" ");
  let used = 0;
  const head = first.replace(PLACEHOLDER, (token) => {
    if (token === "%%") return "%";
    if (used >= rest.length) return token;
    const value = rest[used++];
    return token === "%c" ? "" : show(value);
  });
  return [head, ...rest.slice(used).map(show)].join(" ");
}

/** A line V8 writes for a frame: indented, then "at ". */
const FRAME_LINE = /^\s+at \S/;

/**
 * How many linked errors (causes, an AggregateError's errors) the SDK reads
 * beside the one captured: linkedErrorsIntegration's limit.
 */
const LINKED_LIMIT = 5;

/**
 * The SDK's mark on an error it has reported (checkOrSetAlreadyCaught in
 * @sentry/core), which it never reports again. It marks the copy it is given,
 * so the original is marked here: a logged error is then one event however
 * often it is logged, and onRequestError skips it if it is rethrown.
 * tests/sentry-console.test.ts fails if the SDK renames it.
 */
const REPORTED = "__sentry_captured__";

/**
 * The frame lines of an error's stack, without the "Name: message" header V8
 * writes above them. The message can run over many lines and contain
 * anything, so the header is found by the message's own text, and its end
 * must be where the frames begin. V8 writes the header when the stack is
 * first read, so a message changed after that is not in it: then no line is
 * trusted, and there are no frames at all. The one case this cannot see is a
 * message cut, after its stack was read, to lines it began with: what was cut
 * is still in the stack and cannot be told from frames.
 */
function frameLinesOf(error: Error): string[] {
  const stack = typeof error.stack === "string" ? error.stack : "";
  const message = typeof error.message === "string" ? error.message : "";
  let frames: string;
  if (message === "") {
    // V8 writes the name alone; Next's formatter (patch-error-inspect) "name: ".
    const end = stack.indexOf("\n");
    const header = end < 0 ? stack : stack.slice(0, end);
    if (header !== error.name && header !== `${error.name}: `) return [];
    frames = end < 0 ? "" : stack.slice(end);
  } else {
    const header = `: ${message}`;
    const at = stack.indexOf(header);
    if (at < 0 || stack.slice(0, at).includes("\n")) return [];
    frames = stack.slice(at + header.length);
    if (frames !== "" && !frames.startsWith("\n")) return [];
  }
  return frames.split("\n").filter((line) => FRAME_LINE.test(line));
}

/**
 * The error the SDK is given in place of a logged one: its name, its message,
 * and a stack of one header line (which the parser skips) and the original's
 * frame lines. Its cause, and an AggregateError's errors, are copied the same
 * way, in the order the SDK walks them (cause first, depth first) and only as
 * many as it reads; anything else linked is left out, so it is never parsed
 * raw. See "STACKS".
 */
export function sentryCopyOf(error: Error): Error {
  let left = LINKED_LIMIT;
  const copyOf = (original: Error): Error => {
    const copy = new Error(original.message);
    copy.name = original.name;
    copy.stack = [String(copy.name).split("\n").join(" "), ...frameLinesOf(original)].join("\n");
    if (left > 0 && original.cause instanceof Error) {
      left -= 1;
      copy.cause = copyOf(original.cause);
    }
    const errors: unknown = Reflect.get(original, "errors");
    if (Array.isArray(errors)) {
      const linked: Error[] = [];
      for (const child of errors) {
        if (left <= 0) break;
        if (!(child instanceof Error)) continue;
        left -= 1;
        linked.push(copyOf(child));
      }
      Object.assign(copy, { errors: linked });
    }
    return copy;
  };
  return copyOf(error);
}

function markReported(error: Error): void {
  try {
    Object.defineProperty(error, REPORTED, { value: true, writable: true, configurable: true });
  } catch {
    // A frozen error cannot be marked. At worst it is reported twice.
  }
}

/** What one console.error line becomes in Sentry. */
export type ConsoleCapture =
  | { kind: "exception"; error: Error; area: string; args: unknown[] }
  | { kind: "message"; message: string; fingerprint: string[]; area: string; args: unknown[] };

/**
 * Decide what a console.error call sends: null for nothing. Pure; see
 * "WHAT IS CAPTURED" for each refusal.
 */
export function consoleCaptureOf(args: readonly unknown[]): ConsoleCapture | null {
  const line = args[0];
  if (typeof line !== "string") return null;
  const area = AREA.exec(line)?.[1];
  if (!area) return null;
  if (REPORTED_ELSEWHERE.includes(area)) return null;
  if (EXPECTED_REFUSALS.some((pattern) => pattern.test(line))) return null;

  const kept = args.map(sanitizeConsoleArgument);
  const error = args.find((arg): arg is Error => arg instanceof Error);
  if (error) return { kind: "exception", error, area, args: kept };
  return {
    kind: "message",
    message: formatConsoleMessage(args),
    // Scrubbed BEFORE the numbers fold: "jane@mx42.example.com" folded first
    // is "jane@mx<n>.example.com", which no longer reads as an address, and
    // the fingerprint is sent as it stands (3 Dec 2026).
    fingerprint: ["console", scrubText(line).replace(DIGITS, "<n>")],
    area,
    args: kept,
  };
}

function send(capture: ConsoleCapture): void {
  if (capture.kind === "exception" && Reflect.get(capture.error, REPORTED)) return;
  // Left to itself the SDK makes a message's stack as `new Error(message)`,
  // and would read the message's lines as frames (see "STACKS"). Made here,
  // before the scope's own frames, so the logging call stays inside Node's
  // ten-frame stack.
  const syntheticException = new Error();
  Sentry.withScope((scope) => {
    scope.setTag("log_area", capture.area);
    scope.setExtra("arguments", capture.args);
    if (capture.kind === "exception") {
      Sentry.captureException(sentryCopyOf(capture.error), {
        mechanism: { type: "auto.console.postbox", handled: true },
      });
      markReported(capture.error);
    } else {
      scope.setFingerprint(capture.fingerprint);
      scope.captureMessage(capture.message, "error", { syntheticException });
    }
  });
}

/**
 * Sends console.error lines as consoleCaptureOf decides, then prints them as
 * before. Wraps console.error rather than using the SDK's
 * captureConsoleIntegration, which offers no way to leave a line alone before
 * it marks the line's error as captured (see "WHAT IS CAPTURED").
 */
export function consoleErrorCaptureIntegration(): Integration {
  return {
    name: "PostboxConsoleErrors",
    setup(client) {
      const print = console.error;
      // A capture that itself logged an error would otherwise loop.
      let sending = false;
      console.error = (...args: unknown[]) => {
        if (!sending && Sentry.getClient() === client) {
          sending = true;
          try {
            const capture = consoleCaptureOf(args);
            if (capture) send(capture);
          } catch {
            // Reporting never stops the line printing or throws into the
            // caller: lib/cron-monitor.ts logs an SDK failure through here.
          } finally {
            sending = false;
          }
        }
        print.apply(console, args);
      };
    },
  };
}

/**
 * The argument cut on a console breadcrumb, in place. It runs after the
 * config's beforeBreadcrumb, so an Error argument has already been copied to
 * a plain object by scrubEvent, which keeps its name and message.
 */
export function shapeConsoleBreadcrumb(crumb: Breadcrumb): void {
  if (crumb.category !== "console") return;
  const args: unknown = crumb.data?.arguments;
  if (!Array.isArray(args)) return;
  crumb.data = { ...crumb.data, arguments: args.map(sanitizeConsoleArgument) };
}

/**
 * Runs shapeConsoleBreadcrumb on every breadcrumb, after the config's own
 * beforeBreadcrumb. The SDK's Console integration records every console call,
 * any level, any environment, with the arguments as given.
 */
export function consoleBreadcrumbIntegration(): Integration {
  return {
    name: "PostboxConsoleBreadcrumbs",
    setup(client) {
      client.on("beforeAddBreadcrumb", (crumb) => shapeConsoleBreadcrumb(crumb));
    },
  };
}

/**
 * The integrations a server or edge config passes: the breadcrumb cut in every
 * build, the error capture only in production builds.
 */
export function consoleIntegrations(nodeEnv: string | undefined): Integration[] {
  const breadcrumbs = consoleBreadcrumbIntegration();
  if (nodeEnv !== "production") return [breadcrumbs];
  return [consoleErrorCaptureIntegration(), breadcrumbs];
}
