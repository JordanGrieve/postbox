import { describe, it, expect, vi, afterEach } from "vitest";
import type { Breadcrumb, Event } from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm";
import { NeonDbError } from "@neondatabase/serverless";
import {
  consoleCaptureOf,
  formatConsoleMessage,
  sanitizeConsoleArgument,
  shapeConsoleBreadcrumb,
} from "../lib/sentry-console";
import { scrubText } from "../lib/sentry-scrub";
import { authorizeCronRequest } from "../lib/campaign-cron";

/**
 * console.error reaches Sentry, without the personal data a logged error
 * carries, without the refusals that arrive at the rate strangers send them,
 * and without taking Next's request errors away from onRequestError
 * (lib/sentry-console.ts, 2 Dec 2026).
 *
 * Only `init` is replaced, so a config can be imported and its options read.
 * Everything else is the real SDK, and the last block runs the server config's
 * own options through it.
 */
vi.mock("@sentry/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/nextjs")>()),
  init: vi.fn(),
}));

type InitOptions = Parameters<typeof import("@sentry/nextjs").init>[0];

async function optionsOf(config: "server" | "edge", nodeEnv: string): Promise<InitOptions> {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  const init = vi.mocked((await import("@sentry/nextjs")).init);
  init.mockClear();
  if (config === "server") await import("../sentry.server.config");
  else await import("../sentry.edge.config");
  expect(init).toHaveBeenCalledTimes(1);
  return init.mock.calls[0][0];
}

