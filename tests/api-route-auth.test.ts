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
 * Work is any call into our own code or a package, other than the handful in
 * PRE_AUTH that only read the request or build a response. Methods on the
 * request, on the response and on plain values (req.text(), JSON.parse,
 * console.error) are not work.
 *
 * A handler with no guard must be in PUBLIC with a reason, and each entry
 * states what makes it safe to be public, which is checked as well, so the
 * list cannot quietly hide a hole.
 *
 * ── WHAT IT CANNOT SEE ──
 *
 * It follows a guard into lib/ only through the DELEGATES table, where each
 * delegate is itself proven to reach Clerk's auth() and throw without a
 * session. A handler built by calling a wrapper (export const GET = withX(h))
 * is reported, not trusted. It does not track a kept result that is
 * reassigned before its test, or a value that passes through ?: or ?? before
 * a method is called on it. It proves authentication — that there is a
 * signed-in caller, a valid signature or the cron secret — not tenancy, which
 * tests/tenancy-invariants.test.ts and review cover.
 */

const ROOT = join(__dirname, "..");
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);
const ROUTE_FILE = /^route\.(ts|tsx|js|jsx|mjs)$/;
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];
const MAX_DEPTH = 8;

/** What was there on 2 Dec 2026. A lower count means the discovery broke. Only ever raise these. */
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
}

const STRIPE_CONSTRUCT_EVENT: Id = "lib/stripe#stripeClient().webhooks.constructEvent";

/** Guards that prove who is calling. Each has its own tests; this file proves they are used. */
const GUARDS: Guard[] = [
  // A signed-in Clerk session. Every dashboard API route.
  { id: "@clerk/nextjs/server#auth", label: "auth()", refuses: "returns", field: "userId" },
  // The CRON_SECRET bearer token, compared in constant time. The three cron routes.
  { id: "lib/campaign-cron#authorizeCronRequest", label: "authorizeCronRequest()", refuses: "returns", field: "ok" },
  // Svix's HMAC over the raw body. The Clerk and Resend webhooks, and inbound mail.
  { id: "lib/svix#verifySvixSignature", label: "verifySvixSignature()", refuses: "returns" },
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
  ["lib/stripe#stripeClient", { why: "builds the SDK client from env; nothing leaves until a method is called" }],
  ["lib/tokens#tokensEqual", { why: "the constant-time compare that is inbound's shared-secret check" }],
]);

/** Globals whose methods read or build values. Anything else global (fetch, setTimeout) is work. */
const SAFE_GLOBALS = new Set([
  "console", "JSON", "Response", "Headers", "URL", "URLSearchParams", "Math", "Number", "String",
  "Boolean", "Object", "Array", "Date", "Promise", "Error", "Symbol", "Map", "Set", "RegExp",
  "encodeURIComponent", "decodeURIComponent", "parseInt", "parseFloat", "isNaN", "isFinite",
]);

interface PublicEntry {
  route: string;
  method: string;
  why: string;
  safety:
    /** Calls and awaits nothing: a preflight that answers with headers. */
    | { kind: "inert" }
    /**
     * Gated by a key or token instead of a session. `ungated` is everything
     * allowed to run before that check passes ("#name" is a function in the
     * route file itself), and `calls` must each really be called.
     */
    | { kind: "gated"; gate: Guard; ungated: Id[]; calls: Id[] };
}

