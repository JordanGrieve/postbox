import { describe, it, expect, vi, afterAll, afterEach } from "vitest";
import type { Breadcrumb, Event } from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm";
import { NeonDbError } from "@neondatabase/serverless";
import {
  consoleCaptureOf,
  formatConsoleMessage,
  sanitizeConsoleArgument,
  shapeConsoleBreadcrumb,
} from "../lib/sentry-console";
import { runInNewContext } from "node:vm";
// Not a dependency of ours: @sentry/nextjs pins it to its own version, and
// this is the predicate lib/sentry-stacks.ts has to match.
import { isError as sdkIsError } from "@sentry/core";
import { isSdkError, sentryCopyOf } from "../lib/sentry-stacks";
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

/*
  console.error and console.warn are silenced once for the whole file, here,
  before any test calls Sentry.init, and no test restores them. The SDK wraps
  each console level once per process, around whatever is there at its first
  init, and that wrapper records console breadcrumbs. A spy restored after a
  test put back the function from before it, and the wrapper went too: the
  end-to-end test saw breadcrumbs only when it ran first, which shuffled runs
  showed it did not (CodeRabbit on #56, 3 Dec 2026). Tests read these spies.
*/
const quietError = vi.spyOn(console, "error").mockImplementation(() => {});
const quietWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
afterAll(() => {
  quietError.mockRestore();
  quietWarn.mockRestore();
});

const ADDRESS = "jane.doe+orders@example.co.uk";