function integrationNames(options: InitOptions): string[] {
  const list = options.integrations;
  expect(Array.isArray(list), "integrations is a list").toBe(true);
  return Array.isArray(list) ? list.map((integration) => integration.name) : [];
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const ADDRESS = "jane.doe+orders@example.co.uk";

describe("scrubText", () => {
  it("takes out email addresses wherever they are", () => {
    expect(scrubText(`Invalid \`to\` field: ${ADDRESS}.`)).toBe("Invalid `to` field: [email].");
    expect(scrubText(`ticket+TKT-4821@inbound.postbox.help`)).toBe("[email]");
  });

  it("leaves package versions, scoped paths and ticket routes alone", () => {
    for (const keep of ["next@16.0.1", "node_modules/@sentry/core/build", "/api/tickets/41/reply"]) {
      expect(scrubText(keep)).toBe(keep);
    }
  });

  it("stays linear on a long run with no address in it", () => {
    // A base64 blob or a minified line: every start position used to be a
    // fresh scan to the end of the run.
    const blob = "a".repeat(200_000);
    const started = performance.now();
    expect(scrubText(blob)).toBe(blob);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("takes out a failed query's values and keeps its SQL", () => {
    const err = new DrizzleQueryError(
      "insert into contacts (email, name, body) values ($1, $2, $3)",
      [ADDRESS, "Jane Doe", "first line\nsecond line"],
    );
    const message = scrubText(err.message);
    expect(message).toBe(
      "Failed query: insert into contacts (email, name, body) values ($1, $2, $3)\nparams: [Filtered]",
    );
    const stack = scrubText(err.stack ?? "");
    expect(stack).toMatch(/params: \[Filtered\]$/);
    for (const secret of ["Jane Doe", "second line", ADDRESS]) expect(stack).not.toContain(secret);
  });

  it("does not stop at a body line that looks like a stack frame", () => {
    // A blank line, then "at …": what an earlier version took for the stack.
    for (const body of ["Hi there\n\nat 3pm tomorrow works", "Hi\r\n\r\nat 3pm works", "Hi\n    at noon"]) {
      const err = new DrizzleQueryError("insert into messages (body, name) values ($1, $2)", [body, "Jane Doe"]);
      const scrubbed = scrubText(err.message);
      expect(scrubbed, body).toBe("Failed query: insert into messages (body, name) values ($1, $2)\nparams: [Filtered]");
    }
  });

  it("stays linear on a long run of whitespace in a query's values", () => {
    const err = new DrizzleQueryError("insert into messages (body) values ($1)", ["\n ".repeat(100_000)]);
    const started = performance.now();
    expect(scrubText(err.message)).toMatch(/params: \[Filtered\]$/);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("sanitizeConsoleArgument", () => {
  it("keeps primitives for the scrubber", () => {
    for (const value of ["text", 42, true, null, undefined]) {
      expect(sanitizeConsoleArgument(value)).toBe(value);
    }
  });

  it("keeps only name, message, code and status of an object or error", () => {
    const cause = new NeonDbError("duplicate key value violates unique constraint");
    cause.code = "23505";
    cause.detail = `Key (email)=(${ADDRESS}) already exists.`;
    expect(sanitizeConsoleArgument(cause)).toEqual({
      name: "NeonDbError",
      message: "duplicate key value violates unique constraint",
      code: "23505",
    });
    const query = new DrizzleQueryError("select 1", [ADDRESS], cause);
    expect(Object.keys(sanitizeConsoleArgument(query) as object).sort()).toEqual(["message", "name"]);
    expect(sanitizeConsoleArgument({ name: "validation_error", message: "bad", statusCode: 422, to: ADDRESS }))
      .toEqual({ name: "validation_error", message: "bad", statusCode: 422 });
    expect(sanitizeConsoleArgument([ADDRESS, "Jane Doe"])).toBe("[array(2)]");
  });
});

describe("formatConsoleMessage", () => {
  it("fills placeholders the way Node prints them", () => {
    expect(formatConsoleMessage(["[outbound] refused %s for workspace %d: %s", "team_invite", 42, "paused"]))
      .toBe("[outbound] refused team_invite for workspace 42: paused");
    expect(formatConsoleMessage(["[email] send failed:", { name: "rate_limit_exceeded", message: "Too many", statusCode: 429 }]))
      .toBe("[email] send failed: rate_limit_exceeded: Too many");
    expect(formatConsoleMessage(["100%% sure %s", "now", "extra"])).toBe("100% sure now extra");
    expect(formatConsoleMessage(["[x] %s and %s", "one"])).toBe("[x] one and %s");
  });
});

describe("consoleCaptureOf", () => {
  it("leaves a line without an [area] prefix alone", () => {
    // Next's own request-error log, in production (Log.error).
    expect(consoleCaptureOf([" ⨯", new Error("route handler failed")])).toBeNull();
    expect(consoleCaptureOf([new Error("bare")])).toBeNull();
    expect(consoleCaptureOf(["Clerk: something a library said"])).toBeNull();
  });

  it("leaves the health check's lines to the Sentry calls beside them", () => {
    expect(consoleCaptureOf(["[cron/health] %s", "Transactional email is near the daily cap"])).toBeNull();
    expect(consoleCaptureOf(["[cron/health] could not send trial notices:", new Error("x")])).toBeNull();
    // The prefix is matched whole: a neighbouring area is still captured.
    expect(consoleCaptureOf(["[cron/healthy] x"])?.kind).toBe("message");
  });

  it("drops the cron routes' wrong-bearer refusal, by the text the routes really log", () => {
    const refused = authorizeCronRequest("Bearer wrong", "the-secret");
    expect(refused.ok).toBe(false);
    const log = refused.ok ? "" : refused.log;
    for (const line of [log, `[cron/auto-replies] ${log}`]) {
      expect(consoleCaptureOf([line])).toBeNull();
    }
    // A missing secret is a deployment fault, not a refusal: it is sent.
    const unset = authorizeCronRequest("Bearer x", undefined);
    const unsetLog = unset.ok ? "" : unset.log;
    expect(unsetLog).not.toBe("");
    expect(consoleCaptureOf([unsetLog])?.kind).toBe("message");
  });

  it("formats, tags and groups a message by its call site", () => {
    const of = (workspace: number) =>
      consoleCaptureOf(["[usage] could not record %s +%d for workspace %d:", "tickets", 1, workspace]);
    const a = of(41);
    const b = of(42);
    expect(a).toEqual({
      kind: "message",
      message: "[usage] could not record tickets +1 for workspace 41:",
      fingerprint: ["console", "[usage] could not record %s +%d for workspace %d:"],
      area: "usage",
      args: ["[usage] could not record %s +%d for workspace %d:", "tickets", 1, 41],
    });
    expect(b?.kind === "message" && b.fingerprint).toEqual(a?.kind === "message" && a.fingerprint);
  });

  it("folds numbers in a template-literal line so tenants share one issue", () => {
    const capture = consoleCaptureOf(["[auto-reply] workspace 41: enquiry suppressed by schedule"]);
    expect(capture?.kind === "message" && capture.fingerprint)
      .toEqual(["console", "[auto-reply] workspace <n>: enquiry suppressed by schedule"]);
  });

  it("captures an error as itself, with its arguments cut down", () => {
    const err = new DrizzleQueryError("select 1", [ADDRESS, "Jane Doe"]);
    const args = ["[subscribe] confirmation send failed:", err];
    expect(consoleCaptureOf(args)).toEqual({
      kind: "exception",
      error: err,
      area: "subscribe",
      args: ["[subscribe] confirmation send failed:", { name: "Error", message: err.message }],
    });
    // The array the console prints is not touched.
    expect(args[1]).toBe(err);
  });
});

describe("shapeConsoleBreadcrumb", () => {
  it("cuts a console breadcrumb's arguments and leaves the rest", () => {
    const crumb = {
      category: "console",
      message: "[x] failed",
      data: { logger: "console", arguments: ["[x] failed", { query: "select", params: ["Jane Doe"] }] },
    } satisfies Breadcrumb;
    shapeConsoleBreadcrumb(crumb);
    expect(crumb.data).toEqual({ logger: "console", arguments: ["[x] failed", {}] });

    const navigation = { category: "navigation", data: { from: "/a", to: "/b" } } satisfies Breadcrumb;
    shapeConsoleBreadcrumb(navigation);
    expect(navigation.data).toEqual({ from: "/a", to: "/b" });
  });
});

describe("each runtime config captures console.error", () => {
  for (const config of ["server", "edge"] as const) {
    it(`${config}: in a production build`, async () => {
      expect(integrationNames(await optionsOf(config, "production"))).toEqual([
        "PostboxConsoleErrors",
        "PostboxConsoleBreadcrumbs",
      ]);
    });

    it(`${config}: not in development, but still cuts breadcrumbs`, async () => {
      expect(integrationNames(await optionsOf(config, "development"))).toEqual(["PostboxConsoleBreadcrumbs"]);
    });
  }
});

/*
  The server config's own options, through the real SDK, with a transport that
  sends nothing. This is the proof that the pieces meet: the capture, the
  breadcrumb cut, beforeSend's scrub, and Next's request errors still reaching
  onRequestError's report.
*/
describe("the server config, end to end", () => {
  it("sends [area] console errors, scrubbed and grouped, and nothing else", async () => {
    const options = await optionsOf("server", "production");
    const Sentry = await vi.importActual<typeof import("@sentry/nextjs")>("@sentry/nextjs");

    // Silenced BEFORE the SDK wraps the console, so every wrapper still sees
    // every call and only the printing is skipped.
    const quietError = vi.spyOn(console, "error").mockImplementation(() => {});
    const quietWarn = vi.spyOn(console, "warn").mockImplementation(() => {});

    Sentry.init({
      ...options,
      dsn: "https://public@o0.ingest.sentry.io/0",
      tracesSampleRate: 0,
      transport: () => ({ send: async () => ({ statusCode: 200 }), flush: async () => true }),
    });
    const client = Sentry.getClient();
    expect(client).toBeDefined();
    const events: Event[] = [];
    client?.on("beforeSendEvent", (event) => events.push(event));

    try {
      console.warn("[subscribe] confirmation rejected:", "expired");
      const refused = authorizeCronRequest("Bearer wrong", "the-secret");
      console.error(refused.ok ? "" : refused.log);
      for (const [kind, workspace] of [["team_invite", 41], ["campaign", 42]] as const) {
        console.error(
          "[outbound] could not decide %s for workspace %d; refusing:",
          kind,
          workspace,
          { name: "validation_error", message: `Invalid \`to\` field: ${ADDRESS}`, statusCode: 422, to: [ADDRESS] },
        );
      }
      const cause = new NeonDbError("duplicate key value violates unique constraint");
      cause.detail = `Key (email)=(${ADDRESS}) already exists.`;
      console.error(
        "[subscribe] confirmation send failed:",
        new DrizzleQueryError("insert into subscribers (email, name) values ($1, $2)", [ADDRESS, "Jane Doe"], cause),
      );
      // A Postgres error logged on its own: its row is in `detail`, shallow
      // enough that the SDK's own depth limit would keep it.
      const unique = new NeonDbError("duplicate key value violates unique constraint");
      unique.detail = "Key (workspace_id, name)=(3, Jane Doe) already exists.";
      console.error("[contacts] could not save:", unique);
      // A line whose own text carries an address: its fingerprint is that text.
      console.error(`[import] stopped: ${ADDRESS} is not a valid row`);
      // Already reported by the health check's own captureMessage.
      console.error("[cron/health] %s", "Transactional email is near the daily cap");
      // An argument that throws when looked at: the line still prints.
      const revocable = Proxy.revocable({}, {});
      revocable.revoke();
      expect(() => console.error("[odd] unreadable:", revocable.proxy)).not.toThrow();
      // By identity: an equality matcher would itself trip on the proxy.
      const printed = quietError.mock.lastCall ?? [];
      expect(printed[0]).toBe("[odd] unreadable:");
      expect(printed[1] === revocable.proxy).toBe(true);

      // What Next does with a request error in production: logs it, then
      // calls onRequestError (instrumentation.ts), which reports it unhandled.
      const crash = new Error("route handler failed");
      console.error(" ⨯", crash);
      Sentry.captureException(crash, {
        mechanism: { type: "auto.function.nextjs.on_request_error", handled: false },
      });
      await Sentry.flush(2000);
    } finally {
      await Sentry.close(2000);
      quietError.mockRestore();
      quietWarn.mockRestore();
    }

    // No warn, no cron refusal, no health-check line, no unreadable line, no
    // second copy of the crash: two outbound lines, two database errors, the
    // import line and onRequestError's report.
    expect(events).toHaveLength(6);
    // Stack frames carry the source lines around each call (frameContextLines),
    // which here are this file's own literals. Code, not data, so set aside.
    const everything = JSON.stringify(
      events.map((event) => ({
        ...event,
        exception: event.exception?.values?.map((value) => ({ ...value, stacktrace: undefined })),
      })),
    );
    for (const secret of [ADDRESS, "Jane Doe", "jane.doe", "Key (email)"]) {
      expect(everything, secret).not.toContain(secret);
    }

    // Found by what they are, not by position: the SDK processes an exception
    // and a message at different speeds, so arrival order varies.
    const only = (found: Event[]): Event => {
      expect(found).toHaveLength(1);
      return found[0];
    };
    const outbound = events.filter((e) => e.tags?.log_area === "outbound");
    const first = only(outbound.filter((e) => e.message?.includes("team_invite")));
    const second = only(outbound.filter((e) => e.message?.includes("campaign")));
    const query = only(events.filter((e) => e.tags?.log_area === "subscribe"));
    const unique = only(events.filter((e) => e.tags?.log_area === "contacts"));
    const crash = only(events.filter((e) => e.exception?.values?.some((v) => v.value === "route handler failed")));

    // The crash is onRequestError's, unhandled, as it was before console capture.
    expect(crash.tags?.log_area).toBeUndefined();
    expect(crash.exception?.values?.[0].mechanism).toMatchObject({
      type: "auto.function.nextjs.on_request_error",
      handled: false,
    });

    expect(first.level).toBe("error");
    const title =
      "[outbound] could not decide team_invite for workspace 41; refusing: validation_error: Invalid `to` field: [email]";
    expect(first.message).toBe(title);
    // The Node SDK attaches the call's stack as a synthetic exception, and the
    // issue title is read from it: it carries the formatted line too.
    expect(first.exception?.values?.map((v) => v.value)).toEqual([title]);
    expect(first.fingerprint).toEqual(["console", "[outbound] could not decide %s for workspace %d; refusing:"]);
    expect(second.fingerprint).toEqual(first.fingerprint);

    const values = (query.exception?.values ?? []).map((v) => v.value ?? "");
    expect(values.some((v) => v.includes("params: [Filtered]"))).toBe(true);
    expect(query.exception?.values?.at(-1)?.mechanism).toMatchObject({ type: "auto.console.postbox", handled: true });
    expect(query.extra?.arguments).toEqual([
      "[subscribe] confirmation send failed:",
      { name: "Error", message: expect.stringContaining("params: [Filtered]") },
    ]);
    expect(unique.extra?.arguments).toEqual([
      "[contacts] could not save:",
      { name: "NeonDbError", message: "duplicate key value violates unique constraint" },
    ]);
    const imported = only(events.filter((e) => e.tags?.log_area === "import"));
    expect(imported.fingerprint).toEqual(["console", "[import] stopped: [email] is not a valid row"]);

    // The warn still rides along as a breadcrumb, and console breadcrumbs
    // carry only the cut-down arguments, an error's name and message included.
    const crumbs = imported.breadcrumbs ?? [];
    expect(crumbs.some((c) => c.message === "[subscribe] confirmation rejected: expired")).toBe(true);
    const crumbArgument = (lead: string) => crumbs.find((c) => c.message?.startsWith(lead))?.data?.arguments;
    expect(crumbArgument("[outbound]")?.[3]).toEqual({
      name: "validation_error",
      message: "Invalid `to` field: [email]",
      statusCode: 422,
    });
    expect(crumbArgument("[subscribe] confirmation send")?.[1]).toEqual({
      name: "Error",
      message: expect.stringMatching(/params: \[Filtered\]$/),
    });
    expect(crumbArgument("[contacts]")?.[1]).toEqual({
      name: "NeonDbError",
      message: "duplicate key value violates unique constraint",
    });
  });
});

/**
 * Runs `log` with the server config's own options live in the real SDK and a
 * transport that sends nothing, and returns every event as beforeSend left it:
 * the payload that would reach Sentry.
 *
 * Keep every caller BELOW "the server config, end to end". The SDK wraps the
 * console once per process, around whatever is there at its first init, and
 * restoring the spy below takes that wrapper away: console breadcrumbs are
 * recorded only by the first init in this file, which that test asserts on.
 */
async function eventsSentWhile(log: () => void): Promise<Event[]> {
  const options = await optionsOf("server", "production");
  const Sentry = await vi.importActual<typeof import("@sentry/nextjs")>("@sentry/nextjs");
  const quietError = vi.spyOn(console, "error").mockImplementation(() => {});
  Sentry.init({
    ...options,
    dsn: "https://public@o0.ingest.sentry.io/0",
    tracesSampleRate: 0,
    transport: () => ({ send: async () => ({ statusCode: 200 }), flush: async () => true }),
  });
  const events: Event[] = [];
  Sentry.getClient()?.on("beforeSendEvent", (event) => events.push(event));
  try {
    log();
    await Sentry.flush(2000);
  } finally {
    await Sentry.close(2000);
    quietError.mockRestore();
  }
  return events;
}

describe("what a console line sends", () => {
  it("groups a line by its call site with no part of an address in the fingerprint", async () => {
    // Digits in the domain: folded to <n> first, the address no longer read
    // as one, and the fingerprint carried "jane.doe@mx<n>.example.com".
    const events = await eventsSentWhile(() => {
      console.error("[import] stopped: jane.doe@mx42.example.com is not a valid row");
      console.error("[import] stopped: sam99@mail7.example.org is not a valid row");
    });
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.fingerprint).toEqual(["console", "[import] stopped: [email] is not a valid row"]);
      expect(event.message).toBe("[import] stopped: [email] is not a valid row");
    }
  });
});
