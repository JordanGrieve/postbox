import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";

/**
 * Every API handler authenticates its caller before it does any work.
 *
 * proxy.ts lists "/api/(.*)" as public, so Clerk's middleware never stands in
 * front of a route handler. Each route.ts under app/api has to refuse a
 * stranger itself, and until 2 Dec 2026 nothing checked that it did: an
 * audit counted every handler by hand and found them all guarded, but a new
 * route that forgot its check would have passed CI.
 *
 * ── HOW IT READS THE CODE ──
 *
 * Through the TypeScript compiler, one file at a time, with no type checking:
 * the parser for the shape of the code and the binder for what each name
 * refers to. A call counts only if it is a real call expression whose callee
 * resolves to the import a guard is named by. So a guard mentioned in a
 * comment, a string or an unused import is not a guard, `auth as session` is
 * still Clerk's auth(), and a local function that happens to be called `auth`
 * is not.
 *
 * Calling a guard is not enough either. Its result has to DECIDE whether the
 * handler goes on — `if (!userId) return …` later in the same block, or for a
 * guard that throws, a call that nothing can catch and carry on from. The
 * code that runs only once that decision has passed is the guarded region,
 * and every call that does work must sit inside it.
 *
 * Work is any call into our own code or a package (a dynamic import() and a
 * tagged template included), other than the handful in PRE_AUTH that only
 * read the request or build a response. Methods on the request, on the
 * response and on plain values (req.text(), JSON.parse, console.error) are
 * not work.
 *
 * A handler with no guard must be in PUBLIC with a reason, and each entry
 * states what makes it safe to be public, which is checked as well: its key
 * or token check, a rate limit that refuses, and everything allowed to run
 * before the check, down into the route's own helpers.
 *
 * ── WHAT IT CANNOT SEE ──
 *
 * Only app/api. proxy.ts also leaves /u/, /s/ and /invite/ public, and the
 * route.ts files there are not read here.
 *
 * It does not check a guard's arguments: a Svix check against an empty
 * secret, or tokensEqual() of two values the caller sent, both count. Each
 * guard's own tests, and each route's refusal when its secret is unset,
 * carry that.
 *
 * It follows a guard into lib/ only through the DELEGATES table, where each
 * delegate is itself proven to reach Clerk's auth() and throw without a
 * session. A handler built by calling a wrapper (export const GET = withX(h),
 * or destructured from one) is reported, not trusted. A name assigned again
 * (x = …, x ??= …) is followed to everything it is given, and a kept answer
 * assigned again does not count. It does not track a destructuring
 * assignment ([x] = …), a local object or array changed after it is built
 * (ops.wipe = deleteWorkspace), a function passed by reference
 * (.then(work)) or through a global (Object.values, Promise.resolve, new
 * Set), a function literal or getter that returns one, or a constructor
 * (new LocalClass() is not a call here). A call through a ?:, ??, or
 * an object or array literal is followed to everything it may hold, which
 * errs the safe way: a method on anything built from our code counts as
 * that code, so [APP_URL].includes(x) before the guard is reported as
 * lib/config#APP_URL, just as APP_URL.replace() is.
 *
 * A PUBLIC entry's rate limit may sit inside an if or a loop, because the
 * real routes check one bucket per loop pass and skip the IP bucket when
 * there is no IP. What follows counts as limited, whatever the condition:
 * one the caller controls (a header that skips the limit), or a loop over
 * no buckets, is not reported. (A branch that always leaves, like the key
 * check's own refusal, is not carried past: nothing after it ran the limit.)
 *
 * It proves authentication — a signed-in caller, a valid signature or the
 * cron secret — not tenancy, which tests/tenancy-invariants.test.ts and
 * review cover.
 */

const ROOT = join(__dirname, "..");
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);
const ROUTE_FILE = /^route\.(ts|tsx|js|jsx|mjs)$/;
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];
const MAX_DEPTH = 8;

/**
 * What was there on 2 Dec 2026. A lower count means the discovery broke.
 * Lower them only in the change that deliberately removes a route.
 */
const ROUTE_FILES_TODAY = 36;
const HANDLERS_TODAY = 46;

/** "module#name": lib/viewer#resolveViewer, @clerk/nextjs/server#auth. Modules are repo paths without an extension. */
type Id = string;

interface Guard {
  id: Id;
  label: string;
  /** "returns": the handler must test the result. "throws": refuses by throwing, so the call must not be caught. */
  refuses: "returns" | "throws";
  /** The part of the result that says yes or no, when it is not the result itself. */
  field?: string;
  /**
   * An async guard. Unawaited, one that throws has its rejection lost, and
   * one that returns hands back a Promise, which is always truthy.
   */
  awaited?: true;
}

const STRIPE_CONSTRUCT_EVENT: Id = "lib/stripe#stripeClient().webhooks.constructEvent";

/** Guards that prove who is calling. Each has its own tests; this file proves they are used. */
const GUARDS: Guard[] = [
  // A signed-in Clerk session. Every dashboard API route.
  { id: "@clerk/nextjs/server#auth", label: "auth()", refuses: "returns", field: "userId", awaited: true },
  // The CRON_SECRET bearer token, compared in constant time. The three cron routes.
  { id: "lib/campaign-cron#authorizeCronRequest", label: "authorizeCronRequest()", refuses: "returns", field: "ok" },
  // Svix's HMAC over the raw body. The Clerk and Resend webhooks, and inbound mail.
  { id: "lib/svix#verifySvixSignature", label: "verifySvixSignature()", refuses: "returns" },
  // The constant-time compare of inbound's x-webhook-secret header, its alternative to Svix.
  { id: "lib/tokens#tokensEqual", label: "tokensEqual()", refuses: "returns" },
  // Stripe's signature over the raw body; throws when it does not match.
  { id: STRIPE_CONSTRUCT_EVENT, label: "stripe.webhooks.constructEvent()", refuses: "throws" },
];

/**
 * lib functions that authenticate on a handler's behalf. Each is accepted only
 * after its own body is shown to call `via` before any work and to throw when
 * there is no session (checked below, in this order, so a chain is proven link
 * by link down to Clerk's auth()).
 */
const DELEGATES: Array<{ id: Id; label: string; via: Id }> = [
  { id: "lib/viewer#resolveViewer", label: "resolveViewer()", via: "@clerk/nextjs/server#auth" },
  { id: "lib/viewer#activeWorkspace", label: "activeWorkspace()", via: "lib/viewer#resolveViewer" },
  { id: "lib/viewer#requireAdmin", label: "requireAdmin()", via: "lib/viewer#resolveViewer" },
  { id: "lib/viewer#requireAdminRow", label: "requireAdminRow()", via: "lib/viewer#requireAdmin" },
];

/**
 * Calls that may run before a guard has passed, because they only read the
 * request or build a response. `resultIsInert` also allows calling methods on
 * what they return; without it, a method on the result is work
 * (stripeClient().customers.list() reaches Stripe).
 */
const PRE_AUTH = new Map<Id, { why: string; resultIsInert?: true }>([
  ["lib/http#json", { why: "builds a Response" }],
  ["lib/http#clientIp", { why: "reads a request header" }],
  ["next/headers#cookies", { why: "the caller's own cookies", resultIsInert: true }],
  ["next/headers#headers", { why: "the request's own headers", resultIsInert: true }],
  ["lib/stripe#stripeClient", { why: "builds the SDK client from env; nothing leaves until a method is called" }],
]);

/** Globals whose methods read or build values. Anything else global (fetch, setTimeout) is work. */
const SAFE_GLOBALS = new Set([
  "console", "JSON", "Response", "Headers", "URL", "URLSearchParams", "Math", "Number", "String",
  "Boolean", "Object", "Array", "Date", "Promise", "Error", "Symbol", "Map", "Set", "RegExp",
  "encodeURIComponent", "decodeURIComponent", "parseInt", "parseFloat", "isNaN", "isFinite", "crypto",
  // Values with no code behind them, as they turn up inside a literal: [["ingest", undefined]].
  "undefined", "NaN", "Infinity",
]);

interface PublicEntry {
  route: string;
  method: string;
  why: string;
  safety:
    /** Calls and awaits nothing: a preflight that answers with headers. */
    | { kind: "inert" }
    /**
     * Gated by a key or token instead of a session. Each of `limits` must be
     * called by the handler itself and refuse when it says no, before any of
     * the work the key protects. `ungated` is everything allowed to run
     * before the gate passes ("#name" is a function in the route file, and
     * what IT calls must be allowed too). `unlimited` is the work allowed to
     * run once the key has passed but without a limit's yes, and only inside
     * the limit's own refusal: recording it. Each of `calls` must be called
     * by the handler itself.
     */
    | { kind: "gated"; gate: Guard; limits: Guard[]; ungated: Id[]; unlimited: Id[]; calls: Id[] };
}

const INGEST_KEY: Guard = { id: "lib/forms#resolveIngestKey", label: "resolveIngestKey()", refuses: "returns", awaited: true };
const SIGNUP_KEY: Guard = { id: "lib/data#getWorkspaceByApiKey", label: "getWorkspaceByApiKey()", refuses: "returns", awaited: true };
const CONFIRM_TOKEN: Guard = { id: "lib/subscribe#decodeConfirmToken", label: "decodeConfirmToken()", refuses: "returns", field: "ok" };
const RATE_LIMIT: Guard = {
  id: "lib/rate-limit-store#rateLimitDurable",
  label: "rateLimitDurable()",
  refuses: "returns",
  field: "ok",
  awaited: true,
};

const PUBLIC: PublicEntry[] = [
  {
    route: "app/api/tickets/[id]/route.ts",
    method: "OPTIONS",
    why: "CORS preflight for a client's contact form",
    safety: { kind: "inert" },
  },
  {
    route: "app/api/tickets/[id]/route.ts",
    method: "POST",
    why: "a client's contact form posts from their own site, with a key published on it by design",
    safety: {
      kind: "gated",
      gate: INGEST_KEY,
      limits: [RATE_LIMIT],
      ungated: ["lib/ingestion-log#recordInvalidKey"],
      unlimited: ["lib/ingestion-log#recordIngestionFailure"],
      calls: ["lib/ingestion-log#recordInvalidKey"],
    },
  },
  {
    route: "app/api/subscribe/[key]/route.ts",
    method: "OPTIONS",
    why: "CORS preflight for a client's signup form",
    safety: { kind: "inert" },
  },
  {
    route: "app/api/subscribe/[key]/route.ts",
    method: "POST",
    why: "a client's newsletter signup form, keyed the same way as the contact form",
    safety: {
      kind: "gated",
      gate: SIGNUP_KEY,
      limits: [RATE_LIMIT],
      ungated: ["lib/ingestion-log#recordInvalidKey"],
      unlimited: ["lib/ingestion-log#recordIngestionFailure"],
      calls: ["lib/ingestion-log#recordInvalidKey"],
    },
  },
  {
    route: "app/api/subscribe-confirm/route.ts",
    method: "POST",
    why: "the double opt-in click, from someone with no account; the signed token is the authorisation",
    safety: {
      kind: "gated",
      gate: CONFIRM_TOKEN,
      limits: [RATE_LIMIT],
      // redirect() builds its Location from APP_URL.
      ungated: ["#readFields", "#redirect", "lib/config#APP_URL", "lib/subscribe-store#resolveSigningSecret"],
      unlimited: [],
      calls: [],
    },
  },
];

// ── Reading files ────────────────────────────────────────────────

interface FileCtx {
  path: string;
  module: string;
  sf: ts.SourceFile;
  checker: ts.TypeChecker;
}

/** Parse and bind; no lib, no resolution, so it is fast and needs nothing installed. */
const COMPILER: ts.CompilerOptions = {
  noLib: true,
  noResolve: true,
  noEmit: true,
  allowJs: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  jsx: ts.JsxEmit.Preserve,
};

function stripExtension(path: string): string {
  const ext = EXTENSIONS.find((e) => path.endsWith(e));
  return ext ? path.slice(0, -ext.length) : path;
}

function compile(path: string, text: string): FileCtx {
  const fileName = `/repo/${path}`;
  const kind = path.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : path.endsWith(".ts")
      ? ts.ScriptKind.TS
      : path.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true, kind);
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === fileName ? sf : undefined),
    getDefaultLibFileName: () => "/repo/lib.d.ts",
    writeFile: () => undefined,
    getCurrentDirectory: () => "/repo",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => name === fileName,
    readFile: (name) => (name === fileName ? text : undefined),
  };
  const program = ts.createProgram({ rootNames: [fileName], options: COMPILER, host });
  return { path, module: stripExtension(path), sf, checker: program.getTypeChecker() };
}