describe("scrubText", () => {
  it("takes out email addresses wherever they are", () => {
    expect(scrubText(`Invalid \`to\` field: ${ADDRESS}.`)).toBe("Invalid `to` field: [email].");
    expect(scrubText(`ticket+TKT-4821@inbound.postbox.help`)).toBe("[email]");
  });

  it("takes out an address with letters beyond ASCII, or an apostrophe, whole", () => {
    for (const address of [
      "x@bücher.de",
      "jürgen.müller@exämple.de",
      "o'brien@example.com",
      // The typographic apostrophe a phone keyboard puts in.
      "o’brien@example.com",
      "mary-o'connor+orders@example.co.uk",
      "用户@例子.广告",
      "почта@пример.рф",
      // Decomposed: u then a combining diaeresis, as some clients send it.
      "jane@bücher.de",
      // Longer before the @ than the RFC allows: none of it is left behind.
      `${"x".repeat(80)}@example.com`,
    ]) {
      expect(scrubText(`bounced: ${address}.`), address).toBe("bounced: [email].");
    }
    // What stands before an address stays, and so do neighbours.
    expect(scrubText("<a@b.com>,c@d.org;\ne@f.net")).toBe("<[email]>,[email];\n[email]");
  });

  it("takes out an address with any character a local part may hold, whole", () => {
    // RFC 5322's atext. An address split at the first one the pattern did not
    // know kept everything before it: "jane.doe=orders@…" sent "jane.doe=",
    // a forwarding (SRS) address sent the original domain, and "{jane}@…"
    // was not seen as an address at all (CodeRabbit on #56, 3 Dec 2026).
    for (const address of [
      "jane.doe=orders@example.com",
      "SRS0=HHH=TT=example.com=jane@relay.example.net",
      "jane&doe@example.com",
      "jane!doe@example.com",
      "jane#doe@example.com",
      "{jane}@example.com",
      "jane~doe@example.com",
      "j*a$n^e`d|o@example.com",
    ]) {
      expect(scrubText(`bounced: ${address}.`), address).toBe("bounced: [email].");
    }
  });

  it("takes an address out of a URL and leaves the URL's path", () => {
    // Not / or ?: the review of the change above found whole URLs going,
    // and the route with them, for one address in a query.
    expect(scrubText("GET https://postbox.help/api/campaigns/7/test?to=jane@example.com&x=1")).toBe(
      "GET https://postbox.help/api/campaigns/7/test?[email]&x=1",
    );
    expect(scrubText("/newsletters/write?login_hint=jane.doe@example.com")).toBe("/newsletters/write?[email]");
  });

  it("takes out an address percent-encoded in a URL's query, and leaves the path", () => {
    // URLSearchParams writes the @ as %40; a URL inside another's query
    // (a sign-in's redirect) carries it as %2540 (CodeRabbit on #56).
    for (const [raw, want] of [
      ["/newsletters/write?login_hint=jane.doe%40example.com", "/newsletters/write?[email]"],
      ["/newsletters/write?login_hint=jane.doe%40example.com&x=1", "/newsletters/write?[email]&x=1"],
      ["/sign-in?redirect=%2Fs%2Fcheck%3Fe%3Djane.doe%2540example.com", "/sign-in?[email]"],
      ["/inbox?to=j%C3%BCrgen%40b%C3%BCcher.de", "/inbox?[email]"],
      // A label of nine encoded characters (27 bytes, 81 characters of text),
      // an encoded ending, and a double-encoded domain.
      ["/inbox?to=jane%40%E6%9D%B1%E4%BA%AC%E9%83%BD%E5%8D%83%E4%BB%A3%E7%94%B0%E5%8C%BA%E5%BD%B9%E6%89%80.jp", "/inbox?[email]"],
      ["/inbox?to=jane%40%E4%BE%8B%E3%81%88.%E4%B8%AD%E5%9B%BD", "/inbox?[email]"],
      ["/sign-in?redirect=%3Fe%3Djane%2540b%25C3%25BCcher.de", "/sign-in?[email]"],
      ["/inbox?to=jane%2Border%40example.co.uk%26x%3D1", "/inbox?[email]%26x%3D1"],
    ]) {
      expect(scrubText(raw), raw).toBe(want);
    }
    // Not an address: no ending of letters after the encoded @.
    for (const keep of ["/api?pkg=next%4016.0.1", "/api?a=%40%40%40"]) expect(scrubText(keep)).toBe(keep);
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

  it("stays linear on long runs of letters beyond ASCII and of address-like text", () => {
    // Each is 200 kB or more of what the address pattern's parts accept: a
    // local part with no @ or with one only at its end (two-byte text, where
    // a pattern that could start anywhere was slowest), apostrophes, a domain
    // of 100,000 labels with no valid ending, and an @ every few characters.
    const runs = [
      "ü".repeat(200_000),
      "ü".repeat(100_000),
      `${"ü".repeat(100_000)}@x`,
      `${"例".repeat(200_000)}@x`,
      "'".repeat(200_000),
      `jane@${"b.".repeat(100_000)}1`,
      `${"o'b".repeat(21)}@${"é.".repeat(100_000)}`,
      "a@b.a".repeat(40_000),
      // The rest of a local part's characters, with no @ and with one at the end.
      "=".repeat(200_000),
      `${"{|}~&!#".repeat(30_000)}@x`,
      "=@".repeat(100_000),
      // The encoded @, alone, repeated, double-encoded, and before a domain
      // of labels with % in them and no valid ending.
      "%40".repeat(70_000),
      "%2540".repeat(40_000),
      "%25".repeat(70_000),
      `jane%40${"b%C3.".repeat(50_000)}1`,
      // An encoded @ every few labels, none with an ending: a domain that
      // could run on through the next encoded @ scanned to the end from each
      // one (the branch's review measured 5 s on the second).
      "react%4019.0.0%2C".repeat(12_000),
      "x%40y.".repeat(33_000),
      "x%2540y.".repeat(33_000),
      `jane%40b.${"%E4".repeat(70_000)}`,
    ];
    for (const run of runs) {
      const started = performance.now();
      scrubText(run);
      expect(performance.now() - started, run.slice(0, 12)).toBeLessThan(500);
    }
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

describe("sentryCopyOf", () => {
  const framesIn = (error: Error) => (error.stack ?? "").split("\n").slice(1);

  it("keeps the frames V8 wrote and none of the message's lines", () => {
    const err = new Error("refused\n    at jane.doe@example.com (inbox:1:2)\nsee you at the cafe");
    const copy = sentryCopyOf(err);
    expect(copy.message).toBe(err.message);
    expect(copy.name).toBe("Error");
    expect(copy.stack?.split("\n")[0]).toBe("Error");
    const frames = framesIn(copy);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames).toEqual(framesIn(err).slice(2));
    expect(copy.stack).not.toContain("jane.doe");
    expect(copy.stack).not.toContain("cafe");
    // A copy has no message above its frames to find them by: copied again,
    // it would lose them all, so it is used as it is.
    expect(sentryCopyOf(copy)).toBe(copy);
  });

  it("keeps the frames when the name changed after the stack was written", () => {
    // V8 writes the header when the stack is first read, with the name then.
    const err = new Error("row 3\n    at Jane Doe (row:3:4)");
    const written = err.stack;
    err.name = "RowError";
    expect(written?.startsWith("Error: row 3\n")).toBe(true);
    expect(err.stack).toBe(written);
    const copy = sentryCopyOf(err);
    expect(copy.name).toBe("RowError");
    expect(copy.stack?.split("\n")[0]).toBe("RowError");
    expect(framesIn(copy).length).toBeGreaterThan(0);
    expect(framesIn(copy)).toEqual(framesIn(err).slice(1));
    expect(copy.stack).not.toContain("Jane Doe");
  });

  it("trusts no line when the stack's header is not the message", () => {
    // V8 writes the header when the stack is first read; each message below
    // is changed after that, so the old one is still in the stack.
    const cases: [written: string, now: string][] = [
      // Changed outright.
      ["query failed\n    at jane.doe@example.com (inbox:1:2)", "the query failed"],
      // Cut short of a line break: the header ends mid-line.
      ["query failed\n    at jane.doe@example.com (inbox:1:2)", "query"],
      // Found only on a later line of the old message.
      ["a\nb: c\n    at jane.doe@example.com (inbox:1:2)", "c"],
      // Emptied: the first line is not the name alone.
      ["first\n    at jane.doe@example.com (inbox:1:2)", ""],
    ];
    for (const [written, now] of cases) {
      const err = new Error(written);
      const stack = err.stack;
      err.message = now;
      expect(err.stack).toBe(stack);
      expect(sentryCopyOf(err).stack, `${written} → ${now}`).toBe("Error");
    }
  });

  it("copies causes and an AggregateError's errors the same way", () => {
    const leaf = new Error("refused\n    at jane.doe@example.com (inbox:1:2)");
    const group = new AggregateError(["not an error", leaf], "all failed");
    const top = new Error("send failed", { cause: group });
    const copy = sentryCopyOf(top);
    const cause = copy.cause;
    expect(cause).toBeInstanceOf(Error);
    const errors: unknown = cause instanceof Error ? Reflect.get(cause, "errors") : undefined;
    expect(Array.isArray(errors) && errors.length).toBe(1);
    const child: unknown = Array.isArray(errors) ? errors[0] : undefined;
    expect(child).toBeInstanceOf(Error);
    const childStack = child instanceof Error ? child : new Error("missing");
    expect(framesIn(childStack).length).toBeGreaterThan(0);
    expect(framesIn(childStack)).toEqual(framesIn(leaf).slice(1));
  });

  it("copies only as many linked errors as the SDK reads, however they loop", () => {
    const group = new AggregateError([], "loop");
    group.errors.push(group, group, group, group, group, group, group);
    group.cause = group;
    const count = (error: Error): number => {
      const linked: unknown = Reflect.get(error, "errors");
      const children = Array.isArray(linked) ? linked.filter((e): e is Error => e instanceof Error) : [];
      const cause = error.cause instanceof Error ? count(error.cause) : 0;
      return 1 + cause + children.reduce((sum, e) => sum + count(e), 0);
    };
    // The captured error and five linked: linkedErrorsIntegration's limit.
    expect(count(sentryCopyOf(group))).toBe(6);
  });
});

describe("isSdkError", () => {
  it("takes for an error exactly what the SDK does", () => {
    // Whatever the SDK takes for an error it parses the stack of, so a value
    // only one of the two accepts is a stack read raw.
    const tagged = (tag: string) => ({ [Symbol.toStringTag]: tag, message: "m", stack: "m" });
    const unreadable = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("no prototype");
        },
      },
    );
    const values: [label: string, value: unknown][] = [
      ["Error", new Error("x")],
      ["TypeError", new TypeError("x")],
      ["DOMException", new DOMException("x")],
      ["another realm's Error", runInNewContext("new Error('x')")],
      ["Error.prototype child", Object.create(Error.prototype)],
      ...["Error", "Exception", "DOMException", "WebAssembly.Exception", "DOMError", "ErrorEvent", "Event", "Object"].map(
        (tag): [string, unknown] => [`tagged ${tag}`, tagged(tag)],
      ),
      ["plain object", { message: "m", stack: "m" }],
      ["unreadable prototype", unreadable],
      ["string", "Error: x"],
      ["null", null],
      ["undefined", undefined],
    ];
    const accepted = values.filter(([, value]) => sdkIsError(value)).map(([label]) => label);
    // Both ways, so a predicate that accepted everything would fail too.
    expect(accepted).toContain("tagged DOMException");
    expect(accepted).not.toContain("plain object");
    for (const [label, value] of values) expect(isSdkError(value), label).toBe(sdkIsError(value));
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
  // The frames copy in every build, and in place of the SDK's LinkedErrors.
  const frames = ["PostboxErrorFrames", "LinkedErrors"];
  for (const config of ["server", "edge"] as const) {
    it(`${config}: in a production build`, async () => {
      expect(integrationNames(await optionsOf(config, "production"))).toEqual([
        ...frames,
        "PostboxConsoleErrors",
        "PostboxConsoleBreadcrumbs",
      ]);
    });

    it(`${config}: not in development, but still cuts breadcrumbs`, async () => {
      expect(integrationNames(await optionsOf(config, "development"))).toEqual([
        ...frames,
        "PostboxConsoleBreadcrumbs",
      ]);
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
 * the payload that would reach Sentry. The console stays as the file left it
 * (see quietError above).
 */
async function eventsSentWhile(log: (sentry: typeof import("@sentry/nextjs")) => void): Promise<Event[]> {
  const options = await optionsOf("server", "production");
  const Sentry = await vi.importActual<typeof import("@sentry/nextjs")>("@sentry/nextjs");
  // Each init adds process listeners that outlive its client; they are taken
  // off again so the next init does not pile on (Node warns past ten).
  const emitter: NodeJS.EventEmitter = process;
  const processEvents = ["beforeExit", "uncaughtException", "unhandledRejection"];
  const listenersBefore = new Map(processEvents.map((name) => [name, emitter.listeners(name)]));
  Sentry.init({
    ...options,
    dsn: "https://public@o0.ingest.sentry.io/0",
    tracesSampleRate: 0,
    transport: () => ({ send: async () => ({ statusCode: 200 }), flush: async () => true }),
  });
  const events: Event[] = [];
  Sentry.getClient()?.on("beforeSendEvent", (event) => events.push(event));
  try {
    log(Sentry);
    await Sentry.flush(2000);
  } finally {
    await Sentry.close(2000);
    for (const name of processEvents) {
      const before = listenersBefore.get(name) ?? [];
      const added = emitter
        .listeners(name)
        .filter((listener): listener is (...args: unknown[]) => void => !before.includes(listener));
      for (const listener of added) emitter.removeListener(name, listener);
    }
  }
  return events;
}

/**
 * Every stack frame an event carries, as text, without the source lines the
 * SDK reads from each frame's file (frameContextLines): those are code, and
 * here they are this file's own literals.
 */
function framesOf(event: Event): string[] {
  const source = new Set(["pre_context", "context_line", "post_context"]);
  return (event.exception?.values ?? []).flatMap((value) =>
    (value.stacktrace?.frames ?? []).map((frame) =>
      JSON.stringify(frame, (key, field: unknown) => (source.has(key) ? undefined : field)),
    ),
  );
}

/*
  Text a logged error carries, in the shapes Sentry's Node stack parser reads
  as frames. It parses every line of a stack after the first, and " at "
  anywhere in a line is enough: the rest of the line becomes a filename.
*/
const BODY = "Hi\n    at jane.doe@example.com (inbox:1:2)\nsee you at the cafe on Tuesday";
const BODY_SECRETS = ["jane.doe", "inbox", "the cafe", "Tuesday", "Jane Doe", "row:"];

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

  it("takes out addresses beyond ASCII, with an apostrophe, and forwarded, whole", async () => {
    const events = await eventsSentWhile(() => {
      console.error("[email] bounced: x@bücher.de");
      console.error("[email] bounced: o'brien@example.com");
      console.error("[email] bounced: SRS0=HHH=TT=example.com=jane.doe@relay.example.net");
    });
    expect(events).toHaveLength(3);
    for (const event of events) {
      expect(event.message).toBe("[email] bounced: [email]");
      expect(event.fingerprint).toEqual(["console", "[email] bounced: [email]"]);
      expect(event.exception?.values?.map((value) => value.value)).toEqual(["[email] bounced: [email]"]);
    }
  });

  it("takes a logged error's frames from its code, never from its text or its cause's", async () => {
    const cause = new NeonDbError("insert failed\n    at Jane Doe (row:3:4)");
    const err = new DrizzleQueryError("insert into messages (body, name) values ($1, $2)", [BODY, "Jane Doe"], cause);
    const stack = err.stack;
    const events = await eventsSentWhile(() => console.error("[inbound] could not store:", err));

    expect(events).toHaveLength(1);
    const [event] = events;
    const frames = framesOf(event);
    for (const secret of BODY_SECRETS) {
      expect(frames.filter((frame) => frame.includes(secret)), secret).toEqual([]);
    }
    // The real frames are still there, so it still groups by its stack.
    const values = event.exception?.values ?? [];
    expect(values.map((value) => value.type)).toEqual(["NeonDbError", "Error"]);
    for (const value of values) {
      const files = (value.stacktrace?.frames ?? []).map((frame) => frame.filename ?? "");
      expect(files.some((file) => file.endsWith("tests/sentry-console.test.ts")), value.type).toBe(true);
    }
    expect(values.at(-1)?.value).toMatch(/params: \[Filtered\]$/);
    expect(values.at(-1)?.mechanism).toMatchObject({ type: "auto.console.postbox", handled: true });
    // The console printed the error it was given, untouched.
    expect(err.stack).toBe(stack);
    expect(err.cause).toBe(cause);
  });

  it("takes a message's frames from its call site, never from the line's text", async () => {
    const failed = new DrizzleQueryError("insert into messages (body, name) values ($1, $2)", [BODY, "Jane Doe"]);
    const events = await eventsSentWhile(() => {
      console.error("[email] provider refused: %s", BODY);
      console.error("[inbound] could not store: %s", failed.message);
    });

    expect(events).toHaveLength(2);
    for (const event of events) {
      const frames = framesOf(event);
      const files = (event.exception?.values ?? []).flatMap((value) =>
        (value.stacktrace?.frames ?? []).map((frame) => frame.filename ?? ""),
      );
      // The logging call is in it: Node keeps ten frames, counted from the top.
      expect(files.some((file) => file.endsWith("tests/sentry-console.test.ts")), event.message).toBe(true);
      for (const secret of BODY_SECRETS) {
        expect(frames.filter((frame) => frame.includes(secret)), `${event.message}: ${secret}`).toEqual([]);
      }
    }
  });

  it("reports a logged error once, however often it is logged", async () => {
    const err = new Error("connection reset");
    const events = await eventsSentWhile(() => {
      console.error("[email] send failed:", err);
      // Another event between: the SDK's dedupe only compares with the last.
      console.error("[usage] could not record a send");
      console.error("[tickets] reply not sent:", err);
    });
    expect(events.map((event) => event.tags?.log_area).sort()).toEqual(["email", "usage"]);
  });

  it("leaves a logged error marked reported, so a later capture of it sends nothing", async () => {
    // What a log-then-rethrow does in Next: onRequestError reports the same
    // object (tests/console-calls.test.ts forbids the pattern; this pins what
    // it costs if one slips through).
    const err = new Error("route handler failed");
    const events = await eventsSentWhile((Sentry) => {
      console.error("[tickets] reply failed:", err);
      // Another event between: the SDK's dedupe only compares with the last.
      console.error("[usage] could not record a reply");
      Sentry.captureException(err, { mechanism: { type: "auto.function.nextjs.on_request_error", handled: false } });
    });
    expect(events.map((event) => event.tags?.log_area).sort()).toEqual(["tickets", "usage"]);
  });
});

describe("what a URL in an event sends", () => {
  it("has no address in its query, however it was encoded, and keeps the route", async () => {
    const path = "/newsletters/write";
    const queries = [
      "login_hint=jane.doe%40example.com&x=1",
      "redirect=%2Fs%2Fcheck%3Fe%3Djane.doe%2540example.com",
      "to=j%C3%BCrgen%40b%C3%BCcher.de",
    ];
    const events = await eventsSentWhile((Sentry) => {
      for (const query of queries) {
        const url = `https://postbox.help${path}?${query}`;
        Sentry.captureEvent({ message: `GET ${url} failed`, request: { url, query_string: query } });
        Sentry.captureException(new Error(`fetch failed: GET ${url}`));
      }
    });
    expect(events).toHaveLength(queries.length * 2);
    // Everything sent but the source lines the SDK reads around each frame,
    // which are this file's own literals.
    const source = new Set(["pre_context", "context_line", "post_context"]);
    const sent = JSON.stringify(events, (key, field: unknown) => (source.has(key) ? undefined : field));
    for (const secret of ["jane", "rgen", "cher.de", "example.com"]) expect(sent, secret).not.toContain(secret);
    const kept = `https://postbox.help${path}?[email]&x=1`;
    const message = events.find((event) => event.message === `GET ${kept} failed`);
    expect(message?.request).toMatchObject({ url: kept, query_string: "[email]&x=1" });
    const values = events.flatMap((event) => event.exception?.values ?? []).map((value) => value.value);
    expect(values).toContain(`fetch failed: GET ${kept}`);
  });
});

/*
  A thrown error never passes through the console. Next hands it to
  onRequestError (instrumentation.ts), and Node to the SDK's own handlers for
  an uncaught exception or an unhandled rejection: each gives the SDK the
  original object, message and all (lib/sentry-stacks.ts).
*/
type OnRequestError = typeof import("../instrumentation").onRequestError;

const REQUEST = {
  path: "/api/tickets/41/reply",
  method: "POST",
  headers: {},
} satisfies Parameters<OnRequestError>[1];

const ROUTE = {
  routerKind: "App Router",
  routePath: "/api/tickets/[id]/reply",
  routeType: "route",
} satisfies Parameters<OnRequestError>[2];

/** A failed insert of a message, its body and its sender's name in the query's values. */
function failedInsert(): { err: Error; cause: Error } {
  const cause = new NeonDbError("insert failed\n    at Jane Doe (row:3:4)");
  const err = new DrizzleQueryError("insert into messages (body, name) values ($1, $2)", [BODY, "Jane Doe"], cause);
  return { err, cause };
}

/** No frame built from a message, and the real frames still there for grouping. */
function expectFramesFromCode(event: Event): void {
  const frames = framesOf(event);
  for (const secret of BODY_SECRETS) {
    expect(frames.filter((frame) => frame.includes(secret)), secret).toEqual([]);
  }
  const values = event.exception?.values ?? [];
  expect(values.map((value) => value.type)).toEqual(["NeonDbError", "Error"]);
  for (const value of values) {
    const files = (value.stacktrace?.frames ?? []).map((frame) => frame.filename ?? "");
    expect(files.some((file) => file.endsWith("tests/sentry-console.test.ts")), value.type).toBe(true);
  }
}

describe("what a thrown error sends", () => {
  it("takes a request error's frames from its code, and reports it once, unhandled, with its route", async () => {
    const { onRequestError } = await import("../instrumentation");
    const { err, cause } = failedInsert();
    const stack = err.stack;
    const events = await eventsSentWhile(() => {
      void onRequestError(err, REQUEST, ROUTE);
      // Already reported: the SDK's mark on the original holds.
      void onRequestError(err, REQUEST, ROUTE);
    });

    expect(events).toHaveLength(1);
    const [event] = events;
    expectFramesFromCode(event);
    expect(event.exception?.values?.at(-1)?.value).toMatch(/params: \[Filtered\]$/);
    expect(event.exception?.values?.at(-1)?.mechanism).toMatchObject({
      type: "auto.function.nextjs.on_request_error",
      handled: false,
    });
    expect(event.tags?.log_area).toBeUndefined();
    expect(event.transaction).toBe("POST /api/tickets/[id]/reply");
    expect(event.contexts?.nextjs).toMatchObject({ router_path: "/api/tickets/[id]/reply", route_type: "route" });
    // The error Next holds is untouched.
    expect(err.stack).toBe(stack);
    expect(err.cause).toBe(cause);
  });

  it("does not report a request error the console already reported", async () => {
    const { onRequestError } = await import("../instrumentation");
    const err = new Error("route handler failed");
    const events = await eventsSentWhile(() => {
      console.error("[tickets] reply failed:", err);
      // Another event between: the SDK's dedupe only compares with the last.
      console.error("[usage] could not record a reply");
      void onRequestError(err, REQUEST, ROUTE);
    });
    expect(events.map((event) => event.tags?.log_area).sort()).toEqual(["tickets", "usage"]);
  });

  it("takes an unhandled rejection's frames from its code", async () => {
    const { err } = failedInsert();
    // Vitest's own listeners would fail the run on any rejection, so only the
    // SDK's hear this one. Its handler prints the rejection through the
    // console it saved at its first init: the file's quiet spies.
    const others = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    let events: Event[] = [];
    try {
      events = await eventsSentWhile(() => {
        expect(process.emit("unhandledRejection", err, Promise.resolve())).toBe(true);
      });
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const listener of others) process.on("unhandledRejection", listener);
    }

    expect(events).toHaveLength(1);
    expectFramesFromCode(events[0]);
    expect(events[0].exception?.values?.at(-1)?.mechanism).toMatchObject({
      type: "auto.node.onunhandledrejection",
      handled: false,
    });
  });

  it("takes the frames of an Error inside a thrown object from its code", async () => {
    // A rejection with { error } rather than an Error: the SDK reports the
    // Error it finds on the object, and read that one's stack raw (the
    // branch's review).
    const { err } = failedInsert();
    const events = await eventsSentWhile((Sentry) => {
      Sentry.captureException({ error: err, attempt: 2 });
    });
    expect(events).toHaveLength(1);
    const frames = framesOf(events[0]);
    for (const secret of BODY_SECRETS) {
      expect(frames.filter((frame) => frame.includes(secret)), secret).toEqual([]);
    }
    expect(frames.some((frame) => frame.includes("tests/sentry-console.test.ts"))).toBe(true);
  });

  it("copies the field the SDK reports, when an exception only its tag marks comes first", async () => {
    // A DOMException from another realm or a polyfill is not instanceof
    // Error, but the SDK's isError takes it by its tag, so it reports that
    // field. Copying the ordinary Error after it instead left that one's
    // stack to be parsed raw, into frames and extra (CodeRabbit on #56).
    const real = new Error(BODY);
    const foreign = {
      name: real.name,
      message: real.message,
      stack: real.stack,
      [Symbol.toStringTag]: "DOMException",
    };
    const events = await eventsSentWhile((Sentry) => {
      Sentry.captureException({ first: foreign, second: new Error("timed out") });
    });
    expect(events).toHaveLength(1);
    const frames = framesOf(events[0]);
    for (const secret of BODY_SECRETS) {
      expect(frames.filter((frame) => frame.includes(secret)), secret).toEqual([]);
    }
    expect(frames.some((frame) => frame.includes("tests/sentry-console.test.ts"))).toBe(true);
    // The object goes to extra as the SDK serialised it: the reported field's
    // stack there is the copy's too.
    const serialized = events[0].extra?.__serialized__;
    expect(serialized).toMatchObject({ first: { stack: expect.any(String) } });
    const sentStack = String(Reflect.get(Reflect.get(Object(serialized), "first"), "stack"));
    for (const secret of BODY_SECRETS) expect(sentStack, secret).not.toContain(secret);
    // The object the caller holds is untouched.
    expect(foreign.stack).toBe(real.stack);
  });

  it("takes a captured object's or string's frames from the call site, never from its text", async () => {
    // Neither holds an Error, so the SDK reports its scope's synthetic
    // exception with the message changed to the value's text. V8 writes a
    // stack's header when the stack is first read, so that text was written
    // into the stack and its lines read as frames.
    const events = await eventsSentWhile((Sentry) => {
      Sentry.captureException({ message: BODY, attempt: 2 });
      Sentry.captureException(BODY);
    });
    expect(events).toHaveLength(2);
    for (const event of events) {
      const frames = framesOf(event);
      for (const secret of BODY_SECRETS) {
        expect(frames.filter((frame) => frame.includes(secret)), secret).toEqual([]);
      }
      expect(frames.some((frame) => frame.includes("tests/sentry-console.test.ts"))).toBe(true);
    }
  });

  it("takes an uncaught exception's frames from its code", async () => {
    const { err } = failedInsert();
    const events = await eventsSentWhile(() => {
      // The SDK's handler, called directly: emitting the event would reach
      // Vitest's listener too. It exits the process only when no other
      // listener would keep it alive, so one must be there.
      const listeners = process.listeners("uncaughtException");
      const isSentry = (listener: object) => Reflect.get(listener, "_errorHandler") === true;
      expect(listeners.some((listener) => !isSentry(listener))).toBe(true);
      const handler = listeners.findLast(isSentry);
      expect(handler).toBeDefined();
      handler?.(err, "uncaughtException");
    });

    expect(events).toHaveLength(1);
    expectFramesFromCode(events[0]);
    expect(events[0].level).toBe("fatal");
    expect(events[0].exception?.values?.at(-1)?.mechanism).toMatchObject({
      type: "auto.node.onuncaughtexception",
      handled: false,
    });
  });
});