const INGEST_KEY: Guard = { id: "lib/forms#resolveIngestKey", label: "resolveIngestKey()", refuses: "returns" };
const SIGNUP_KEY: Guard = { id: "lib/data#getWorkspaceByApiKey", label: "getWorkspaceByApiKey()", refuses: "returns" };
const CONFIRM_TOKEN: Guard = { id: "lib/subscribe#decodeConfirmToken", label: "decodeConfirmToken()", refuses: "returns", field: "ok" };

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
      ungated: ["lib/ingestion-log#recordInvalidKey"],
      calls: ["lib/rate-limit-store#rateLimitDurable", "lib/ingestion-log#recordInvalidKey"],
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
      ungated: ["lib/ingestion-log#recordInvalidKey"],
      calls: ["lib/rate-limit-store#rateLimitDurable", "lib/ingestion-log#recordInvalidKey"],
    },
  },
  {
    route: "app/api/subscribe-confirm/route.ts",
    method: "POST",
    why: "the double opt-in click, from someone with no account; the signed token is the authorisation",
    safety: {
      kind: "gated",
      gate: CONFIRM_TOKEN,
      ungated: ["#readFields", "#redirect", "lib/rate-limit-store#rateLimitDurable", "lib/subscribe-store#resolveSigningSecret"],
      calls: ["lib/rate-limit-store#rateLimitDurable"],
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

function declarationOf(ctx: FileCtx, id: ts.Identifier): ts.Declaration | null {
  return ctx.checker.getSymbolAtLocation(id)?.declarations?.[0] ?? null;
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
        if (!ts.isIdentifier(decl.name)) continue;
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
  /** An import, or something declared in this module. `viaCall`: what is being called was RETURNED by it. */
  | { kind: "code"; id: Id; viaCall: boolean }
  | { kind: "global"; name: string }
  /** A parameter, a catch or loop variable, a literal: no code behind it. */
  | { kind: "data" };

const DATA: Origin = { kind: "data" };

/** The identifier an expression is built on: `store` in store.delete(), `stripeClient` in stripeClient().x. */
function rootOf(expr: ts.Expression): { id: ts.Identifier | null; viaCall: boolean } {
  let e = expr;
  let viaCall = false;
  for (;;) {
    e = strip(e);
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
  return { id: ts.isIdentifier(e) ? e : null, viaCall };
}

function moduleLevel(decl: ts.VariableDeclaration): boolean {
  return ts.isVariableStatement(decl.parent.parent) && ts.isSourceFile(decl.parent.parent.parent);
}

function originOf(ctx: FileCtx, id: ts.Identifier, depth = 0): Origin {
  const decl = declarationOf(ctx, id);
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
  if (!ts.isVariableDeclaration(variable)) return DATA;
  if (moduleLevel(variable)) return code(`${ctx.module}#${id.text}`);
  const holder = variable.parent.parent;
  if (!variable.initializer || ts.isCatchClause(variable.parent) || ts.isForOfStatement(holder) || ts.isForInStatement(holder)) {
    return DATA;
  }
  const value = strip(variable.initializer);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return code(`${ctx.module}#${id.text}`);
  const root = rootOf(value);
  if (!root.id || depth > MAX_DEPTH) return DATA;
  const inner = originOf(ctx, root.id, depth + 1);
  return inner.kind === "code" ? { ...inner, viaCall: inner.viaCall || root.viaCall } : inner;
}

interface Call {
  node: ts.CallExpression;
  line: number;
  kind: "guard" | "safe" | "work";
  id: Id;
  guard?: Guard;
}

function lineOf(ctx: FileCtx, node: ts.Node): number {
  return ctx.sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}

function guardFor(ctx: FileCtx, call: ts.CallExpression, guards: Map<Id, Guard>): Guard | null {
  const callee = strip(call.expression);
  if (ts.isIdentifier(callee)) {
    const origin = originOf(ctx, callee);
    return origin.kind === "code" && !origin.viaCall ? guards.get(origin.id) ?? null : null;
  }
  // stripe.webhooks.constructEvent, where stripe came from lib/stripe's stripeClient().
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "constructEvent") {
    const webhooks = strip(callee.expression);
    if (ts.isPropertyAccessExpression(webhooks) && webhooks.name.text === "webhooks") {
      const client = rootOf(webhooks.expression);
      const origin = client.id ? originOf(ctx, client.id) : DATA;
      if (origin.kind === "code" && origin.id === "lib/stripe#stripeClient" && (origin.viaCall || client.viaCall)) {
        return guards.get(STRIPE_CONSTRUCT_EVENT) ?? null;
      }
    }
  }
  return null;
}

function classify(ctx: FileCtx, node: ts.CallExpression, guards: Map<Id, Guard>): Call {
  const line = lineOf(ctx, node);
  const guard = guardFor(ctx, node, guards);
  if (guard) return { node, line, kind: "guard", id: guard.id, guard };
  const root = rootOf(strip(node.expression));
  const origin = root.id ? originOf(ctx, root.id) : DATA;
  if (origin.kind === "data") return { node, line, kind: "safe", id: "data" };
  if (origin.kind === "global") {
    return { node, line, kind: SAFE_GLOBALS.has(origin.name) ? "safe" : "work", id: `global#${origin.name}` };
  }
  const pre = PRE_AUTH.get(origin.id);
  const viaCall = origin.viaCall || root.viaCall;
  const safe = pre !== undefined && (!viaCall || pre.resultIsInert === true);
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

function exits(stmt: ts.Statement): "return" | "throw" | null {
  if (ts.isReturnStatement(stmt)) return "return";
  if (ts.isThrowStatement(stmt)) return "throw";
  if (ts.isBlock(stmt) && stmt.statements.length > 0) return exits(stmt.statements[stmt.statements.length - 1]);
  return null;
}

/**
 * The code after `stmt` in its block, and past an enclosing try only when its
 * catch also leaves: a catch that carries on would run what follows with no
 * guard passed.
 */
function rangesAfter(stmt: ts.Statement, fn: ts.FunctionLikeDeclaration): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let current: ts.Node = stmt;
  for (;;) {
    const block = current.parent;
    if (!ts.isBlock(block)) break;
    const rest = block.statements.slice(block.statements.findIndex((s) => s === current) + 1);
    if (rest.length > 0) ranges.push([rest[0].getStart(), rest[rest.length - 1].end]);
    if (block === fn.body) break;
    const holder = block.parent;
    if (ts.isTryStatement(holder) && holder.tryBlock === block && (!holder.catchClause || exits(holder.catchClause.block))) {
      current = holder;
      continue;
    }
    break;
  }
  return ranges;
}

/**
 * Whether the if's then-branch runs only when the reference is truthy
 * ("positive") or whenever it is falsy ("negative"). `||` keeps a negative
 * test sound and `&&` a positive one. `!a && !b` is accepted as two
 * alternative proofs (inbound mail takes a signature or a shared secret), but
 * `!userId && isProduction` is not a check at all.
 */
function polarityOf(ref: ts.Node, root: ts.Expression): "positive" | "negative" | null {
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
      const otherIsNegation = ts.isPrefixUnaryExpression(other) && other.operator === ts.SyntaxKind.ExclamationToken;
      if (
        (!negated && op === ts.SyntaxKind.AmpersandAmpersandToken) ||
        (negated && op === ts.SyntaxKind.BarBarToken) ||
        (negated && op === ts.SyntaxKind.AmpersandAmpersandToken && otherIsNegation)
      ) {
        node = parent;
        continue;
      }
    }
    return null;
  }
  return negated ? "negative" : "positive";
}

function gateFromTest(guard: Guard, at: number, test: ts.IfStatement, ref: ts.Node, fn: ts.FunctionLikeDeclaration): Gate | null {
  if (enclosingFunction(test) !== fn) return null;
  const polarity = polarityOf(ref, test.expression);
  if (polarity === "negative") {
    const exit = exits(test.thenStatement);
    return exit ? { guard, at, ranges: rangesAfter(test, fn), refusal: exit } : null;
  }
  if (polarity === "positive") {
    return { guard, at, ranges: [[test.thenStatement.getStart(), test.thenStatement.end]], refusal: "skip" };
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

/** The declaration that keeps this call's result: const x = await guard(), or const ok = !!secret && guard(). */
function keptIn(node: ts.Node): ts.VariableDeclaration | null {
  let n = node;
  for (;;) {
    const parent = n.parent;
    if (ts.isVariableDeclaration(parent)) return parent.initializer === n ? parent : null;
    if (isTransparent(parent)) n = parent;
    else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) n = parent;
    else return null;
  }
}

/** A call that is its own statement, so a throw from it leaves the block: x = guard(), await guard(). */
function ownStatement(node: ts.Node): ts.Statement | null {
  let n = node;
  while (isTransparent(n.parent)) n = n.parent;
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

function gateOf(ctx: FileCtx, fn: ts.FunctionLikeDeclaration, call: Call, guard: Guard): Gate | string {
  const where = `${guard.label} at line ${call.line}`;
  const at = call.node.getStart();
  if (guard.refuses === "throws") {
    const stmt = ownStatement(call.node);
    if (!stmt || enclosingFunction(stmt) !== fn) {
      return `${where} is not a statement of its own, so its throw can be caught or ignored`;
    }
    return { guard, at, ranges: rangesAfter(stmt, fn), refusal: "throw" };
  }

  const what = guard.field ? `its ${guard.field}` : "its result";
  const test = enclosingTest(call.node);
  if (test) {
    return gateFromTest(guard, at, test, call.node, fn) ?? `${where} is tested in a way that does not decide whether the handler goes on`;
  }
  const decl = keptIn(call.node);
  const stmt = decl?.parent.parent;
  if (!decl || !stmt || !ts.isVariableStatement(stmt) || !ts.isBlock(stmt.parent) || enclosingFunction(stmt) !== fn) {
    return `${where}: ${what} is neither kept nor tested`;
  }
  const isRef = referenceTest(ctx, decl, guard.field);
  if (!isRef) return `${where}: keep ${what} under its own name, then test it`;
  const block = stmt.parent;
  for (const later of block.statements.slice(block.statements.findIndex((s) => s === stmt) + 1)) {
    if (!ts.isIfStatement(later)) continue;
    for (const ref of [later.expression, ...descendants(later.expression)].filter(isRef)) {
      const gate = gateFromTest(guard, at, later, ref, fn);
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

function analyse(ctx: FileCtx, fn: ts.FunctionLikeDeclaration, guards: Map<Id, Guard>): Analysis {
  const calls = fn.body ? descendants(fn.body).filter(ts.isCallExpression).map((n) => classify(ctx, n, guards)) : [];
  const gates: Gate[] = [];
  const failures: string[] = [];
  for (const call of calls) {
    if (!call.guard) continue;
    const gate = gateOf(ctx, fn, call, call.guard);
    if (typeof gate === "string") failures.push(gate);
    else gates.push(gate);
  }
  const inside = (c: Call) =>
    gates.some((g) => g.ranges.some(([start, end]) => c.node.getStart() >= start && c.node.end <= end));
  const ungated = calls.filter((c) => c.kind === "work" && !inside(c));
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
  const via = a.gates.find((g) => g.guard.id === delegate.via && g.refusal === "throw");
  if (!via) {
    out.push(`does not throw through ${delegate.via} when there is no session, so a handler relying on it would run signed out`);
  } else if (resolved.fn.body) {
    for (const r of ownReturns(resolved.fn.body).filter((r) => r.end <= via.at)) {
      out.push(`line ${lineOf(resolved.ctx, r)} returns before ${delegate.via} is reached`);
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
    return descendants(body)
      .filter((n) => ts.isCallExpression(n) || ts.isAwaitExpression(n))
      .map((n) => `line ${lineOf(ctx, n)}: "${n.getText().slice(0, 50)}" — an inert handler calls and awaits nothing`);
  }

  const { gate, ungated, calls } = entry.safety;
  const local = (id: Id) => (id.startsWith("#") ? `${ctx.module}${id}` : id);
  const allowed = new Set(ungated.map(local));
  const a = analyse(ctx, fn, new Map([[gate.id, gate]]));
  const out: string[] = [];
  if (!a.gates.some((g) => g.guard.id === gate.id)) {
    out.push(...(a.failures.length > 0 ? a.failures : [`never calls ${gate.label}`]));
  }
  for (const c of a.ungated) {
    if (!allowed.has(c.id)) out.push(`line ${c.line}: ${c.id} runs before ${gate.label} has passed`);
  }
  // A stale allowance would let the next thing with that name in unchecked.
  for (const id of allowed) {
    if (!a.ungated.some((c) => c.id === id)) out.push(`${id} no longer runs before ${gate.label}; take it out of ungated`);
  }
  const called = new Set(a.calls.map((c) => c.id));
  for (const id of calls.map(local)) {
    if (!called.has(id)) out.push(`never calls ${id}`);
  }
  return out;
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
  if (problems.length === 0) ACCEPTED.set(delegate.id, { id: delegate.id, label: delegate.label, refuses: "throws" });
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
      ...PUBLIC.flatMap((p) => (p.safety.kind === "gated" ? [p.safety.gate.id, ...p.safety.calls, ...p.safety.ungated] : [])),
      ...PRE_AUTH.keys(),
      "lib/stripe#stripeClient",
    ].filter((id) => id.startsWith("lib/"));
    const ids = [...new Set(named.map((id) => (id === STRIPE_CONSTRUCT_EVENT ? "lib/stripe#stripeClient" : id)))];
    expect(ids.length).toBeGreaterThan(5);
    const missing = ids.filter((id) => {
      const [module, name] = id.split("#");
      return "problem" in resolveExport(repo, module, name, 0);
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
      }`);
    expect(result.POST).toEqual(["line 13: lib/data#deleteWorkspace runs before any guard has passed"]);
    expect(result.DELETE).toEqual([]);
    expect(result.PATCH[0]).toBe("activeWorkspace() at line 26 is not a statement of its own, so its throw can be caught or ignored");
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
      export const dynamic = "force-dynamic";`,
      {
        "app/api/fixture/other.ts": `${IMPORTS} export async function PATCH() { ${guarded} }`,
        "app/api/shared/route.ts": `${IMPORTS} export async function DELETE() { return json(await getTicket(1)); }`,
      },
    );
    expect(Object.keys(result).sort()).toEqual(["DELETE", "GET", "PATCH", "POST", "PUT"]);
    expect(result.GET).toEqual([]);
    expect(result.PATCH).toEqual([]);
    expect(result.POST[0]).toMatch(/^calls no guard/);
    expect(result.DELETE[0]).toMatch(/^calls no guard/);
    expect(result.PUT[0]).toMatch(/built by "withAuth\(handler\)", which this test cannot see inside/);
  });

  it("refuses a public entry whose key check comes after its work", () => {
    const files = new Map([
      [
        "app/api/tickets/[id]/route.ts",
        `
        import { json } from "@/lib/http";
        import { rateLimitDurable } from "@/lib/rate-limit-store";
        import { recordInvalidKey } from "@/lib/ingestion-log";
        import { resolveIngestKey } from "@/lib/forms";
        import { createTicket } from "@/lib/data";
        export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
          const { id } = await ctx.params;
          await createTicket({ id });
          const target = await resolveIngestKey(id);
          if (!target) {
            await recordInvalidKey(id, null);
            return json({}, { status: 401 });
          }
          await rateLimitDurable("x");
          return json({ ok: true });
        }`,
      ],
    ]);
    const project = createProject((path) => files.get(path));
    const entry = PUBLIC.find((p) => p.route === "app/api/tickets/[id]/route.ts" && p.method === "POST");
    expect(entry).toBeDefined();
    expect(publicHoles(project, entry ?? PUBLIC[0], handlersIn(project, "app/api/tickets/[id]/route.ts"))).toEqual([
      "line 9: lib/data#createTicket runs before resolveIngestKey() has passed",
    ]);
  });
});