function createProject(read: (path: string) => string | undefined) {
  const files = new Map<string, FileCtx | null>();
  const file = (path: string): FileCtx | null => {
    if (!files.has(path)) {
      const text = read(path);
      files.set(path, text === undefined ? null : compile(path, text));
    }
    return files.get(path) ?? null;
  };
  const fileFor = (module: string): FileCtx | null => {
    const candidates = [...EXTENSIONS.map((e) => module + e), ...EXTENSIONS.map((e) => `${module}/index${e}`)];
    for (const candidate of candidates) {
      const found = file(candidate);
      if (found) return found;
    }
    return null;
  };
  return { file, fileFor };
}
type Project = ReturnType<typeof createProject>;

/** "@/lib/x" and "./x" both become "lib/x"; a package stays as written. */
function moduleId(specifier: string, fromPath: string): string {
  if (specifier.startsWith("@/")) return stripExtension(specifier.slice(2));
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return stripExtension(posix.normalize(posix.join(posix.dirname(fromPath), specifier)));
  }
  return specifier;
}

function discoverRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = posix.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...discoverRoutes(rel));
    else if (ROUTE_FILE.test(entry.name)) out.push(rel);
  }
  return out.sort();
}

// ── Finding the handlers ─────────────────────────────────────────

type Resolved = { ctx: FileCtx; fn: ts.FunctionLikeDeclaration } | { problem: string };
type Handler = { route: string; method: string } & Resolved;
interface ExportEntry {
  name: string;
  resolve: () => Resolved;
}

function isExported(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function strip(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isTypeAssertionExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

/** strip(), and through any await as well. */
function unwrap(expr: ts.Expression): ts.Expression {
  let e = strip(expr);
  while (ts.isAwaitExpression(e)) e = strip(e.expression);
  return e;
}

function declarationOf(ctx: FileCtx, id: ts.Identifier): ts.Declaration | null {
  return ctx.checker.getSymbolAtLocation(id)?.declarations?.[0] ?? null;
}

function boundIdentifiers(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((el) => (ts.isBindingElement(el) ? boundIdentifiers(el.name) : []));
}

function boundNames(name: ts.BindingName): string[] {
  return boundIdentifiers(name).map((id) => id.text);
}

function specifierOf(node: ts.Node): string | null {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return null;
  const spec = node.moduleSpecifier;
  return spec && ts.isStringLiteral(spec) ? spec.text : null;
}

/**
 * Every name a file exports, each resolvable to the function behind it:
 * `export async function`, `export const X =`, `export { a as X }`,
 * `export { X } from` and `export * from`, followed into the other file.
 */
function exportsOf(project: Project, ctx: FileCtx, depth: number): ExportEntry[] {
  const out: ExportEntry[] = [];
  for (const stmt of ctx.sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && isExported(stmt)) {
      const fn = stmt;
      out.push({ name: stmt.name.text, resolve: () => ({ ctx, fn }) });
    } else if (ts.isVariableStatement(stmt) && isExported(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) {
          // export const { GET, POST } = makeRoute(): the names are there, the functions are not.
          const text = decl.getText().slice(0, 60);
          for (const name of boundNames(decl.name)) {
            out.push({ name, resolve: () => ({ problem: `${ctx.path}: ${name} is exported by destructuring "${text}", so this test cannot see the function behind it` }) });
          }
          continue;
        }
        const { initializer } = decl;
        const name = decl.name.text;
        out.push({
          name,
          resolve: () =>
            initializer
              ? resolveValue(project, ctx, initializer, depth)
              : { problem: `${ctx.path}: ${name} is exported with no value` },
        });
      }
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
      const spec = specifierOf(stmt);
      const clause = stmt.exportClause;
      if (!clause && spec) {
        const target = depth < MAX_DEPTH ? project.fileFor(moduleId(spec, ctx.path)) : null;
        if (target) out.push(...exportsOf(project, target, depth + 1));
        else out.push({ name: "*", resolve: () => ({ problem: `${ctx.path}: cannot read "${spec}", which it re-exports wholesale` }) });
      } else if (clause && ts.isNamedExports(clause)) {
        for (const el of clause.elements) {
          if (el.isTypeOnly) continue;
          const local = (el.propertyName ?? el.name).text;
          out.push({
            name: el.name.text,
            resolve: () =>
              spec
                ? resolveExport(project, moduleId(spec, ctx.path), local, depth + 1)
                : resolveSymbol(project, ctx, ctx.checker.getExportSpecifierLocalTargetSymbol(el), local, depth + 1),
          });
        }
      }
    }
  }
  return out;
}

function resolveExport(project: Project, module: string, name: string, depth: number): Resolved {
  if (depth > MAX_DEPTH) return { problem: `${module}#${name}: re-exports nest too deep` };
  const target = project.fileFor(module);
  if (!target) return { problem: `cannot read ${module}, so cannot see ${name}` };
  const entry = exportsOf(project, target, depth).find((e) => e.name === name);
  return entry ? entry.resolve() : { problem: `${module} does not export ${name}` };
}

function resolveSymbol(project: Project, ctx: FileCtx, symbol: ts.Symbol | undefined, name: string, depth: number): Resolved {
  const decl = symbol?.declarations?.[0];
  return decl ? resolveDeclaration(project, ctx, decl, depth) : { problem: `${ctx.path}: ${name} is not declared in this file` };
}

function resolveDeclaration(project: Project, ctx: FileCtx, decl: ts.Declaration, depth: number): Resolved {
  if (depth > MAX_DEPTH) return { problem: `${ctx.path}: too many hops to reach a function` };
  if (ts.isFunctionDeclaration(decl)) return { ctx, fn: decl };
  if (ts.isVariableDeclaration(decl) && decl.initializer) return resolveValue(project, ctx, decl.initializer, depth + 1);
  if (ts.isImportSpecifier(decl)) {
    const spec = specifierOf(decl.parent.parent.parent);
    if (spec) return resolveExport(project, moduleId(spec, ctx.path), (decl.propertyName ?? decl.name).text, depth + 1);
  }
  return { problem: `${ctx.path}: cannot follow "${decl.getText().slice(0, 60)}" to a function` };
}

/** A function literal, a name for one, or React's cache() around one (resolveViewer). Nothing else. */
function resolveValue(project: Project, ctx: FileCtx, expr: ts.Expression, depth: number): Resolved {
  const e = strip(expr);
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { ctx, fn: e };
  if (ts.isIdentifier(e)) return resolveSymbol(project, ctx, ctx.checker.getSymbolAtLocation(e), e.text, depth + 1);
  if (ts.isCallExpression(e) && e.arguments.length === 1) {
    const callee = strip(e.expression);
    const origin = ts.isIdentifier(callee) ? originOf(ctx, callee) : null;
    if (origin?.kind === "code" && origin.id === "react#cache") return resolveValue(project, ctx, e.arguments[0], depth + 1);
  }
  return {
    problem:
      `${ctx.path}: built by "${e.getText().slice(0, 60)}", which this test cannot see inside. ` +
      "Export a function that calls its guard itself.",
  };
}

function handlersIn(project: Project, route: string): Handler[] {
  const ctx = project.file(route);
  if (!ctx) return [{ route, method: "?", problem: `cannot read ${route}` }];
  return exportsOf(project, ctx, 0)
    .filter((e) => METHODS.has(e.name) || e.name === "*")
    .map((e) => ({ route, method: e.name, ...e.resolve() }));
}

// ── What each call is ────────────────────────────────────────────

type Origin =
  /**
   * An import, or something declared in this module. `viaCall`: what is being
   * called was RETURNED by it. `mixed`: one of several values the expression
   * may hold (a ?:, an object or array literal), so never a guard; `id` then
   * names every candidate, and an allowance for one of them covers none.
   */
  | { kind: "code"; id: Id; viaCall: boolean; mixed?: true }
  | { kind: "global"; name: string }
  /** A parameter, a catch or loop variable, a literal: no code behind it. */
  | { kind: "data" };

const DATA: Origin = { kind: "data" };
/** What a value is taken to be once following it has gone MAX_DEPTH hops: work, never data. */
const TOO_DEEP: Id = "?#too many hops to follow";

interface Root {
  id: ts.Identifier | null;
  viaCall: boolean;
  /** Built on `import("…")`: the module it loads. */
  dynamic?: string;
  /** Where the walk stopped: `id` itself, or a literal, a ?:, a function… */
  base: ts.Expression;
}

function dynamicImport(e: ts.Expression): string | null {
  if (!ts.isCallExpression(e) || e.expression.kind !== ts.SyntaxKind.ImportKeyword) return null;
  const spec = e.arguments[0];
  return spec && ts.isStringLiteralLike(spec) ? spec.text : "?";
}

/** The identifier an expression is built on: `store` in store.delete(), `stripeClient` in stripeClient().x. */
function rootOf(expr: ts.Expression): Root {
  let e = expr;
  let viaCall = false;
  for (;;) {
    e = strip(e);
    const loaded = dynamicImport(e);
    if (loaded !== null) return { id: null, viaCall: true, dynamic: loaded, base: e };
    if (ts.isAwaitExpression(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      e = e.expression;
    } else if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
      viaCall = true;
      e = e.expression;
    } else if (ts.isTaggedTemplateExpression(e)) {
      viaCall = true;
      e = e.tag;
    } else {
      break;
    }
  }
  return { id: ts.isIdentifier(e) ? e : null, viaCall, base: e };
}

/**
 * The values an expression may hand back when it is not a chain off a name:
 * each side of ?:, &&, || and ??, the last of a comma or the right of an
 * assignment, and what an array or object literal holds. A method or function
 * literal hands back nothing here: the calls inside it are read where written.
 */
function valueLeaves(e: ts.Expression): ts.Expression[] {
  if (ts.isConditionalExpression(e)) return [e.whenTrue, e.whenFalse];
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    const either = [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
      // f ??= deleteWorkspace is f, or what it is given.
      ts.SyntaxKind.AmpersandAmpersandEqualsToken,
      ts.SyntaxKind.BarBarEqualsToken,
      ts.SyntaxKind.QuestionQuestionEqualsToken,
    ];
    if (either.includes(op)) return [e.left, e.right];
    return op === ts.SyntaxKind.CommaToken || op === ts.SyntaxKind.EqualsToken ? [e.right] : [];
  }
  if (ts.isArrayLiteralExpression(e)) {
    return e.elements.flatMap((el) => (ts.isOmittedExpression(el) ? [] : [ts.isSpreadElement(el) ? el.expression : el]));
  }
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.flatMap((p) =>
      ts.isPropertyAssignment(p) ? [p.initializer] : ts.isShorthandPropertyAssignment(p) ? [p.name] : ts.isSpreadAssignment(p) ? [p.expression] : [],
    );
  }
  return [];
}

/** What an expression is built on: a name followed to its origin, or every value it may hold. */
function valueOrigin(ctx: FileCtx, expr: ts.Expression, depth: number): Origin {
  const root = rootOf(expr);
  if (root.dynamic !== undefined) return { kind: "code", id: `${moduleId(root.dynamic, ctx.path)}#import()`, viaCall: true };
  // Fail closed: a chain too long to follow could end anywhere.
  if (depth > MAX_DEPTH) return { kind: "code", id: TOO_DEEP, viaCall: false, mixed: true };
  if (root.id) {
    const inner = originOf(ctx, root.id, depth + 1);
    return inner.kind === "code" ? { ...inner, viaCall: inner.viaCall || root.viaCall } : inner;
  }
  return mergeOrigins(
    valueLeaves(root.base).map((leaf) => valueOrigin(ctx, leaf, depth + 1)),
    root.viaCall,
  );
}

/** One of several values: the code among them decides, named in full, and none of it is a guard. */
function mergeOrigins(origins: Origin[], viaCall: boolean): Origin {
  const code = origins.filter((o): o is Extract<Origin, { kind: "code" }> => o.kind === "code");
  const globals = origins.filter((o): o is Extract<Origin, { kind: "global" }> => o.kind === "global");
  const unsafe = globals.filter((g) => !SAFE_GLOBALS.has(g.name));
  if (code.length === 0) return unsafe[0] ?? globals[0] ?? DATA;
  const ids = [...new Set([...code.map((o) => o.id), ...unsafe.map((g) => `global#${g.name}`)])];
  return { kind: "code", id: ids.join(" | "), viaCall: viaCall || code.some((o) => o.viaCall), mixed: true };
}

const ASSIGNMENTS = new WeakMap<FileCtx, Map<ts.Symbol, ts.Expression[]>>();

/** Every value assigned to a name after its declaration: x = …, x ??= …, x ||= …. */
function assignmentsTo(ctx: FileCtx, symbol: ts.Symbol): ts.Expression[] {
  let bySymbol = ASSIGNMENTS.get(ctx);
  if (!bySymbol) {
    bySymbol = new Map();
    for (const n of descendants(ctx.sf)) {
      const op = ts.isBinaryExpression(n) ? n.operatorToken.kind : null;
      if (!ts.isBinaryExpression(n) || op === null || op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) continue;
      const left = strip(n.left);
      const target = ts.isIdentifier(left) ? ctx.checker.getSymbolAtLocation(left) : undefined;
      if (target) bySymbol.set(target, [...(bySymbol.get(target) ?? []), n.right]);
    }
    ASSIGNMENTS.set(ctx, bySymbol);
  }
  return bySymbol.get(symbol) ?? [];
}

