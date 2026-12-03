import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { REPORTED_ELSEWHERE } from "../lib/sentry-console";

/**
 * Rules for every console call under app/ and lib/, read from the source:
 *  1. It logs no address, name, IP or anything somebody wrote.
 *  2. A console.error starts with an "[area]" prefix, or it never reaches
 *     Sentry: lib/sentry-console.ts captures only those lines, so that Next's
 *     own request-error log is left to onRequestError.
 *  3. A catch block does not log its error and then throw it. The capture
 *     marks the error reported, and onRequestError then skips the crash.
 *  4. An area that lib/sentry-console.ts leaves to the Sentry call beside its
 *     lines (REPORTED_ELSEWHERE) still has that call beside each line.
 *
 * ── WHY (1) ──
 * console.error has reached Sentry since 2 Dec 2026 (lib/sentry-console.ts),
 * and every level, info included, already rode along as a breadcrumb on any
 * error in the same request. Two lines printed addresses: the team page's
 * "removed" line and the Clerk webhook's "address not synced" line. A third
 * printed the client IP of a rate-limited signup. ENGINEERING.md §8: never log
 * personal data. Every level is scanned, not just error and warn, because the
 * breadcrumb is a copy of the line whatever its level.
 *
 * ── THE HEURISTIC ──
 * Each console.<level>(…) call is parsed with the TypeScript compiler, and
 * every value that reaches the output is checked against PERSONAL. Parsing
 * matters: a string's own text is never a value ("[team] invite email
 * failed" is fine), and only names that are READ count:
 *   - `user.email` and `removed[0].email` read `email`; `sender.id` reads `id`.
 *   - `email.toLowerCase()` calls a method on the address, so `email` counts.
 *   - `email.length` reads a count, so it does not.
 *   - `ip ? "per IP" : "none"` prints a literal; a condition, a comparison,
 *     `!x` and `typeof x` never reach the output.
 * Names are matched whole or as a camelCase suffix (`inviterEmail`,
 * `contactName`), so `emailResult` and `fileName` pass.
 *
 * A false positive is fixed at the call: log the id the value belongs to.
 */

const PERSONAL: readonly RegExp[] = [
  // Where somebody is reached.
  /^(?:email|emails|emailAddress|address|addresses|to|from|cc|bcc|replyTo|recipient|recipients|sender|ip|phone|phoneNumber)$/,
  /[a-z0-9](?:Email|Emails|EmailAddress|Address|Phone)$/,
  // Who somebody is.
  /^(?:name|names|username|userName|firstName|lastName|fullName|displayName|givenName|familyName)$/,
  /^(?:contact|customer|subscriber|sender|recipient|person|agent|inviter|owner|from|to|business)Name$/,
  // What somebody wrote.
  /^(?:subject|body|bodyText|bodyHtml|html|text|snippet|preview)$/,
  /[a-z0-9](?:Subject|Body|Html)$/,
];

const LEVELS = new Set(["log", "info", "warn", "error", "debug"]);

/** The operators whose result is a boolean, so neither side is printed. */
const BOOLEAN_OPERATORS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.InKeyword,
]);

const isPersonal = (name: string) => PERSONAL.some((pattern) => pattern.test(name));

/** The personal names an argument expression reads into the output. */
function personalReads(node: ts.Node, out: string[]): void {
  if (ts.isIdentifier(node)) {
    if (isPersonal(node.text)) out.push(node.text);
    return;
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (isPersonal(node.name.text)) out.push(node.name.text);
    // A method call transforms the value it is called on: email.trim().
    // A property read replaces it: sender.id, email.length.
    if (ts.isCallExpression(node.parent) && node.parent.expression === node) {
      personalReads(node.expression, out);
    }
    return;
  }
  if (ts.isElementAccessExpression(node)) {
    personalReads(node.expression, out);
    if (ts.isStringLiteralLike(node.argumentExpression) && isPersonal(node.argumentExpression.text)) {
      out.push(node.argumentExpression.text);
    }
    return;
  }
  if (ts.isConditionalExpression(node)) {
    personalReads(node.whenTrue, out);
    personalReads(node.whenFalse, out);
    return;
  }
  if (ts.isBinaryExpression(node) && BOOLEAN_OPERATORS.has(node.operatorToken.kind)) return;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return;
  if (ts.isTypeOfExpression(node)) return;
  // A function is not printed, and a type (`x as Address`) is not a value.
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isTypeNode(node)) return;
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
    if ((ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && isPersonal(node.name.text)) {
      out.push(node.name.text);
    }
    if (ts.isPropertyAssignment(node)) personalReads(node.initializer, out);
    return;
  }
  ts.forEachChild(node, (child) => personalReads(child, out));
}

type ConsoleCall = {
  level: string;
  line: number;
  text: string;
  personal: string[];
  /** The first argument's leading text when it is written out, else its source. */
  lead: { literal: boolean; text: string };
};

