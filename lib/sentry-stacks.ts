import * as Sentry from "@sentry/nextjs";
import type { EventHint } from "@sentry/nextjs";

/**
 * What an exception's stack frames may carry, for every error the server and
 * edge SDKs report. Used by sentry.server.config.ts and sentry.edge.config.ts.
 *
 * ── WHY ──
 * The SDK's Node parser reads every line of a stack after the first as a
 * possible frame, and " at " anywhere in a line is enough. V8 writes an
 * error's message at the top of its stack, and a failed query's message holds
 * its values: "see you at the cafe on Tuesday" became a frame whose filename
 * was "the cafe on Tuesday", and a frame-shaped line put an address in a
 * frame's function. beforeSend does not scrub frames (lib/sentry-scrub.ts):
 * their paths are code, not data.
 *
 * ── HOW (3 Dec 2026) ──
 * This held first only for a logged error. A thrown one reached the SDK
 * untouched, through onRequestError (instrumentation.ts) and the SDK's own
 * handlers for an uncaught exception or an unhandled rejection. So it is held
 * where every one of those meets: the client builds each exception event in
 * eventFromException, whoever called captureException, and the LinkedErrors
 * integration reads its causes from the hint's originalException. Both are
 * given sentryCopyOf(error) in place of the error, and a capture that holds
 * no error has the SDK's synthetic exception copied the same way (safeHint).
 *
 * The original is still what captureException receives, so it is what the
 * SDK checks and marks as reported (one error, one event, whichever path
 * reaches it first), and what every other integration reads: Next's digest,
 * a system error's errno, the span it escaped from. Nothing on it changes.
 *
 * tests/sentry-console.test.ts sends a request error, an unhandled rejection
 * and an uncaught exception through the real SDK with the server config's
 * options, and fails on any frame made from a message. An SDK that built
 * events somewhere else would fail there.
 */

/** The SDK's integration type, which @sentry/nextjs does not export by name. */
type SentryInitOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;
export type Integration = Extract<NonNullable<SentryInitOptions["integrations"]>, readonly unknown[]>[number];

/** A line V8 writes for a frame: indented, then "at ". */
const FRAME_LINE = /^\s+at \S/;

/**
 * How many linked errors (causes, an AggregateError's errors) the SDK reads
 * beside the one captured: linkedErrorsIntegration's limit.
 */
const LINKED_LIMIT = 5;

/**
 * Copies made by sentryCopyOf. A copy's stack has no message to find its
 * frames below, so copying it again would leave none: it is used as it is.
 */
const COPIES = new WeakSet<Error>();

/** The tags isError in @sentry/core takes for an error, beside instanceof. */
const SDK_ERROR_TAGS = new Set([
  "[object Error]",
  "[object Exception]",
  "[object DOMException]",
  "[object WebAssembly.Exception]",
]);

/**
 * What the SDK takes for an error: isError in @sentry/core, which
 * @sentry/nextjs does not re-export, so it is repeated here and pinned to the
 * SDK's in tests/sentry-console.test.ts. Whatever the SDK takes for an error
 * it parses the stack of, so this must take exactly that. An earlier copy
 * knew only the first tag: a DOMException from another realm or a polyfill,
 * which is not instanceof Error, was reported raw, and in an object before
 * an ordinary Error the SDK reported it while the Error was copied
 * (CodeRabbit on #56, 3 Dec 2026).
 */
export function isSdkError(value: unknown): value is Error {
  if (SDK_ERROR_TAGS.has(Object.prototype.toString.call(value))) return true;
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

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
 * The error the SDK reads in place of a real one: its name, its message, and
 * a stack of one header line (which the parser skips) and the original's
 * frame lines. Its cause, and an AggregateError's errors, are copied the same
 * way, in the order the SDK walks them (cause first, depth first) and only as
 * many as it reads; anything else linked is left out, so it is never parsed
 * raw. Nothing else is copied: every other reader has the original.
 */
export function sentryCopyOf(error: Error): Error {
  if (COPIES.has(error)) return error;
  let left = LINKED_LIMIT;
  const copyOf = (original: Error): Error => {
    const copy = new Error(original.message);
    copy.name = original.name;
    copy.stack = [String(copy.name).split("\n").join(" "), ...frameLinesOf(original)].join("\n");
    if (left > 0 && isSdkError(original.cause)) {
      left -= 1;
      copy.cause = copyOf(original.cause);
    }
    const errors: unknown = Reflect.get(original, "errors");
    if (Array.isArray(errors)) {
      const linked: Error[] = [];
      for (const child of errors) {
        if (left <= 0) break;
        if (!isSdkError(child)) continue;
        left -= 1;
        linked.push(copyOf(child));
      }
      Object.assign(copy, { errors: linked });
    }
    COPIES.add(copy);
    return copy;
  };
  return copyOf(error);
}

/**
 * What eventFromException is given in place of what was captured. An error
 * becomes its copy. A plain object (a rejection with `{ error }`) is reported
 * as the first Error among its own fields (getErrorPropertyFromObject in
 * @sentry/core, the same walk), so that field is copied too, in a shallow
 * copy of the object: the original is left as it was.
 */
function safeInput(captured: unknown): unknown {
  if (isSdkError(captured)) return sentryCopyOf(captured);
  if (Object.prototype.toString.call(captured) !== "[object Object]") return captured;
  const fields = captured as Record<string, unknown>;
  for (const key in fields) {
    if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
    const value = fields[key];
    if (isSdkError(value)) return { ...fields, [key]: sentryCopyOf(value) };
  }
  return captured;
}

/**
 * The hint eventFromException is given, with its synthetic exception copied.
 * When what was captured holds no error (an object without one, a string),
 * the SDK reports the synthetic exception with its message changed to the
 * captured value's text. V8 writes a stack's header when the stack is first
 * read, which is after that change, so the text was written into the stack
 * and its lines read as frames (3 Dec 2026). A copy's stack is written
 * already. With no synthetic exception the SDK makes one from the text, so
 * one is made here first.
 */
function safeHint(hint: EventHint | undefined): EventHint {
  const synthetic = hint?.syntheticException;
  const own = isSdkError(synthetic) ? synthetic : new Error("Sentry syntheticException");
  return { ...hint, syntheticException: sentryCopyOf(own) };
}

/**
 * The two integrations a server or edge config passes, in every build. The
 * second takes the SDK's own LinkedErrors' name, so it replaces it in place
 * rather than running beside it.
 */
export function errorFramesIntegrations(): Integration[] {
  const linked = Sentry.linkedErrorsIntegration();
  return [
    {
      name: "PostboxErrorFrames",
      setup(client) {
        const build = client.eventFromException.bind(client);
        client.eventFromException = (exception, hint) => {
          const input = safeInput(exception);
          // A copy means an error was found, and the SDK reports that one: it
          // reads the synthetic exception only when there is none.
          const found = input !== exception || isSdkError(input);
          return build(input, found ? hint : safeHint(hint));
        };
      },
    },
    {
      name: linked.name,
      preprocessEvent(event, hint, client) {
        const original = hint?.originalException;
        const read = isSdkError(original) ? { ...hint, originalException: sentryCopyOf(original) } : hint;
        linked.preprocessEvent?.(event, read, client);
      },
    },
  ];
}