/** A declaration one of whose names is assigned again, so it may not hold what it was given. */
function reassigned(ctx: FileCtx, decl: ts.VariableDeclaration): boolean {
  return boundIdentifiers(decl.name).some((name) => {
    const symbol = ctx.checker.getSymbolAtLocation(name);
    return symbol !== undefined && assignmentsTo(ctx, symbol).length > 0;
  });
}

function moduleLevel(decl: ts.VariableDeclaration): boolean {
  return ts.isVariableStatement(decl.parent.parent) && ts.isSourceFile(decl.parent.parent.parent);
}

function originOf(ctx: FileCtx, id: ts.Identifier, depth = 0): Origin {
  // { deleteWorkspace } names the import it copies, not a property of its own.
  const shorthand = ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? id.parent : null;
  const decl = shorthand ? (ctx.checker.getShorthandAssignmentValueSymbol(shorthand)?.declarations?.[0] ?? null) : declarationOf(ctx, id);
  const code = (name: Id): Origin => ({ kind: "code", id: name, viaCall: false });
  if (!decl) return { kind: "global", name: id.text };
  if (ts.isImportSpecifier(decl)) {
    const spec = specifierOf(decl.parent.parent.parent);
    return code(`${moduleId(spec ?? "?", ctx.path)}#${(decl.propertyName ?? decl.name).text}`);
  }
  if (ts.isImportClause(decl)) return code(`${moduleId(specifierOf(decl.parent) ?? "?", ctx.path)}#default`);
  if (ts.isNamespaceImport(decl)) return code(`${moduleId(specifierOf(decl.parent.parent) ?? "?", ctx.path)}#*`);
  if (ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl)) return code(`${ctx.module}#${id.text}`);

  let variable: ts.Node = decl;
  while (ts.isBindingElement(variable) || ts.isObjectBindingPattern(variable) || ts.isArrayBindingPattern(variable)) {
    variable = variable.parent;
  }
  // A default value is what the function holds unless the caller passes something else.
  if (ts.isParameter(variable)) return variable.initializer ? mergeOrigins([DATA, valueOrigin(ctx, variable.initializer, depth)], false) : DATA;
  if (!ts.isVariableDeclaration(variable)) return DATA;
  if (moduleLevel(variable)) return code(`${ctx.module}#${id.text}`);
  const own = declaredOrigin(ctx, variable, id, depth);
  // let verify = authorizeCronRequest; if (x) verify = stub: everything it is ever given.
  const named = (ts.isBindingElement(decl) || ts.isVariableDeclaration(decl)) && ts.isIdentifier(decl.name) ? ctx.checker.getSymbolAtLocation(decl.name) : undefined;
  const later = named ? assignmentsTo(ctx, named) : [];
  return later.length === 0 ? own : mergeOrigins([own, ...later.map((value) => valueOrigin(ctx, value, depth))], false);
}

/** What a local variable is given where it is declared. */
function declaredOrigin(ctx: FileCtx, variable: ts.VariableDeclaration, id: ts.Identifier, depth: number): Origin {
  const holder = variable.parent.parent;
  // for (const wipe of [deleteWorkspace]): whatever is iterated. A for-in key is a string.
  if (ts.isForOfStatement(holder)) return valueOrigin(ctx, holder.expression, depth);
  if (!variable.initializer || ts.isCatchClause(variable.parent) || ts.isForInStatement(holder)) return DATA;
  const value = strip(variable.initializer);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return { kind: "code", id: `${ctx.module}#${id.text}`, viaCall: false };
  return valueOrigin(ctx, value, depth);
}

/** A tagged template runs its tag, so sql`…` and a neon() tag are calls too. */
type CallLike = ts.CallExpression | ts.TaggedTemplateExpression;

interface Call {
  node: CallLike;
  line: number;
  kind: "guard" | "safe" | "work";
  id: Id;
  guard?: Guard;
}

/** `node` included: an arrow's body can be the call itself, async () => work(). */
function callsIn(node: ts.Node): CallLike[] {
  return [node, ...descendants(node)].filter((n): n is CallLike => ts.isCallExpression(n) || ts.isTaggedTemplateExpression(n));
}

function lineOf(ctx: FileCtx, node: ts.Node): number {
  return ctx.sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}

function guardFor(ctx: FileCtx, call: ts.CallExpression, guards: Map<Id, Guard>): Guard | null {
  const callee = strip(call.expression);
  if (ts.isIdentifier(callee)) {
    const origin = originOf(ctx, callee);
    return origin.kind === "code" && !origin.viaCall && !origin.mixed ? guards.get(origin.id) ?? null : null;
  }
  // stripe.webhooks.constructEvent, where stripe came from lib/stripe's stripeClient().
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "constructEvent") {
    const webhooks = strip(callee.expression);
    if (ts.isPropertyAccessExpression(webhooks) && webhooks.name.text === "webhooks") {
      const client = rootOf(webhooks.expression);
      const origin = client.id ? originOf(ctx, client.id) : DATA;
      if (origin.kind === "code" && !origin.mixed && origin.id === "lib/stripe#stripeClient" && (origin.viaCall || client.viaCall)) {
        return guards.get(STRIPE_CONSTRUCT_EVENT) ?? null;
      }
    }
  }
  return null;
}

function classify(ctx: FileCtx, node: CallLike, guards: Map<Id, Guard>): Call {
  const line = lineOf(ctx, node);
  const guard = ts.isCallExpression(node) ? guardFor(ctx, node, guards) : null;
  if (guard) return { node, line, kind: "guard", id: guard.id, guard };
  const loaded = dynamicImport(node);
  if (loaded !== null) return { node, line, kind: "work", id: `${moduleId(loaded, ctx.path)}#import()` };
  // (a ? deleteWorkspace : getTicket)(1) and ops.wipe(1) are calls into whatever they may hold.
  const origin = valueOrigin(ctx, ts.isCallExpression(node) ? node.expression : node.tag, 0);
  if (origin.kind === "data") return { node, line, kind: "safe", id: "data" };
  if (origin.kind === "global") {
    return { node, line, kind: SAFE_GLOBALS.has(origin.name) ? "safe" : "work", id: `global#${origin.name}` };
  }
  const pre = PRE_AUTH.get(origin.id);
  const safe = pre !== undefined && (!origin.viaCall || pre.resultIsInert === true);
  return { node, line, kind: safe ? "safe" : "work", id: origin.id };
}

function descendants(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (n: ts.Node) => {
    out.push(n);
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return out;
}

// ── Gates: where a guard's answer decides whether the handler goes on ──

interface Gate {
  guard: Guard;
  at: number;
  /** Source ranges that run only once the guard has passed. */
  ranges: Array<[number, number]>;
  /** What a refused caller gets: the handler returns, throws, or skips the guarded block. */
  refusal: "return" | "throw" | "skip";
  /**
   * The guarded code runs on to the end of the function: no branch or loop
   * around the check, and no catch that carries on from its refusal. Only
   * then is every normal finish of the function one that passed the guard.
   */
  toEnd: boolean;
  /**
   * As ranges, but carried on past an if or loop around the check that can
   * fall through, so it also covers code that runs when the check was never
   * reached. Only a rate limit is read this way: the real routes check one
   * bucket per loop pass, and skip the IP bucket when there is no IP.
   */
  pastBranches: Array<[number, number]>;
  /** The branch a refused caller runs: if (!limit.ok) { this }. Empty unless the test is negative. */
  refusedIn: Array<[number, number]>;
}

function enclosingFunction(node: ts.Node): ts.Node | undefined {
  let n = node.parent;
  while (n && !ts.isFunctionLike(n)) n = n.parent;
  return n;
}

function isTransparent(node: ts.Node): boolean {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

/**
 * A break or continue in `node` that can land past it: in a loop, `if (x)
 * continue;` inside a refusal skips its return. One aimed at a loop or a
 * switch of its own does not count; a labelled one always does.
 */
function jumpsOut(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node, inLoop: boolean, inSwitch: boolean) => {
    if (found || ts.isFunctionLike(n)) return;
    if (ts.isBreakStatement(n) && (n.label || !(inLoop || inSwitch))) found = true;
    if (ts.isContinueStatement(n) && (n.label || !inLoop)) found = true;
    const loop = inLoop || ts.isIterationStatement(n, false);
    const choice = inSwitch || ts.isSwitchStatement(n);
    ts.forEachChild(n, (child) => visit(child, loop, choice));
  };
  visit(node, false, false);
  return found;
}

/** How `stmt` always leaves the function, or null when it can carry on. */
function exits(stmt: ts.Statement): "return" | "throw" | null {
  return jumpsOut(stmt) ? null : leavesAtEnd(stmt);
}

function leavesAtEnd(stmt: ts.Statement): "return" | "throw" | null {
  if (ts.isReturnStatement(stmt)) return "return";
  if (ts.isThrowStatement(stmt)) return "throw";
  if (ts.isBlock(stmt) && stmt.statements.length > 0) return leavesAtEnd(stmt.statements[stmt.statements.length - 1]);
  if (ts.isIfStatement(stmt) && stmt.elseStatement) {
    const [then, otherwise] = [leavesAtEnd(stmt.thenStatement), leavesAtEnd(stmt.elseStatement)];
    if (!then || !otherwise) return null;
    return then === "throw" && otherwise === "throw" ? "throw" : "return";
  }
  return null;
}

/**
 * The code after `stmt` in its block, and past an enclosing try only when its
 * catch also leaves: a catch that carries on would run what follows with no
 * guard passed. `toEnd`: the walk reached the function's own body (Gate.toEnd).
 * `pastBranches`: carry on past an enclosing if or loop too (Gate.pastBranches),
 * but only out of a branch that can fall through: past one that always
 * leaves, as a key check's refusal does, nothing that follows ran the check.
 */
function rangesAfter(stmt: ts.Statement, fn: ts.FunctionLikeDeclaration, pastBranches = false): Pick<Gate, "ranges" | "toEnd"> {
  const leavesBranch = (from: ts.Statement, holder: ts.Node) =>
    pastBranches && (ts.isIfStatement(holder) || ts.isIterationStatement(holder, false)) && !exits(from);
  const ranges: Array<[number, number]> = [];
  let current: ts.Node = stmt;
  for (;;) {
    let block = current.parent;
    // An unbraced branch, tested in place: if (ip) if (!(await limit()).ok) return …
    while (ts.isStatement(current) && leavesBranch(current, block)) {
      current = block;
      block = current.parent;
    }
    if (!ts.isBlock(block)) break;
    const rest = block.statements.slice(block.statements.findIndex((s) => s === current) + 1);
    if (rest.length > 0) ranges.push([rest[0].getStart(), rest[rest.length - 1].end]);
    if (block === fn.body) return { ranges, toEnd: true };
    const holder = block.parent;
    const tryLeaves =
      ts.isTryStatement(holder) &&
      holder.tryBlock === block &&
      (!holder.catchClause || exits(holder.catchClause.block)) &&
      // A finally that can continue or break overrides the refusal it follows.
      !(holder.finallyBlock && jumpsOut(holder.finallyBlock));
    if (tryLeaves || leavesBranch(block, holder)) {
      current = holder;
      continue;
    }
    break;
  }
  return { ranges, toEnd: false };
}

/** Is this expression a guard's answer: a guard call, or a name (or name.field) kept from one? */
type IsProof = (e: ts.Expression) => boolean;

/**
 * Whether the if's then-branch runs only when the reference is truthy
 * ("positive") or whenever it is falsy ("negative"). `||` keeps a negative
 * test sound and `&&` a positive one. `!a && !b` is accepted only when both
 * are proofs, as alternatives (inbound mail takes a Svix signature or the
 * shared secret); `!userId && !isInternal` lets a signed-out caller through.
 * A PUBLIC entry has no alternatives (see analyse).
 */
function polarityOf(ref: ts.Node, root: ts.Expression, isProof: IsProof): "positive" | "negative" | null {
  let node = ref;
  let negated = false;
  while (node !== root) {
    const parent = node.parent;
    if (isTransparent(parent)) {
      node = parent;
      continue;
    }
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) {
      negated = !negated;
      node = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      const other = strip(parent.left === node ? parent.right : parent.left);
      const otherIsNegatedProof =
        ts.isPrefixUnaryExpression(other) && other.operator === ts.SyntaxKind.ExclamationToken && isProof(other.operand);
      if (
        (!negated && op === ts.SyntaxKind.AmpersandAmpersandToken) ||
        (negated && op === ts.SyntaxKind.BarBarToken) ||
        (negated && op === ts.SyntaxKind.AmpersandAmpersandToken && otherIsNegatedProof)
      ) {
        node = parent;
        continue;
      }
    }
    return null;
  }
  return negated ? "negative" : "positive";
}