/** The first argument's text, if a literal or template states it. */
function leadOf(first: ts.Expression | undefined, file: ts.SourceFile): ConsoleCall["lead"] {
  if (!first) return { literal: false, text: "" };
  if (ts.isStringLiteralLike(first)) return { literal: true, text: first.text };
  if (ts.isTemplateExpression(first)) return { literal: true, text: first.head.text };
  // "a long line " + "split in two": the line starts where its left end does.
  if (ts.isBinaryExpression(first) && first.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return leadOf(first.left, file);
  }
  return { literal: false, text: first.getText(file) };
}

const AREA = /^\[[^\]]+\]/;

/**
 * console.error calls whose first argument is not written out, with where its
 * "[area]" comes from. Each is checked at runtime in tests/sentry-console.test.ts.
 */
const AREA_FROM_ELSEWHERE: Record<string, string> = {
  "auth.log": "authorizeCronRequest's own line, lib/campaign-cron.ts: [cron/campaigns]",
};

/** Every console.<level>(…) call in a source text, and what each one reads. */
function consoleCalls(fileName: string, source: string): ConsoleCall[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const calls: ConsoleCall[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "console" &&
      LEVELS.has(node.expression.name.text)
    ) {
      const personal: string[] = [];
      for (const arg of node.arguments) personalReads(arg, personal);
      calls.push({
        level: node.expression.name.text,
        line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        text: node.getText(file),
        personal,
        lead: leadOf(node.arguments[0], file),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return calls;
}

/**
 * Catch blocks that pass their own error to console.error and also throw it,
 * as "line: reason". Only the catch variable itself counts; wrapping it in a
 * new error is a new error, and logging a message string carries no Error.
 */
function logThenRethrow(fileName: string, source: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const binding = ts.isCatchClause(node) ? node.variableDeclaration?.name : undefined;
    if (ts.isCatchClause(node) && binding && ts.isIdentifier(binding)) {
      let logged = false;
      let thrown = false;
      const scan = (inner: ts.Node) => {
        // A nested function or catch block is somebody else's decision.
        if (ts.isFunctionLike(inner) || (inner !== node && ts.isCatchClause(inner))) return;
        if (
          ts.isCallExpression(inner) &&
          inner.expression.getText(file) === "console.error" &&
          inner.arguments.some((arg) => ts.isIdentifier(arg) && arg.text === binding.text)
        ) {
          logged = true;
        }
        if (ts.isThrowStatement(inner) && inner.expression && ts.isIdentifier(inner.expression) && inner.expression.text === binding.text) {
          thrown = true;
        }
        ts.forEachChild(inner, scan);
      };
      scan(node.block);
      if (logged && thrown) {
        found.push(`${fileName}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
      return walk(join(dir, entry.name));
    }
    return /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [];
  });
}

/** One snippet's verdict, for the detector's own tests. */
function readsOf(snippet: string): string[] {
  const calls = consoleCalls("snippet.ts", snippet);
  expect(calls, snippet).toHaveLength(1);
  return calls[0].personal;
}

describe("the detector", () => {
  // Every shape a leak has taken or could take. If the heuristic loses one of
  // these, the scan below goes quiet about it.
  const leaks: [string, string][] = [
    [`console.info("[team] %s removed %s", viewer.email, removed[0].email);`, "email"],
    [`console.warn("[clerk] %s: %s held", user.id, email);`, "email"],
    [`console.warn(\`[workspace] limited for ip=\${ip ?? "unknown"}\`);`, "ip"],
    [`console.error("[x] failed for", contact.name);`, "name"],
    [`console.error("[x] failed for", inviterEmail);`, "inviterEmail"],
    [`console.error("[x]", { email });`, "email"],
    [`console.error("[x]", { to: address });`, "to"],
    [`console.error("[x]", row["email"]);`, "email"],
    [`console.error("[x]", email.toLowerCase());`, "email"],
    [`console.error("[x]", ticket.subject, message.bodyText);`, "subject"],
    [`console.error("[x]", await res.text());`, "text"],
    [`console.log(\`[x] \${customer.firstName} wrote \${draft.html}\`);`, "firstName"],
    [`console.debug("[x]", ok ? contactName : "none");`, "contactName"],
  ];
  for (const [snippet, name] of leaks) {
    it(`flags ${snippet}`, () => {
      expect(readsOf(snippet)).toContain(name);
    });
  }

  const clean = [
    `console.error("[team] invite email failed:", err);`,
    `console.warn("[clerk] %s: the address is held; not synced", user.id);`,
    `console.warn(\`[workspace] limited (\${ip ? "per IP" : "no client IP"})\`);`,
    `console.error("[x] %s", err instanceof Error ? err.message : "unknown");`,
    `console.error("[reply] ticket %d: %s", ticket.id, emailResult.error);`,
    `console.info("[x] %d recipient(s)", recipients.length);`,
    `console.info("[x] agent %d from %d", sender.id, workspace.id);`,
    `console.warn("[x] no address", typeof email, !name, email === other);`,
    `console.error("[import] stopped:", fileName, reason);`,
  ];
  for (const snippet of clean) {
    it(`passes ${snippet}`, () => {
      expect(readsOf(snippet)).toEqual([]);
    });
  }
});

describe("console calls under app/ and lib/", () => {
  const files = [...walk("app"), ...walk("lib")];
  const calls = files.flatMap((file) =>
    consoleCalls(file, readFileSync(file, "utf8")).map((call) => ({ ...call, file })),
  );

  it("found them", () => {
    // As wide as its input: a discovery that broke would leave the check
    // below passing over nothing.
    expect(calls.length).toBeGreaterThan(100);
    const levels = new Set(calls.map((c) => c.level));
    for (const level of ["error", "warn", "info"]) expect(levels).toContain(level);
    expect(calls.some((c) => c.file.startsWith("app"))).toBe(true);
    expect(calls.some((c) => c.file.startsWith("lib"))).toBe(true);
    // The two lines this guard was written for are still there to check.
    expect(calls.some((c) => c.file.includes(join("team", "actions.ts")) && c.text.includes("[team]"))).toBe(true);
    expect(calls.some((c) => c.file.includes(join("webhooks", "clerk")) && c.text.includes("user.updated"))).toBe(true);
  });

  it("log no address, name, IP or message content", () => {
    const leaks = calls
      .filter((c) => c.personal.length > 0)
      .map((c) => `${c.file}:${c.line} reads ${c.personal.join(", ")}`);
    expect(leaks).toEqual([]);
  });

  it("start every console.error with an [area], so it reaches Sentry", () => {
    const errors = calls.filter((c) => c.level === "error");
    expect(errors.length).toBeGreaterThan(50);
    const unprefixed = errors
      .filter((c) => (c.lead.literal ? !AREA.test(c.lead.text) : !(c.lead.text in AREA_FROM_ELSEWHERE)))
      .map((c) => `${c.file}:${c.line} starts ${JSON.stringify(c.lead.text.slice(0, 40))}`);
    expect(unprefixed).toEqual([]);
    // Each exception is still in use; a stale one would excuse a new call.
    for (const expression of Object.keys(AREA_FROM_ELSEWHERE)) {
      expect(errors.some((c) => !c.lead.literal && c.lead.text === expression), expression).toBe(true);
    }
  });

  it("never log an error and then throw it", () => {
    expect(files.flatMap((file) => logThenRethrow(file, readFileSync(file, "utf8")))).toEqual([]);
  });

  it("leave an area to Sentry only where a Sentry call sits beside each line", () => {
    expect(REPORTED_ELSEWHERE.length).toBeGreaterThan(0);
    for (const area of REPORTED_ELSEWHERE) {
      const lines = calls.filter((c) => c.level === "error" && c.lead.literal && c.lead.text.startsWith(`[${area}]`));
      expect(lines.length, area).toBeGreaterThan(0);
      for (const call of lines) {
        // The call and the eight lines after it: the health route puts its
        // Sentry.withScope or captureMessage directly under each log line.
        const near = readFileSync(call.file, "utf8").split("\n").slice(call.line - 1, call.line + 8).join("\n");
        expect(near, `${call.file}:${call.line}`).toMatch(/Sentry\.(captureMessage|captureException|withScope)/);
      }
    }
  });
});

describe("the log-then-throw check", () => {
  it("finds a catch block that logs its error and throws it", () => {
    const both = `try { a(); } catch (err) { console.error("[x] failed:", err); throw err; }`;
    expect(logThenRethrow("snippet.ts", both)).toEqual(["snippet.ts:1"]);
  });

  it("passes logging alone, throwing alone, and a new error", () => {
    for (const snippet of [
      `try { a(); } catch (err) { console.error("[x] failed:", err); return null; }`,
      `try { a(); } catch (err) { if (gone(err)) return null; throw err; }`,
      `try { a(); } catch (err) { console.error("[x] failed:", err); throw new Error("wrapped"); }`,
      `try { a(); } catch (err) { console.warn("[x] retrying:", err); throw err; }`,
    ]) {
      expect(logThenRethrow("snippet.ts", snippet), snippet).toEqual([]);
    }
  });
});

describe("the [area] check", () => {
  it("tells a prefixed line from one that is not", () => {
    const lead = (snippet: string) => consoleCalls("snippet.ts", snippet)[0].lead;
    expect(AREA.test(lead(`console.error("[team] invite email failed:", err);`).text)).toBe(true);
    expect(AREA.test(lead(`console.error(\`[test-send] \${envelope.error}\`);`).text)).toBe(true);
    expect(AREA.test(lead(`console.error("[inbound] No verification " + "configured.");`).text)).toBe(true);
    expect(AREA.test(lead(`console.error("invite email failed:", err);`).text)).toBe(false);
    expect(AREA.test(lead(`console.error(\`\${area} failed\`);`).text)).toBe(false);
    expect(lead(`console.error(err);`)).toEqual({ literal: false, text: "err" });
  });
});