function rangeOf(node: ts.Node): [number, number] {
  return [node.getStart(), node.end];
}

function gateFromTest(scope: Scope, guard: Guard, at: number, test: ts.IfStatement, ref: ts.Node): Gate | null {
  if (enclosingFunction(test) !== scope.fn) return null;
  const polarity = polarityOf(ref, test.expression, scope.isProof);
  if (polarity === "negative") {
    const exit = exits(test.thenStatement);
    // The else branch, if any, runs only once the test has passed, like what follows.
    const elseRange = test.elseStatement ? [rangeOf(test.elseStatement)] : [];
    const { ranges, toEnd } = rangesAfter(test, scope.fn);
    const pastBranches = [...rangesAfter(test, scope.fn, true).ranges, ...elseRange];
    const refusedIn = [rangeOf(test.thenStatement)];
    return exit ? { guard, at, ranges: [...ranges, ...elseRange], refusal: exit, toEnd, pastBranches, refusedIn } : null;
  }
  if (polarity === "positive") {
    const then = [rangeOf(test.thenStatement)];
    return { guard, at, ranges: then, refusal: "skip", toEnd: false, pastBranches: then, refusedIn: [] };
  }
  return null;
}

/** The if whose condition contains this call directly, e.g. if (!verifySvixSignature(…)). */
function enclosingTest(node: ts.Node): ts.IfStatement | null {
  let n = node;
  for (;;) {
    const parent = n.parent;
    if (!parent || ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isFunctionLike(parent)) return null;
    if (ts.isIfStatement(parent) && parent.expression === n) return parent;
    n = parent;
  }
}

/** `await guard()`, through parentheses and casts. */
function awaitedAt(node: ts.Node): boolean {
  for (let n = node; isTransparent(n.parent); n = n.parent) {
    if (ts.isAwaitExpression(n.parent)) return true;
  }
  return false;
}

/** `(await auth()).userId`: the field read straight off the call, or null. */
function fieldRead(node: ts.Node, field: string): ts.PropertyAccessExpression | null {
  let n = node;
  while (isTransparent(n.parent)) n = n.parent;
  const parent = n.parent;
  return ts.isPropertyAccessExpression(parent) && parent.expression === n && parent.name.text === field ? parent : null;
}

/**
 * The declaration that keeps this call's answer: const x = await guard(),
 * const ok = !!secret && guard() (a result object only on the right of &&),
 * const userId = (await auth()).userId, or
 * const limit = opts ? await guard(a, opts) : await guard(a) when BOTH
 * branches are the same guard, read the same way. `fieldTaken`: the field was read on the way,
 * so the kept value is the answer itself. `awaited`: every way to the name
 * passes an await before any field is read, so it never holds a Promise.
 */
function keptIn(
  node: ts.Node,
  guard: Guard,
  isSameGuard: (e: ts.Expression) => boolean,
): { decl: ts.VariableDeclaration; fieldTaken: boolean; awaited: boolean } | null {
  let n = node;
  let fieldTaken = false;
  let awaited = false;
  // The other branch of a ?: on the way, until an await covers it too.
  let branchUnawaited = false;
  for (;;) {
    const parent = n.parent;
    if (ts.isVariableDeclaration(parent)) {
      return parent.initializer === n ? { decl: parent, fieldTaken, awaited: awaited && !branchUnawaited } : null;
    }
    if (isTransparent(parent)) {
      if (ts.isAwaitExpression(parent) && !fieldTaken) {
        awaited = true;
        branchUnawaited = false;
      }
      n = parent;
    } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      // A whole result object is always truthy, so on the left it is thrown
      // away and the right operand is what gets kept: guard() && { ok: true }.
      if (parent.left === n && guard.field && !fieldTaken) return null;
      n = parent;
    } else if (ts.isConditionalExpression(parent) && parent.condition !== n) {
      // The other branch must hand back the same thing: the same guard, with
      // its field read exactly when this branch reads it. c ? (await auth()).userId
      // : await auth() keeps the whole session on one side, always truthy.
      const other = strip(parent.whenTrue === n ? parent.whenFalse : parent.whenTrue);
      const read = ts.isPropertyAccessExpression(other) && other.name.text === guard.field ? strip(other.expression) : null;
      const call = fieldTaken ? read : other;
      if (!call || !isSameGuard(call)) return null;
      if (!ts.isAwaitExpression(call)) branchUnawaited = true;
      n = parent;
    } else if (guard.field && !fieldTaken && fieldRead(n, guard.field) === parent) {
      fieldTaken = true;
      n = parent;
    } else {
      return null;
    }
  }
}

/**
 * A call that is its own statement, so a throw from it leaves the block:
 * x = guard(), const x = await guard(). An async guard must be awaited, or
 * its rejection is lost and the handler carries on.
 */
function ownStatement(node: ts.Node, mustAwait: boolean): ts.Statement | null {
  let n = node;
  let awaited = false;
  while (isTransparent(n.parent)) {
    if (ts.isAwaitExpression(n.parent)) awaited = true;
    n = n.parent;
  }
  if (mustAwait && !awaited) return null;
  const parent = n.parent;
  if (ts.isVariableDeclaration(parent) && parent.initializer === n && ts.isVariableStatement(parent.parent.parent)) {
    return parent.parent.parent;
  }
  if (ts.isExpressionStatement(parent)) return parent;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === n &&
    ts.isExpressionStatement(parent.parent)
  ) {
    return parent.parent;
  }
  return null;
}

/** Recognises a later reference to the part of a kept result that says yes or no. */
function referenceTest(ctx: FileCtx, decl: ts.VariableDeclaration, field: string | undefined): ((n: ts.Node) => boolean) | null {
  const symbolOf = (n: ts.Node) => ctx.checker.getSymbolAtLocation(n);
  if (field && ts.isObjectBindingPattern(decl.name)) {
    const el = decl.name.elements.find((e) => (e.propertyName ?? e.name).getText() === field);
    const symbol = el && ts.isIdentifier(el.name) ? symbolOf(el.name) : undefined;
    return symbol ? (n) => ts.isIdentifier(n) && n !== el?.name && symbolOf(n) === symbol : null;
  }
  if (!ts.isIdentifier(decl.name)) return null;
  const symbol = symbolOf(decl.name);
  if (!symbol) return null;
  return field
    ? (n) => ts.isPropertyAccessExpression(n) && n.name.text === field && ts.isIdentifier(n.expression) && symbolOf(n.expression) === symbol
    : (n) => ts.isIdentifier(n) && symbolOf(n) === symbol;
}

interface Scope {
  ctx: FileCtx;
  fn: ts.FunctionLikeDeclaration;
  guards: Map<Id, Guard>;
  isProof: IsProof;
}

function gateOf(scope: Scope, node: ts.CallExpression, line: number, guard: Guard): Gate | string {
  const { ctx, fn } = scope;
  const where = `${guard.label} at line ${line}`;
  const at = node.getStart();
  if (guard.refuses === "throws") {
    const stmt = ownStatement(node, guard.awaited === true);
    if (!stmt || enclosingFunction(stmt) !== fn) {
      return `${where} is not ${guard.awaited ? "awaited as " : ""}a statement of its own, so its throw can be caught or lost`;
    }
    return { guard, at, ...rangesAfter(stmt, fn), refusal: "throw", pastBranches: rangesAfter(stmt, fn, true).ranges, refusedIn: [] };
  }

  const what = guard.field ? `its ${guard.field}` : "its result";
  const unawaited = `${where} is not awaited, so its answer is a Promise, which is always truthy`;
  const test = enclosingTest(node);
  if (test) {
    if (guard.awaited && !awaitedAt(node)) return unawaited;
    // Tested in place: if (!verify(…)), or if (!(await auth()).userId) — never the object itself.
    const ref = guard.field ? fieldRead(node, guard.field) : node;
    if (!ref) return `${where} is tested itself, but ${what} is what says yes or no`;
    return gateFromTest(scope, guard, at, test, ref) ?? `${where} is tested in a way that does not decide whether the handler goes on`;
  }
  const isSameGuard = (e: ts.Expression) => {
    const x = unwrap(e);
    return ts.isCallExpression(x) && guardFor(ctx, x, scope.guards)?.id === guard.id;
  };
  const kept = keptIn(node, guard, isSameGuard);
  const stmt = kept?.decl.parent.parent;
  if (!kept || !stmt || !ts.isVariableStatement(stmt) || !ts.isBlock(stmt.parent) || enclosingFunction(stmt) !== fn) {
    return `${where}: ${what} is neither kept nor tested`;
  }
  if (guard.awaited && !kept.awaited) return unawaited;
  if (reassigned(ctx, kept.decl)) return `${where}: the name keeping ${what} is assigned again, so its test may not read the answer`;
  const isRef = referenceTest(ctx, kept.decl, kept.fieldTaken ? undefined : guard.field);
  if (!isRef) return `${where}: keep ${what} under its own name, then test it`;
  const block = stmt.parent;
  for (const later of block.statements.slice(block.statements.findIndex((s) => s === stmt) + 1)) {
    if (!ts.isIfStatement(later)) continue;
    for (const ref of [later.expression, ...descendants(later.expression)].filter(isRef)) {
      const gate = gateFromTest(scope, guard, at, later, ref);
      if (gate) return gate;
    }
  }
  return `${where}: ${what} is never tested before the handler goes on`;
}

interface Analysis {
  calls: Call[];
  gates: Gate[];
  /** Why each guard call that did not gate anything failed to. */
  failures: string[];
  /** Work outside every guarded region. */
  ungated: Call[];
}

function inside(gates: Gate[], node: ts.Node): boolean {
  return gates.some((g) => g.ranges.some(([start, end]) => node.getStart() >= start && node.end <= end));
}

/**
 * `alternatives`: whether `!a && !b` over two proofs refuses, because either
 * one is enough on its own. True for authentication, where a Svix signature
 * and the shared secret each prove the caller. False for a PUBLIC entry,
 * whose key and rate limit are not alternatives: `!key && !limit.ok` lets
 * in a caller with no key until the limit runs out, so each must refuse alone.
 */
function analyse(ctx: FileCtx, fn: ts.FunctionLikeDeclaration, guards: Map<Id, Guard>, alternatives = true): Analysis {
  // A default parameter value runs before the body, so before any guard in it.
  const calls = fn.body ? [...fn.parameters, fn.body].flatMap(callsIn).map((n) => classify(ctx, n, guards)) : [];

  // What counts as a second proof beside the first, in !a && !b: exactly the
  // expression the guard's own test would have to read. For auth() that is
  // session.userId or a destructured userId, never session, which is an
  // object and always truthy, so !session refuses nobody.
  const proofRefs: Array<(n: ts.Node) => boolean> = [];
  for (const call of calls) {
    if (!call.guard || !ts.isCallExpression(call.node)) continue;
    const kept = keptIn(call.node, call.guard, () => false);
    // Only a const or let: a var can be kept in a block that never ran and
    // still hold whatever it was before. Never a Promise, and never a name
    // given something else later.
    const scoped = kept !== null && (ts.getCombinedNodeFlags(kept.decl) & ts.NodeFlags.BlockScoped) !== 0;
    if (!kept || !scoped || (call.guard.awaited && !kept.awaited) || reassigned(ctx, kept.decl)) continue;
    const isRef = referenceTest(ctx, kept.decl, kept.fieldTaken ? undefined : call.guard.field);
    if (isRef) proofRefs.push(isRef);
  }
  const isProof: IsProof = (e) => {
    if (!alternatives) return false;
    const x = strip(e);
    if (proofRefs.some((isRef) => isRef(x))) return true;
    // Read in place: verify(…) for a yes-or-no guard, (await auth()).userId for one with a field.
    const read = ts.isPropertyAccessExpression(x) ? { field: x.name.text, of: x.expression } : { field: undefined, of: x };
    const call = unwrap(read.of);
    const guard = ts.isCallExpression(call) ? guardFor(ctx, call, guards) : null;
    return guard !== null && guard.field === read.field && (!guard.awaited || awaitedAt(call));
  };

  const scope: Scope = { ctx, fn, guards, isProof };
  const gates: Gate[] = [];
  const failures: string[] = [];
  for (const call of calls) {
    if (!call.guard || !ts.isCallExpression(call.node)) continue;
    const gate = gateOf(scope, call.node, call.line, call.guard);
    if (typeof gate === "string") failures.push(gate);
    else gates.push(gate);
  }
  const ungated = calls.filter((c) => c.kind === "work" && !inside(gates, c.node));
  return { calls, gates, failures, ungated };
}

function holes(a: Analysis): string[] {
  const out: string[] = [];
  if (a.gates.length === 0) {
    if (a.failures.length > 0) out.push(...a.failures);
    else out.push(`calls no guard: ${[...GUARDS, ...DELEGATES].map((g) => g.label).join(", ")}`);
  }
  for (const c of a.ungated) out.push(`line ${c.line}: ${c.id} runs before any guard has passed`);
  return out;
}

function holesOf(h: Handler, guards: Map<Id, Guard>): string[] {
  return "problem" in h ? [h.problem] : holes(analyse(h.ctx, h.fn, guards));
}

// ── The delegates, proven in order ───────────────────────────────

function ownReturns(node: ts.Node): ts.ReturnStatement[] {
  const out: ts.ReturnStatement[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n)) out.push(n);
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return out;
}

function verifyDelegate(project: Project, delegate: (typeof DELEGATES)[number], guards: Map<Id, Guard>): string[] {
  const [module, name] = delegate.id.split("#");
  const resolved = resolveExport(project, module, name, 0);
  if ("problem" in resolved) return [resolved.problem];
  const a = analyse(resolved.ctx, resolved.fn, guards);
  const out = holes(a);
  const throwing = a.gates.filter((g) => g.guard.id === delegate.via && g.refusal === "throw");
  // A catch that logs and carries on, or a branch around the check, falls off
  // the end: the delegate resolves to undefined and the handler awaiting it goes on.
  const via = throwing.filter((g) => g.toEnd);
  if (throwing.length === 0) {
    out.push(`does not throw through ${delegate.via} when there is no session, so a handler relying on it would run signed out`);
  } else if (via.length === 0) {
    out.push(`can finish without ${delegate.via} having passed, so a handler awaiting it would carry on signed out`);
  } else if (resolved.fn.body) {
    // A return before the check, or inside its refusal, hands a caller an answer with no session.
    for (const r of ownReturns(resolved.fn.body).filter((r) => !inside(via, r))) {
      out.push(`line ${lineOf(resolved.ctx, r)} returns outside what ${delegate.via} guards`);
    }
  }
  return out;
}

function publicHoles(project: Project, entry: PublicEntry, handlers: Handler[]): string[] {
  const h = handlers.find((x) => x.route === entry.route && x.method === entry.method);
  if (!h) return [`there is no ${entry.method} in ${entry.route} any more; remove its PUBLIC entry`];
  if ("problem" in h) return [h.problem];
  const { ctx, fn } = h;
  const body = fn.body;
  if (!body) return [`${entry.method} in ${entry.route} has no body`];

  if (entry.safety.kind === "inert") {
    return [...fn.parameters, body]
      .flatMap((n) => [n, ...descendants(n)])
      .filter((n) => ts.isCallExpression(n) || ts.isTaggedTemplateExpression(n) || ts.isAwaitExpression(n))
      .map((n) => `line ${lineOf(ctx, n)}: "${n.getText().slice(0, 50)}" — an inert handler calls and awaits nothing`);
  }

  const { gate, limits, ungated, unlimited, calls } = entry.safety;
  const local = (id: Id) => (id.startsWith("#") ? `${ctx.module}${id}` : id);
  const allowed = new Set(ungated.map(local));
  const a = analyse(ctx, fn, new Map([gate, ...limits].map((g) => [g.id, g])), false);
  const failuresOf = (g: Guard) => a.failures.filter((f) => f.startsWith(g.label));
  const out: string[] = [];

  const keyGates = a.gates.filter((g) => g.guard.id === gate.id);
  if (keyGates.length === 0) out.push(...failuresOf(gate), `${gate.label} never decides whether the handler goes on`);

  // A limit that refuses only around something else (if (limit.ok) return …)
  // refuses nobody the work cares about: what the key protects must wait for
  // the limit as well. Past an if or a loop around it, as the real routes are.
  const unlimitedUsed = new Set<Id>();
  let everyLimitRefuses = true;
  for (const limit of limits) {
    const limitGates = a.gates.filter((g) => g.guard.id === limit.id);
    if (limitGates.length === 0) {
      out.push(...failuresOf(limit), `${limit.label} never refuses anyone`);
      everyLimitRefuses = false;
      continue;
    }
    const cover = limitGates.map((g) => ({ ...g, ranges: g.pastBranches }));
    const refused = limitGates.map((g) => ({ ...g, ranges: g.refusedIn }));
    for (const c of a.calls) {
      if (c.kind !== "work" || !inside(keyGates, c.node) || inside(cover, c.node)) continue;
      // `unlimited` is for recording the refusal, so only inside it: not in a loop before the limit.
      if (unlimited.includes(c.id)) unlimitedUsed.add(c.id);
      if (!unlimited.includes(c.id) || !inside(refused, c.node)) out.push(`line ${c.line}: ${c.id} runs before ${limit.label} has passed`);
    }
  }
  // With no key check or a limit that never refuses, that is the finding; a stale allowance would only be noise.
  if (keyGates.length > 0 && everyLimitRefuses) {
    for (const id of unlimited.filter((u) => !unlimitedUsed.has(u))) {
      out.push(`${id} no longer runs without a rate limit's yes; take it out of unlimited`);
    }
  }

  // Work before the key or token passes: only what the entry allows, and what its local helpers call.
  const early = a.calls.filter((c) => c.kind === "work" && !inside(keyGates, c.node));
  for (const c of early) {
    if (!allowed.has(c.id)) out.push(`line ${c.line}: ${c.id} runs before ${gate.label} has passed`);
  }
  const usedByHelpers = new Set<Id>();
  for (const id of allowed) {
    if (!id.startsWith(`${ctx.module}#`)) continue;
    const helper = resolveSymbolByName(ctx, id.slice(ctx.module.length + 1));
    if ("problem" in helper) {
      out.push(helper.problem);
      continue;
    }
    for (const c of analyse(helper.ctx, helper.fn, new Map()).ungated) {
      usedByHelpers.add(c.id);
      if (!allowed.has(c.id)) out.push(`line ${c.line}: ${id}, allowed before ${gate.label}, calls ${c.id}`);
    }
  }
  // A stale allowance would let the next thing with that name in unchecked.
  for (const id of allowed) {
    if (!early.some((c) => c.id === id) && !usedByHelpers.has(id)) {
      out.push(`${id} no longer runs before ${gate.label}; take it out of ungated`);
    }
  }

  // Called by the handler itself, not by a function it defines and may never run.
  const own = new Set(a.calls.filter((c) => enclosingFunction(c.node) === fn).map((c) => c.id));
  for (const id of calls.map(local)) {
    if (!own.has(id)) out.push(`never calls ${id}`);
  }
  return out;
}

/** A function declared at the top of this file, by name. */
function resolveSymbolByName(ctx: FileCtx, name: string): Resolved {
  for (const stmt of ctx.sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) return { ctx, fn: stmt };
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        const value = decl.initializer ? strip(decl.initializer) : null;
        if (ts.isIdentifier(decl.name) && decl.name.text === name && value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) {
          return { ctx, fn: value };
        }
      }
    }
  }
  return { problem: `${ctx.path}: no function called ${name} at the top of the file` };
}

// ── The repository ───────────────────────────────────────────────

const repo = createProject((path) => {
  const full = join(ROOT, path);
  return existsSync(full) ? readFileSync(full, "utf8") : undefined;
});

const ROUTES = discoverRoutes("app/api");
const HANDLERS = ROUTES.flatMap((route) => handlersIn(repo, route));

/** Base guards, plus each delegate once its own body is proven. */
const ACCEPTED = new Map<Id, Guard>(GUARDS.map((g) => [g.id, g]));
const DELEGATE_ROWS = DELEGATES.map((delegate) => {
  const problems = verifyDelegate(repo, delegate, ACCEPTED);
  if (problems.length === 0) {
    ACCEPTED.set(delegate.id, { id: delegate.id, label: delegate.label, refuses: "throws", awaited: true });
  }
  return { ...delegate, problems };
});

const isPublic = (h: Handler) => PUBLIC.some((p) => p.route === h.route && p.method === h.method);
const url = (route: string) => `/${posix.dirname(route).replace(/^app\//, "")}`;

const AUTHED_ROWS = HANDLERS.filter((h) => !isPublic(h)).map((h) => {
  const a = "problem" in h ? null : analyse(h.ctx, h.fn, ACCEPTED);
  const via = [...new Set(a?.gates.map((g) => g.guard.label))].join(" + ") || "nothing";
  return { label: `${h.method} ${url(h.route)}, via ${via}`, problems: a ? holes(a) : holesOf(h, ACCEPTED) };
});

describe("every API handler authenticates its caller before doing any work", () => {
  it("finds every route file under app/api, and the handlers in them", () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(ROUTE_FILES_TODAY);
    expect(HANDLERS.length).toBeGreaterThanOrEqual(HANDLERS_TODAY);
    expect(AUTHED_ROWS.length + PUBLIC.length).toBe(HANDLERS.length);
    // A route file in which nothing was found is a discovery miss, not a file with nothing to check.
    expect(ROUTES.filter((route) => !HANDLERS.some((h) => h.route === route))).toEqual([]);
  });

  // Loops rather than it.each, whose names cut off the guard each one is proven by.
  for (const { label, problems } of AUTHED_ROWS) {
    it(label, () => {
      expect(problems).toEqual([]);
    });
  }

  for (const entry of PUBLIC) {
    it(`public by design: ${entry.method} ${url(entry.route)}, because ${entry.why}`, () => {
      expect(publicHoles(repo, entry, HANDLERS)).toEqual([]);
    });
  }
});

describe("the guards it accepts are real", () => {
  for (const { label, via, problems } of DELEGATE_ROWS) {
    it(`${label} refuses without a session, through ${via}`, () => {
      expect(problems).toEqual([]);
    });
  }

  it("every guard and pre-auth helper named here is exported where it says", () => {
    const named = [
      ...GUARDS.map((g) => g.id),
      ...PUBLIC.flatMap((p) =>
        p.safety.kind === "gated"
          ? [p.safety.gate.id, ...p.safety.limits.map((g) => g.id), ...p.safety.calls, ...p.safety.ungated, ...p.safety.unlimited]
          : [],
      ),
      ...PRE_AUTH.keys(),
    ].filter((id) => id.startsWith("lib/"));
    const ids = [...new Set(named.map((id) => (id === STRIPE_CONSTRUCT_EVENT ? "lib/stripe#stripeClient" : id)))];
    expect(ids.length).toBeGreaterThan(5);
    const missing = ids.filter((id) => {
      const [module, name] = id.split("#");
      const file = repo.fileFor(module);
      return !file || !exportsOf(repo, file, 0).some((e) => e.name === name);
    });
    expect(missing).toEqual([]);
  });
});

// ── The detector itself ──────────────────────────────────────────

/** Problems per method, for a route made of `source` plus any other files it re-exports from. */
function check(source: string, others: Record<string, string> = {}): Record<string, string[]> {
  const files = new Map(Object.entries({ "app/api/fixture/route.ts": source, ...others }));
  const project = createProject((path) => files.get(path));
  const found = handlersIn(project, "app/api/fixture/route.ts");
  return Object.fromEntries(found.map((h) => [h.method, holesOf(h, ACCEPTED)]));
}

const IMPORTS = `
import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { getTicket, deleteWorkspace } from "@/lib/data";
import { activeWorkspace, requireAdmin } from "@/lib/viewer";
`;

describe("the detector", () => {
  it("clears a handler that tests auth() before its work", () => {
    const result = check(`${IMPORTS}
      export async function GET() {
        const { userId } = await auth();
        if (!userId) return json({ error: "Unauthorized" }, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(result).toEqual({ GET: [] });
  });

  it("does not count a comment, a string or an import as a call", () => {
    const { GET } = check(`${IMPORTS}
      export async function GET() {
        // const { userId } = await auth(); if (!userId) return json({});
        const note = "await auth() happens elsewhere";
        return json({ note, ticket: await getTicket(1) });
      }`);
    expect(GET[0]).toMatch(/^calls no guard/);
    expect(GET).toContain("line 10: lib/data#getTicket runs before any guard has passed");
  });

  it("does not count an auth() whose answer nothing tests", () => {
    const { GET } = check(`${IMPORTS}
      export async function GET() {
        await auth();
        return json(await getTicket(1));
      }`);
    expect(GET).toEqual([
      "auth() at line 8: its userId is neither kept nor tested",
      "line 9: lib/data#getTicket runs before any guard has passed",
    ]);
  });

  it("does not count a test of the wrong thing: auth() always returns an object", () => {
    const { GET } = check(`${IMPORTS}
      export async function GET() {
        const session = await auth();
        if (!session) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(GET[0]).toBe("auth() at line 8: its userId is never tested before the handler goes on");
  });

  it("names the work that runs before the guard, with its line", () => {
    const { POST } = check(`${IMPORTS}
      export async function POST() {
        const ticket = await getTicket(1);
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json(ticket);
      }`);
    expect(POST).toEqual(["line 8: lib/data#getTicket runs before any guard has passed"]);
  });

  it("follows an aliased import, and ignores a local function that shadows the real one", () => {
    const result = check(`${IMPORTS}
      import { auth as session } from "@clerk/nextjs/server";
      export async function GET() {
        const { userId } = await session();
        if (!userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function POST() {
        const auth = async () => ({ userId: "anyone" });
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(result.GET).toEqual([]);
    expect(result.POST).toContain("line 15: app/api/fixture/route#auth runs before any guard has passed");
    expect(result.POST).toContain("line 17: lib/data#getTicket runs before any guard has passed");
  });

  it("does not count a test that lets a signed-out caller through", () => {
    const { GET } = check(`${IMPORTS}
      export async function GET() {
        const { userId } = await auth();
        if (!userId && process.env.NODE_ENV === "production") return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(GET).toContain("line 10: lib/data#getTicket runs before any guard has passed");
  });

  it("guards only the block of a positive test", () => {
    const { POST } = check(`${IMPORTS}
      export async function POST() {
        const { userId } = await auth();
        if (userId) {
          await getTicket(1);
        }
        await deleteWorkspace(1);
        return json({ ok: true });
      }`);
    expect(POST).toEqual(["line 12: lib/data#deleteWorkspace runs before any guard has passed"]);
  });

  it("does not let a try that swallows a delegate's throw protect what follows", () => {
    const result = check(`${IMPORTS}
      export async function POST() {
        try {
          await requireAdmin();
        } catch {
          console.error("not an admin");
        }
        await deleteWorkspace(1);
        return json({ ok: true });
      }
      export async function DELETE() {
        try {
          await requireAdmin();
        } catch {
          return json({}, { status: 403 });
        }
        await deleteWorkspace(1);
        return json({ ok: true });
      }
      export async function PATCH() {
        const workspace = await activeWorkspace().catch(() => null);
        return json(await getTicket(workspace ? 1 : 2));
      }
      export async function PUT() {
        activeWorkspace();
        await deleteWorkspace(1);
        return json({ ok: true });
      }`);
    expect(result.POST).toEqual(["line 13: lib/data#deleteWorkspace runs before any guard has passed"]);
    expect(result.DELETE).toEqual([]);
    expect(result.PATCH[0]).toBe("activeWorkspace() at line 26 is not awaited as a statement of its own, so its throw can be caught or lost");
    expect(result.PUT).toEqual([
      "activeWorkspace() at line 30 is not awaited as a statement of its own, so its throw can be caught or lost",
      "line 31: lib/data#deleteWorkspace runs before any guard has passed",
    ]);
  });

  it("does not count a guard tested as a whole when only part of its answer says yes", () => {
    const result = check(`${IMPORTS}
      import { authorizeCronRequest } from "@/lib/campaign-cron";
      export async function GET(req: Request) {
        if (!authorizeCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET)) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function POST(req: Request) {
        if (!authorizeCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET).ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PUT() {
        if (!(await auth()).userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PATCH() {
        const userId = (await auth()).userId;
        if (!userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(result.GET).toEqual([
      "authorizeCronRequest() at line 9 is tested itself, but its ok is what says yes or no",
      "line 10: lib/data#getTicket runs before any guard has passed",
    ]);
    expect(result.POST).toEqual([]);
    expect(result.PUT).toEqual([]);
    expect(result.PATCH).toEqual([]);
  });

  it("does not keep a whole result object from the left of &&, where the right operand is what is kept", () => {
    const result = check(`${IMPORTS}
      import { authorizeCronRequest } from "@/lib/campaign-cron";
      import { verifySvixSignature } from "@/lib/svix";
      export async function GET(req: Request) {
        const cron = authorizeCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET) && { ok: true };
        if (!cron.ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function POST(req: Request) {
        const cron = !!process.env.CRON_SECRET && authorizeCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET);
        if (!cron.ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PUT(req: Request) {
        const ok = verifySvixSignature(await req.text(), req.headers, "secret") && req.headers.has("svix-id");
        if (!ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PATCH() {
        const userId = (await auth()).userId && process.env.NODE_ENV !== "test";
        if (!userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    // The cron result is an object, always truthy, so cron holds { ok: true }.
    expect(result.GET).toEqual([
      "authorizeCronRequest() at line 10: its ok is neither kept nor tested",
      "line 12: lib/data#getTicket runs before any guard has passed",
    ]);
    // A prerequisite on the left, the guard's result on the right: false.ok refuses.
    expect(result.POST).toEqual([]);
    // A yes-or-no answer on the left: truthy only when the guard said yes.
    expect(result.PUT).toEqual([]);
    expect(result.PATCH).toEqual([]);
  });

  it("accepts !a && !b only when both are proofs", () => {
    const head = `${IMPORTS}
      import { verifySvixSignature } from "@/lib/svix";
      import { tokensEqual } from "@/lib/tokens";`;
    const inbound = (shared: string) => `
        const raw = await req.text();
        const provided = req.headers.get("x-webhook-secret");
        const sharedOk = provided !== null${shared};
        const svixOk = verifySvixSignature(raw, req.headers, "secret");
        if (!sharedOk && !svixOk) return json({}, { status: 401 });
        return json(await getTicket(1));`;
    const result = check(`${head}
      export async function POST(req: Request) { ${inbound(` && tokensEqual(provided, "secret")`)} }
      export async function PUT(req: Request) { ${inbound("")} }
      export async function PATCH(req: Request) {
        const { userId } = await auth();
        if (!userId && !req.headers.get("x-internal")) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(result.POST).toEqual([]);
    // Without tokensEqual, sharedOk is not a proof, so !sharedOk && !svixOk lets anyone with the header in.
    expect(result.PUT).toEqual([
      "verifySvixSignature() at line 20: its result is never tested before the handler goes on",
      "line 22: lib/data#getTicket runs before any guard has passed",
    ]);
    expect(result.PATCH).toEqual([
      "auth() at line 24: its userId is never tested before the handler goes on",
      "line 26: lib/data#getTicket runs before any guard has passed",
    ]);
  });

  it("keeps a ?: only when both branches read the same part of the guard's answer", () => {
    const result = check(`${IMPORTS}
      import { authorizeCronRequest } from "@/lib/campaign-cron";
      export async function GET(req: Request) {
        const userId = req.headers.has("x-skip") ? (await auth()).userId : await auth();
        if (!userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function POST(req: Request) {
        const header = req.headers.get("authorization");
        const ok = req.headers.has("x") ? authorizeCronRequest(header, "s").ok : authorizeCronRequest(header, "s");
        if (!ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PUT(req: Request) {
        const userId = req.headers.has("x") ? (await auth()).userId : (await auth()).userId;
        if (!userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    // With the header, userId holds the whole session object, which is always truthy.
    expect(result.GET).toEqual([
      "auth() at line 9: its userId is neither kept nor tested",
      "auth() at line 9: its userId is neither kept nor tested",
      "line 11: lib/data#getTicket runs before any guard has passed",
    ]);
    expect(result.POST).toEqual([
      "authorizeCronRequest() at line 15: its ok is neither kept nor tested",
      "authorizeCronRequest() at line 15: its ok is neither kept nor tested",
      "line 17: lib/data#getTicket runs before any guard has passed",
    ]);
    // Both branches read userId: a yes-or-no either way.
    expect(result.PUT).toEqual([]);
    const limitChoice = `
      const target = await resolveIngestKey(id);
      if (!target) {
        await recordInvalidKey(id, null);
        return json({}, { status: 401 });
      }
      const ok = id.length > 8 ? (await rateLimitDurable("a")).ok : await rateLimitDurable("b");
      if (!ok) {
        await recordIngestionFailure({ reason: "rate_limited" });
        return json({}, { status: 429 });
      }
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(limitChoice))).toContain("rateLimitDurable() never refuses anyone");
  });

  it("reads an alternative in place only as its guard's own answer", () => {
    const result = check(`${IMPORTS}
      import { authorizeCronRequest } from "@/lib/campaign-cron";
      export async function POST(req: Request) {
        const { userId } = await auth();
        if (!userId && !authorizeCronRequest(req.headers.get("authorization"), "s")) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PUT() {
        const { userId } = await auth();
        if (!userId && !(await auth())) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PATCH() {
        const { userId } = await auth();
        if (!userId && !(await auth()).userId) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    // The cron result and the session are objects: always truthy, so neither test refuses anyone.
    expect(result.POST).toContain("line 11: lib/data#getTicket runs before any guard has passed");
    expect(result.PUT).toContain("line 16: lib/data#getTicket runs before any guard has passed");
    expect(result.PATCH).toEqual([]);
  });

  it("takes as a second proof only an answer that was certainly kept, and awaited", () => {
    // A var can be kept in a block that never ran, so ok may still be true.
    const { GET } = check(`${IMPORTS}
      import { verifySvixSignature } from "@/lib/svix";
      export async function GET(req: Request) {
        const { userId } = await auth();
        var ok = true;
        if (req.headers.has("never")) { var ok = verifySvixSignature(await req.text(), req.headers, "s"); }
        if (!userId && !ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(GET).toContain("line 13: lib/data#getTicket runs before any guard has passed");
    // No async yes-or-no guard exists today, so a stand-in: unawaited, it is a Promise and !ok refuses nobody.
    const isAllowed: Guard = { id: "lib/allow#isAllowed", label: "isAllowed()", refuses: "returns", awaited: true };
    const source = `${IMPORTS}
      import { isAllowed } from "@/lib/allow";
      export async function GET() {
        const { userId } = await auth();
        const ok = isAllowed();
        if (!userId && !ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function POST() {
        const { userId } = await auth();
        if (!userId && !isAllowed()) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PUT() {
        const { userId } = await auth();
        const ok = await isAllowed();
        if (!userId && !ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`;
    const project = createProject((path) => (path === "app/api/fixture/route.ts" ? source : undefined));
    const guards = new Map([...ACCEPTED, [isAllowed.id, isAllowed]]);
    const verdicts = Object.fromEntries(handlersIn(project, "app/api/fixture/route.ts").map((h) => [h.method, holesOf(h, guards)]));
    expect(verdicts.GET).toContain("line 12: lib/data#getTicket runs before any guard has passed");
    expect(verdicts.POST).toContain("line 17: lib/data#getTicket runs before any guard has passed");
    expect(verdicts.PUT).toEqual([]);
  });

  it("takes a session's userId as the proof in !a && !b, never the session object", () => {
    const result = check(`${IMPORTS}
      import { verifySvixSignature } from "@/lib/svix";
      export async function GET() {
        const session = await auth();
        if (!session.userId && !session) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function POST() {
        const { userId } = await auth();
        const session = await auth();
        if (!userId && !session) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PUT() {
        const { userId } = await auth();
        if (!userId && !auth()) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PATCH(req: Request) {
        const { userId } = await auth();
        if (!userId && !verifySvixSignature(await req.text(), req.headers, "secret")) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    // auth() always returns an object, so !session is always false and neither test refuses anyone.
    expect(result.GET).toEqual([
      "auth() at line 9: its userId is never tested before the handler goes on",
      "line 11: lib/data#getTicket runs before any guard has passed",
    ]);
    expect(result.POST).toEqual([
      "auth() at line 14: its userId is never tested before the handler goes on",
      "auth() at line 15: its userId is never tested before the handler goes on",
      "line 17: lib/data#getTicket runs before any guard has passed",
    ]);
    expect(result.PUT).toEqual([
      "auth() at line 20: its userId is never tested before the handler goes on",
      "auth() at line 21 is not awaited, so its answer is a Promise, which is always truthy",
      "line 22: lib/data#getTicket runs before any guard has passed",
    ]);
    // Two yes-or-no answers, either of which proves the caller.
    expect(result.PATCH).toEqual([]);
  });

  it("counts a dynamic import and a tagged template as work", () => {
    const { GET } = check(
      [
        IMPORTS,
        'import { neon } from "@neondatabase/serverless";',
        'const sql = neon(process.env.DATABASE_URL ?? "");',
        "export async function GET() {",
        '  const { deleteWorkspace: wipe } = await import("@/lib/data");',
        "  await wipe(1);",
        "  await sql`DELETE FROM tickets`;",
        "  const { userId } = await auth();",
        "  if (!userId) return json({}, { status: 401 });",
        "  return json({ ok: true });",
        "}",
      ].join("\n"),
    );
    expect(GET).toEqual([
      "line 10: lib/data#import() runs before any guard has passed",
      "line 11: lib/data#import() runs before any guard has passed",
      "line 12: app/api/fixture/route#sql runs before any guard has passed",
    ]);
  });

  it("follows a call through a local object, an array or a choice of callee", () => {
    const result = check(`${IMPORTS}
      import { authorizeCronRequest } from "@/lib/campaign-cron";
      export async function GET(req: Request) {
        const ops = { wipe: deleteWorkspace };
        await ops.wipe(1);
        const fns = [getTicket];
        await fns[0](1);
        const named = { deleteWorkspace };
        await named.deleteWorkspace(2);
        await (req.headers.has("x") ? deleteWorkspace : getTicket)(3);
        const pick = req.headers.has("y") ? getTicket : deleteWorkspace;
        await pick(4);
        const buckets = [["ingest", undefined]];
        buckets.push(["ip", undefined]);
        const label = ["a", "b"].join(" ").trim();
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ label, buckets });
      }
      export async function POST(req: Request) {
        const check = req.headers.has("x") ? authorizeCronRequest : () => ({ ok: true });
        const cron = check(req.headers.get("authorization"), process.env.CRON_SECRET);
        if (!cron.ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    expect(result.GET).toEqual([
      "line 10: lib/data#deleteWorkspace runs before any guard has passed",
      "line 12: lib/data#getTicket runs before any guard has passed",
      "line 14: lib/data#deleteWorkspace runs before any guard has passed",
      // A choice is named by every value it may call.
      "line 15: lib/data#deleteWorkspace | lib/data#getTicket runs before any guard has passed",
      "line 17: lib/data#getTicket | lib/data#deleteWorkspace runs before any guard has passed",
    ]);
    // A guard that is only one of the values a name may hold is not the guard.
    expect(result.POST).toEqual([
      expect.stringMatching(/^calls no guard/),
      "line 27: lib/campaign-cron#authorizeCronRequest runs before any guard has passed",
      "line 29: lib/data#getTicket runs before any guard has passed",
    ]);
  });

  it("does not trust a name that is assigned again after it is declared", () => {
    const result = check(`${IMPORTS}
      import { authorizeCronRequest } from "@/lib/campaign-cron";
      import { verifySvixSignature } from "@/lib/svix";
      export async function GET(req: Request) {
        let verify = authorizeCronRequest;
        if (process.env.SKIP_CRON_AUTH) verify = () => ({ ok: true });
        const cron = verify(req.headers.get("authorization"), process.env.CRON_SECRET);
        if (!cron.ok) return json({}, { status: 401 });
        return json(await deleteWorkspace(1));
      }
      export async function POST() {
        let wipe;
        wipe = deleteWorkspace;
        await wipe(1);
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ ok: true });
      }
      export async function PUT(req: Request) {
        let ok = verifySvixSignature(await req.text(), req.headers, "s");
        ok = true;
        if (!ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }
      export async function PATCH(req: Request) {
        const { userId } = await auth();
        let ok = verifySvixSignature(await req.text(), req.headers, "s");
        ok ||= true;
        if (!userId && !ok) return json({}, { status: 401 });
        return json(await getTicket(1));
      }`);
    // An env-gated stub: verify may not be the cron check at all.
    expect(result.GET).toContain("line 12: lib/campaign-cron#authorizeCronRequest runs before any guard has passed");
    expect(result.GET).toContain("line 14: lib/data#deleteWorkspace runs before any guard has passed");
    expect(result.POST).toEqual(["line 19: lib/data#deleteWorkspace runs before any guard has passed"]);
    // A kept answer overwritten before its test, alone or as the second proof.
    expect(result.PUT).toEqual([
      "verifySvixSignature() at line 25: the name keeping its result is assigned again, so its test may not read the answer",
      "line 28: lib/data#getTicket runs before any guard has passed",
    ]);
    expect(result.PATCH).toEqual([
      "auth() at line 31: its userId is never tested before the handler goes on",
      "verifySvixSignature() at line 32: the name keeping its result is assigned again, so its test may not read the answer",
      "line 35: lib/data#getTicket runs before any guard has passed",
    ]);
  });

  it("follows a function given by a logical assignment or a default parameter", () => {
    const result = check(`${IMPORTS}
      export async function GET() {
        let wipe: typeof deleteWorkspace | undefined;
        await (wipe ??= deleteWorkspace)(1);
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ ok: true });
      }
      export async function POST(req: Request, ctx: unknown, wipe = deleteWorkspace) {
        await wipe(1);
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ ok: true });
      }`);
    expect(result.GET).toEqual(["line 9: lib/data#deleteWorkspace runs before any guard has passed"]);
    expect(result.POST).toEqual(["line 15: lib/data#deleteWorkspace runs before any guard has passed"]);
  });

  it("follows a for-of loop variable to what it iterates", () => {
    const result = check(`${IMPORTS}
      export async function GET(req: Request) {
        for (const wipe of [deleteWorkspace]) await wipe(1);
        for (const [name, bucket] of [["ip", undefined]]) req.headers.get(name.trim() + String(bucket));
        for (const key in { a: deleteWorkspace }) req.headers.get(key);
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ ok: true });
      }`);
    expect(result.GET).toEqual(["line 8: lib/data#deleteWorkspace runs before any guard has passed"]);
  });

  it("counts a value it gives up following as work, not as data", () => {
    const aliases = Array.from({ length: 12 }, (_, i) => `const a${i + 1} = a${i};`).join(" ");
    const result = check(`${IMPORTS}
      export async function GET() {
        const a0 = deleteWorkspace; ${aliases}
        await a12(1);
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ ok: true });
      }`);
    expect(result.GET).toEqual([`line 9: ${TOO_DEEP} runs before any guard has passed`]);
  });

  it("treats a Stripe client as harmless only until a method on it is called", () => {
    const { POST } = check(`
      import { stripeClient } from "@/lib/stripe";
      import { json } from "@/lib/http";
      export async function POST(req: Request) {
        const stripe = stripeClient();
        const raw = await req.text();
        await stripe.customers.list();
        let event;
        try {
          event = stripe.webhooks.constructEvent(raw, "sig", "secret");
        } catch {
          return new Response("Bad signature", { status: 400 });
        }
        return json({ type: event.type });
      }`);
    expect(POST).toEqual(["line 7: lib/stripe#stripeClient runs before any guard has passed"]);
    // A client that is only sometimes Stripe's: its constructEvent is not the signature check.
    const chosen = check(`
      import { stripeClient } from "@/lib/stripe";
      import { json } from "@/lib/http";
      export async function POST(req: Request) {
        const stripe = req.headers.has("x") ? stripeClient() : { webhooks: { constructEvent: () => ({ type: "x" }) } };
        const raw = await req.text();
        let event;
        try {
          event = stripe.webhooks.constructEvent(raw, "sig", "secret");
        } catch {
          return new Response("Bad signature", { status: 400 });
        }
        return json({ type: event.type });
      }`);
    expect(chosen.POST[0]).toMatch(/^calls no guard/);
  });

  it("finds a handler however it is exported, and refuses one it cannot see inside", () => {
    const guarded = `
      const { userId } = await auth();
      if (!userId) return json({}, { status: 401 });
      return json(await getTicket(1));`;
    const result = check(
      `${IMPORTS}
      import { withAuth } from "@/lib/wrappers";
      export const GET = async () => { ${guarded} };
      async function handler() { return json(await getTicket(1)); }
      export { handler as POST };
      export { PATCH } from "./other";
      export * from "../shared/route";
      export const PUT = withAuth(handler);
      export const { HEAD } = withAuth({ HEAD: handler });
      export const dynamic = "force-dynamic";`,
      {
        "app/api/fixture/other.ts": `${IMPORTS} export async function PATCH() { ${guarded} }`,
        "app/api/shared/route.ts": `${IMPORTS} export async function DELETE() { return json(await getTicket(1)); }`,
      },
    );
    expect(Object.keys(result).sort()).toEqual(["DELETE", "GET", "HEAD", "PATCH", "POST", "PUT"]);
    expect(result.GET).toEqual([]);
    expect(result.PATCH).toEqual([]);
    expect(result.POST[0]).toMatch(/^calls no guard/);
    expect(result.DELETE[0]).toMatch(/^calls no guard/);
    expect(result.PUT[0]).toMatch(/built by "withAuth\(handler\)", which this test cannot see inside/);
    expect(result.HEAD[0]).toMatch(/HEAD is exported by destructuring/);
  });

  it("proves a delegate throws, and refuses one that can answer with no session", () => {
    const viewer = (refusal: string) => `
      import { cache } from "react";
      import { auth } from "@clerk/nextjs/server";
      import { findAdmin } from "./admin";
      async function _resolveViewer() {
        const { userId } = await auth();
        if (!userId) {
          ${refusal}
        }
        return { isAdmin: false, admin: await findAdmin(userId) };
      }
      export const resolveViewer = cache(_resolveViewer);`;
    const verify = (refusal: string) =>
      verifyDelegate(createProject((path) => (path === "lib/viewer.ts" ? viewer(refusal) : undefined)), DELEGATES[0], new Map(GUARDS.map((g) => [g.id, g])));
    expect(DELEGATES[0].id).toBe("lib/viewer#resolveViewer");
    expect(verify(`throw new Error("Not authenticated");`)).toEqual([]);
    expect(verify(`return { isAdmin: false };`)).toEqual([
      "does not throw through @clerk/nextjs/server#auth when there is no session, so a handler relying on it would run signed out",
    ]);
    expect(verify(`if (process.env.DEV_VIEWER) return { isAdmin: true }; throw new Error("Not authenticated");`)).toEqual([
      "line 8 returns outside what @clerk/nextjs/server#auth guards",
    ]);
  });

  it("refuses a delegate that can finish without its check having passed", () => {
    const viewer = (body: string) => `
      import { cache } from "react";
      import { auth } from "@clerk/nextjs/server";
      import { findAdmin } from "./admin";
      async function _resolveViewer() {
        ${body}
      }
      export const resolveViewer = cache(_resolveViewer);`;
    const verify = (body: string) =>
      verifyDelegate(createProject((path) => (path === "lib/viewer.ts" ? viewer(body) : undefined)), DELEGATES[0], new Map(GUARDS.map((g) => [g.id, g])));
    const checked = `
        const { userId } = await auth();
        if (!userId) throw new Error("Not authenticated");
        return { isAdmin: false, admin: await findAdmin(userId) };`;
    const fallsThrough =
      "can finish without @clerk/nextjs/server#auth having passed, so a handler awaiting it would carry on signed out";
    // Caught, logged and carried on from: it resolves to undefined with no session.
    expect(verify(`try { ${checked} } catch (err) { console.error("[viewer]", err); }`)).toEqual([fallsThrough]);
    // A branch around the check falls off the end the same way.
    expect(verify(`if (process.env.SKIP_AUTH) { console.warn("[viewer] skipped"); } else { ${checked} }`)).toEqual([fallsThrough]);
    // A catch that throws again, and a finally that only tidies up, still refuse.
    expect(verify(`try { ${checked} } catch (err) { console.error("[viewer]", err); throw err; }`)).toEqual([]);
    expect(verify(`try { ${checked} } finally { console.info("[viewer] done"); }`)).toEqual([]);
  });

  /** A PUBLIC entry's verdict on a stand-in for its route file. */
  function checkPublic(route: string, method: string, source: string): string[] {
    const entry = PUBLIC.find((p) => p.route === route && p.method === method);
    expect(entry, `${method} ${route} is not in PUBLIC`).toBeDefined();
    const project = createProject((path) => (path === route ? source : undefined));
    return entry ? publicHoles(project, entry, handlersIn(project, route)) : [];
  }

  const CONTACT = "app/api/tickets/[id]/route.ts";
  const contact = (body: string) => `
    import { json } from "@/lib/http";
    import { rateLimitDurable } from "@/lib/rate-limit-store";
    import { recordIngestionFailure, recordInvalidKey } from "@/lib/ingestion-log";
    import { resolveIngestKey } from "@/lib/forms";
    import { createTicket } from "@/lib/data";
    export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
      const { id } = await ctx.params;
      ${body}
      return json({ ok: true });
    }
    export async function OPTIONS() {
      return new Response(null, { status: 204 });
    }`;
  const keyCheck = `
      const target = await resolveIngestKey(id);
      if (!target) {
        await recordInvalidKey(id, null);
        return json({}, { status: 401 });
      }`;
  // As the real route does, the refusal is recorded before it is answered.
  const limit = `
      const limit = await rateLimitDurable("ingest");
      if (!limit.ok) {
        await recordIngestionFailure({ reason: "rate_limited" });
        return json({}, { status: 429 });
      }`;

  it("clears a public entry that checks its key and its rate limit first", () => {
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${limit} await createTicket({ id });`))).toEqual([]);
    expect(checkPublic(CONTACT, "OPTIONS", contact(`${keyCheck} ${limit}`))).toEqual([]);
  });

  it("refuses a public entry that works before its key check, or never obeys its rate limit", () => {
    expect(checkPublic(CONTACT, "POST", contact(`await createTicket({ id }); ${keyCheck} ${limit}`))).toEqual([
      "line 9: lib/data#createTicket runs before resolveIngestKey() has passed",
    ]);
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} await rateLimitDurable("ingest");`))).toContain(
      "rateLimitDurable() never refuses anyone",
    );
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} const later = async () => { ${limit} };`))).toContain(
      "rateLimitDurable() never refuses anyone",
    );
  });

  it("refuses a public entry whose key and rate limit refuse only together", () => {
    // Either proof is enough for inbound mail; a key and a rate limit are not alternatives.
    const either = `
      const target = await resolveIngestKey(id);
      const limit = await rateLimitDurable("ingest");
      if (!target && !limit.ok) {
        await recordInvalidKey(id, null);
        return json({}, { status: 401 });
      }
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(either))).toEqual([
      "resolveIngestKey() at line 10: its result is never tested before the handler goes on",
      "resolveIngestKey() never decides whether the handler goes on",
      "rateLimitDurable() at line 11: its ok is never tested before the handler goes on",
      "rateLimitDurable() never refuses anyone",
      "line 16: lib/data#createTicket runs before resolveIngestKey() has passed",
    ]);
  });

  it("refuses a public entry whose work does not wait for its rate limit", () => {
    // Returns while the limit says yes, and reaches the writer only once it says no.
    const inverted = `
      const limit = await rateLimitDurable("ingest");
      if (limit.ok) return json({ ok: true });
      await recordIngestionFailure({ reason: "rate_limited" });
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${inverted}`))).toEqual([
      "line 17: lib/ingestion-log#recordIngestionFailure runs before rateLimitDurable() has passed",
      "line 18: lib/data#createTicket runs before rateLimitDurable() has passed",
    ]);
    // Recording the refusal is allowed there; the work is not.
    const insideRefusal = `
      const limit = await rateLimitDurable("ingest");
      if (!limit.ok) {
        await recordIngestionFailure({ reason: "rate_limited" });
        await createTicket({ id });
        return json({}, { status: 429 });
      }`;
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${insideRefusal}`))).toEqual([
      "line 18: lib/data#createTicket runs before rateLimitDurable() has passed",
    ]);
    // The real routes' form: one check per bucket in a loop, the work after it.
    const perBucket = `
      for (const bucket of ["ingest", "ingest:ip"]) {
        ${limit.replace('"ingest"', "bucket")}
      }
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${perBucket}`))).toEqual([]);
  });

  it("does not count a refusal that can continue or break out of its loop", () => {
    const loop = (refusal: string) => `
      for (const bucket of ["ingest", "ingest:ip"]) {
        const limit = await rateLimitDurable(bucket);
        if (!limit.ok) {
          ${refusal}
          await recordIngestionFailure({ reason: "rate_limited" });
          return json({}, { status: 429 });
        }
      }
      await createTicket({ id });`;
    const skipped = ["rateLimitDurable() at line 16: its ok is never tested before the handler goes on", "rateLimitDurable() never refuses anyone"];
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${loop(`if (id.length > 8) continue;`)}`))).toEqual(skipped);
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${loop(`if (id.length > 8) break;`)}`))).toEqual(skipped);
    // A break aimed at a switch of its own is not a way out.
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${loop(`switch (id) { case "a": break; }`)}`))).toEqual([]);
    // A finally that continues overrides the refusal's return.
    const inFinally = `
      for (const bucket of ["ingest", "ingest:ip"]) {
        try {
          const limit = await rateLimitDurable(bucket);
          if (!limit.ok) {
            await recordIngestionFailure({ reason: "rate_limited" });
            return json({}, { status: 429 });
          }
        } finally {
          if (id.length > 8) continue;
        }
      }
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${inFinally}`))).toEqual([
      "line 26: lib/data#createTicket runs before rateLimitDurable() has passed",
    ]);
  });

  it("reads an if/else that leaves either way, and a limit that wraps its work", () => {
    const eitherWay = `
      const target = await resolveIngestKey(id);
      if (!target) {
        const limit = await rateLimitDurable("guess");
        if (!limit.ok) return json({}, { status: 429 });
        await recordInvalidKey(id, null);
        if (id.length > 8) return json({}, { status: 401 });
        else return json({}, { status: 404 });
      }
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(eitherWay))).toContain("line 18: lib/data#createTicket runs before rateLimitDurable() has passed");
    const wraps = `
      const limit = await rateLimitDurable("ingest");
      if (limit.ok) {
        await createTicket({ id });
      }`;
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${wraps}`))).toEqual([
      "lib/ingestion-log#recordIngestionFailure no longer runs without a rate limit's yes; take it out of unlimited",
    ]);
  });

  it("allows recording a refusal only inside the rate limit's refusal", () => {
    const flood = `
      for (let i = 0; i < 1000; i++) await recordIngestionFailure({ reason: "rate_limited" });`;
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${flood} ${limit} await createTicket({ id });`))).toEqual([
      "line 15: lib/ingestion-log#recordIngestionFailure runs before rateLimitDurable() has passed",
    ]);
  });

  it("does not carry a rate limit's cover out of a branch that always leaves", () => {
    // Throttles key guessing, but a caller with a valid key never reaches the limit.
    const onlyWhenRefused = `
      const target = await resolveIngestKey(id);
      if (!target) {
        const limit = await rateLimitDurable("guess");
        if (!limit.ok) return json({}, { status: 429 });
        await recordInvalidKey(id, null);
        return json({}, { status: 401 });
      }
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(onlyWhenRefused))).toEqual([
      "line 17: lib/data#createTicket runs before rateLimitDurable() has passed",
      "lib/ingestion-log#recordIngestionFailure no longer runs without a rate limit's yes; take it out of unlimited",
    ]);
    // An if that can fall through is carried past, braced or not.
    const unbraced = `
      if (id) if (!(await rateLimitDurable("ingest")).ok) {
        await recordIngestionFailure({ reason: "rate_limited" });
        return json({}, { status: 429 });
      }
      await createTicket({ id });`;
    expect(checkPublic(CONTACT, "POST", contact(`${keyCheck} ${unbraced}`))).toEqual([]);
  });

  it("refuses an inert preflight that does something", () => {
    const busy = contact(`${keyCheck} ${limit}`).replace("return new Response(null", "await createTicket({}); return new Response(null");
    expect(checkPublic(CONTACT, "OPTIONS", busy)).toEqual([
      'line 23: "await createTicket({})" — an inert handler calls and awaits nothing',
      'line 23: "createTicket({})" — an inert handler calls and awaits nothing',
    ]);
  });

  it("does not count an async guard left unawaited, whose Promise is always truthy", () => {
    const refuse = `{
        await recordInvalidKey(id, null);
        return json({}, { status: 401 });
      }`;
    const kept = `
      const target = resolveIngestKey(id);
      if (!target) ${refuse}`;
    const inPlace = `
      if (!resolveIngestKey(id)) ${refuse}`;
    const oneBranch = `
      const target = id.length > 8 ? await resolveIngestKey(id) : resolveIngestKey(id.slice(1));
      if (!target) ${refuse}`;
    const verdict = (keyCheck: string) => checkPublic(CONTACT, "POST", contact(`${keyCheck} ${limit} await createTicket({ id });`));
    const unguarded = (line: number) => [
      "resolveIngestKey() never decides whether the handler goes on",
      `line ${line + 7}: lib/ingestion-log#recordIngestionFailure runs before resolveIngestKey() has passed`,
      `line ${line + 9}: lib/data#createTicket runs before resolveIngestKey() has passed`,
    ];
    expect(verdict(kept)).toEqual([
      "resolveIngestKey() at line 10 is not awaited, so its answer is a Promise, which is always truthy",
      ...unguarded(10),
    ]);
    expect(verdict(inPlace)).toEqual([
      "resolveIngestKey() at line 10 is not awaited, so its answer is a Promise, which is always truthy",
      ...unguarded(9),
    ]);
    expect(verdict(oneBranch)).toEqual([
      "resolveIngestKey() at line 10 is not awaited, so its answer is a Promise, which is always truthy",
      "resolveIngestKey() at line 10 is not awaited, so its answer is a Promise, which is always truthy",
      ...unguarded(10),
    ]);
  });

  it("follows every way an expression can choose its callee", () => {
    const result = check(`${IMPORTS}
      export async function GET(req: Request) {
        await (req.headers.get("x") || deleteWorkspace)(1);
        await (req.headers.get("x") ?? deleteWorkspace)(2);
        await (0, deleteWorkspace)(3);
        let f;
        await (f = deleteWorkspace)(4);
        await [...[deleteWorkspace]][0](5);
        await ({ ...{ wipe: deleteWorkspace } }).wipe(6);
        await [fetch][0]("https://example.com");
        await [deleteWorkspace, fetch][0](7);
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ ok: true });
      }`);
    expect(result.GET).toEqual([
      "line 8: lib/data#deleteWorkspace runs before any guard has passed",
      "line 9: lib/data#deleteWorkspace runs before any guard has passed",
      "line 10: lib/data#deleteWorkspace runs before any guard has passed",
      "line 12: lib/data#deleteWorkspace runs before any guard has passed",
      "line 13: lib/data#deleteWorkspace runs before any guard has passed",
      "line 14: lib/data#deleteWorkspace runs before any guard has passed",
      "line 15: global#fetch runs before any guard has passed",
      "line 16: lib/data#deleteWorkspace | global#fetch runs before any guard has passed",
    ]);
  });

  it("does not let an early allowance cover a choice that may call something else", () => {
    const choice = `
      const log = id.length > 8 ? recordInvalidKey : createTicket;
      await log(id, null);`;
    expect(checkPublic(CONTACT, "POST", contact(`${choice} ${keyCheck} ${limit} await createTicket({ id });`))).toEqual([
      "line 11: lib/ingestion-log#recordInvalidKey | lib/data#createTicket runs before resolveIngestKey() has passed",
    ]);
  });

  it("counts work in a default parameter value, which runs before the body", () => {
    const result = check(`${IMPORTS}
      export async function POST(req: Request, ctx: unknown, wiped = deleteWorkspace(1)) {
        const { userId } = await auth();
        if (!userId) return json({}, { status: 401 });
        return json({ wiped });
      }`);
    expect(result.POST).toEqual(["line 7: lib/data#deleteWorkspace runs before any guard has passed"]);
    const preflight = contact("").replace("export async function OPTIONS()", "export async function OPTIONS(req: Request, made = createTicket({}))");
    expect(checkPublic(CONTACT, "OPTIONS", preflight)).toEqual([
      'line 12: "createTicket({})" — an inert handler calls and awaits nothing',
    ]);
  });

  it("reads the local helpers a public entry may call early, and drops a stale allowance", () => {
    const CONFIRM = "app/api/subscribe-confirm/route.ts";
    const confirm = (readFieldsBody: string, early: string) => `
      import { clientIp } from "@/lib/http";
      import { rateLimitDurable } from "@/lib/rate-limit-store";
      import { APP_URL } from "@/lib/config";
      import { decodeConfirmToken } from "@/lib/subscribe";
      import { confirmSubscription, resolveSigningSecret } from "@/lib/subscribe-store";
      export async function POST(req: Request) {
        const fields = await readFields(req);
        const limit = await rateLimitDurable("confirm:" + clientIp(req));
        if (!limit.ok) return redirect("/s/confirm?e=1");
        ${early}
        const decoded = decodeConfirmToken(fields.t ?? "", "secret");
        if (!decoded.ok) return redirect("/s/confirm?e=1");
        await confirmSubscription(decoded.payload);
        return redirect("/s/done");
      }
      function redirect(path: string): Response {
        return new Response(null, { status: 303, headers: { Location: APP_URL.replace("x", "") + path } });
      }
      async function readFields(req: Request): Promise<Record<string, string>> {
        ${readFieldsBody}
        return Object.fromEntries(await req.formData()) as Record<string, string>;
      }`;
    const secret = `if (!resolveSigningSecret()) return redirect("/s/confirm?e=1");`;
    expect(checkPublic(CONFIRM, "POST", confirm("", secret))).toEqual([]);
    expect(checkPublic(CONFIRM, "POST", confirm(`await confirmSubscription({});`, secret))).toEqual([
      "line 21: app/api/subscribe-confirm/route#readFields, allowed before decodeConfirmToken(), calls lib/subscribe-store#confirmSubscription",
    ]);
    expect(checkPublic(CONFIRM, "POST", confirm("", ""))).toEqual([
      "lib/subscribe-store#resolveSigningSecret no longer runs before decodeConfirmToken(); take it out of ungated",
    ]);
    // A helper whose whole body is one call: the call is the body itself.
    const arrowHelper = confirm("", secret).replace(
      "async function readFields(req: Request): Promise<Record<string, string>> {",
      "const readFields = async (req: Request) => confirmSubscription({ req }); async function unusedFields(req: Request) {",
    );
    expect(checkPublic(CONFIRM, "POST", arrowHelper)).toEqual([
      "line 20: app/api/subscribe-confirm/route#readFields, allowed before decodeConfirmToken(), calls lib/subscribe-store#confirmSubscription",
    ]);
  });

  it("reads an arrow whose whole body is one call", () => {
    const preflight = contact("").replace("export async function OPTIONS() {", "export const OPTIONS = async () => createTicket({}); async function unused() {");
    expect(checkPublic(CONTACT, "OPTIONS", preflight)).toEqual([
      'line 12: "createTicket({})" — an inert handler calls and awaits nothing',
    ]);
  });
});
