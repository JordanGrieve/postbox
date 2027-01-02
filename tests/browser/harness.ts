/*
  ── A REAL BROWSER FOR A TEST (4 Dec 2026) ──
  The render harnesses write pages a person opens; the happy-dom tests click
  and type, but happy-dom has no layout, no focus ring, no accessibility tree
  and no Tab key that moves focus. Those are exactly what a keyboard and
  screen-reader check is about. This bundles a page under tests/browser/
  with Vite, serves it from a throwaway folder on 127.0.0.1, and opens it in
  headless Chrome through puppeteer-core, so a test can press real keys over
  the DevTools protocol and read what the browser itself says is focused.

  puppeteer-core brings no browser of its own. It uses the Chrome already on
  the machine: GitHub's ubuntu runners have one, and so does every laptop
  this is run on. CHROME_PATH overrides the search.
*/
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import puppeteer, { type Browser, type LaunchOptions, type Page, type SerializedAXNode } from "puppeteer-core";
import { build } from "vite";
import { vi } from "vitest";

// A real page load beside some 280 other test files can take longer than
// vitest's 5 seconds: the first test in tests/menu-browser.test.ts timed out
// on a busy laptop (2 Jan 2027). A test that sets its own limit keeps it.
vi.setConfig({ testTimeout: 30_000 });

const ROOT = process.cwd();

/** The Chrome to drive. Fails, rather than skips, when there is none. */
export function chromePath(): string {
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    local ? join(local, "Google/Chrome/Application/chrome.exe") : undefined,
  ];
  const found = candidates.find((p): p is string => typeof p === "string" && existsSync(p));
  if (!found) {
    throw new Error("No Chrome found. Install Google Chrome, or set CHROME_PATH to a Chrome or Chromium binary.");
  }
  return found;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

export type Served = { url: string; close(): Promise<void> };

/**
 * Bundles tests/browser/<name>/ (its index.html and what that loads) and
 * serves it. A production bundle rather than Vite's dev server: the dev
 * server discovers dependencies as the page asks for them and reloads the
 * page when it finds a new one, which in a test is a reload in the middle
 * of a key press.
 */
export async function serveHarness(name: string): Promise<Served> {
  const dir = mkdtempSync(join(tmpdir(), `postbox-${name}-`));
  await build({
    configFile: false,
    root: join(ROOT, "tests/browser", name),
    logLevel: "error",
    resolve: {
      alias: [
        { find: /^@\//, replacement: `${ROOT}/` },
        { find: /^next\/link$/, replacement: join(ROOT, "tests/browser/next-link.tsx") },
        { find: /^next\/navigation$/, replacement: join(ROOT, "tests/browser/next-navigation.ts") },
        { find: /^@clerk\/nextjs$/, replacement: join(ROOT, "tests/browser/clerk.ts") },
      ],
    },
    oxc: { jsx: { runtime: "automatic" } },
    build: {
      outDir: dir,
      emptyOutDir: true,
      minify: false,
      reportCompressedSize: false,
      // Chrome has modulepreload, and the polyfill's import does not
      // resolve when the root is inside a project that is not Vite's.
      modulePreload: { polyfill: false },
    },
  });

  const served = await serveDir(dir);
  return {
    url: served.url,
    close: async () => {
      await served.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * The file a request path names inside `dir`, or null when it names
 * something outside it. "/" is index.html.
 *
 * ── INSIDE MEANS INSIDE, NOT "STARTS WITH" (5 Dec 2026) ──
 * This checked `file.startsWith(dir)`. With no separator after it, a sibling
 * whose name merely begins with the folder's passed: served from
 * /tmp/postbox-welcome-email-ab, a request for /..%2Fpostbox-welcome-email-abc%2Fx
 * decodes to ../postbox-welcome-email-abc/x and was served (the URL parser
 * folds a plain "/../" away, but not one with its slash encoded). The
 * question is asked with path.relative now, which answers in whole path
 * segments. tests/browser-harness-serve.test.ts sends exactly that request.
 */
export function resolveInside(dir: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = join(dir, decoded);
  const rel = relative(dir, file);
  if (rel === "") return join(dir, "index.html");
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return file;
}

/** Serves the files in `dir` on 127.0.0.1, and nothing outside it. */
export async function serveDir(dir: string): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const file = resolveInside(dir, new URL(req.url ?? "/", "http://x").pathname);
    if (file === null || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/*
  ── NOTHING BUT 127.0.0.1 (5 Dec 2026) ──
  The look picker and the email preview show sample products whose photos
  are on images.unsplash.com (lib/campaign-templates.ts), so every test
  here fetched six pictures from a third party: slower, flaky when that
  host is, and a request out of CI that nobody asked for. Now the browser
  cannot resolve any host but 127.0.0.1, and newPage() answers the photo
  requests itself with a picture of the size each one asks for (the URLs
  carry w and h), so the cards and the preview lay out as they do with
  the real photo. A page opened any other way gets broken images, not the
  network; the photo test in tests/welcome-email-keyboard.test.ts reads
  every request a page made.
*/
export const PHOTO_HOST = "images.unsplash.com";
const ONLY_LOCAL = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1";

/** A flat picture with the width and height the photo URL asks for. */
export function standInPhoto(url: URL): string {
  const side = (key: string) => Math.min(2400, Math.max(1, Math.round(Number(url.searchParams.get(key)) || 160)));
  const w = side("w");
  const h = side("h");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#a99883"/></svg>`;
}

/** A page whose sample photos come from here, not from the photo host. */
export async function newPage(browser: Browser): Promise<Page> {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    const answered =
      url.hostname === PHOTO_HOST
        ? request.respond({ status: 200, contentType: "image/svg+xml", body: standInPhoto(url) })
        : request.continue();
    // A request still in flight when its page closes cannot be answered;
    // anything else is a real failure, left to surface.
    answered.catch((e: unknown) => {
      if (!page.isClosed()) throw e;
    });
  });
  return page;
}

/*
  ── THE SANDBOX STAYS ON WHERE CHROME HAS ONE (5 Dec 2026) ──
  This always passed --no-sandbox, for a CI runner that might refuse the
  sandbox. Chrome launches sandboxed on Windows and macOS, and a packaged
  Chrome on Linux brings a setuid helper for it. Where a Linux kernel
  restricts unprivileged user namespaces (Ubuntu 23.10 on, through
  AppArmor) and Chrome has no other way, it exits saying "No usable
  sandbox", and only then is it started again without one, with a warning
  in the log so the run says which it was. The pages it opens are the
  harness's, from 127.0.0.1, and it can reach nothing else.
*/
export async function launchChrome(): Promise<Browser> {
  const options: LaunchOptions = { executablePath: chromePath(), headless: true, args: [ONLY_LOCAL] };
  try {
    return await puppeteer.launch(options);
  } catch (e) {
    if (process.platform !== "linux" || !String(e).includes("No usable sandbox")) throw e;
    console.warn("[browser-harness] Chrome has no usable sandbox on this Linux host; starting it with --no-sandbox.");
    return puppeteer.launch({ ...options, args: [ONLY_LOCAL, "--no-sandbox"] });
  }
}

/** What has focus, as the DOM and as the accessibility tree see it. */
export type Focused = {
  /** "INPUT radio", "BUTTON", "A", "IFRAME"… */
  tag: string;
  id: string;
  /** From Chrome's accessibility tree, not from attributes. */
  role: string;
  name: string;
  /** aria-describedby, as the tree resolves it. */
  description: string;
  checked?: SerializedAXNode["checked"];
  disabled?: boolean;
  invalid?: string;
  /** Named groups it sits in, outermost first: "Product 1", "Look"… */
  groups: string[];
  /** The text a sighted person sees on the control or its label. */
  visible: string;
  /** "2px solid rgb(…)" on the element or on the label drawing its ring; null when none. */
  ring: string | null;
  /** Inside the email preview's frame. */
  inFrame: boolean;
};

const GROUPING = new Set(["group", "radiogroup", "region", "dialog", "alertdialog", "complementary", "list"]);

/** The focused node, and the named groups on the way down to it. */
function findFocused(
  node: SerializedAXNode | null,
  groups: string[] = [],
): { node: SerializedAXNode; groups: string[] } | null {
  if (!node) return null;
  if (node.focused) return { node, groups };
  const inside = GROUPING.has(node.role) && node.name ? [...groups, node.name] : groups;
  for (const child of node.children ?? []) {
    const hit = findFocused(child, inside);
    if (hit) return hit;
  }
  return null;
}

export async function focused(page: Page): Promise<Focused> {
  // No named functions inside: the test runner's transform wraps them in a
  // helper that exists in Node and not in the page.
  const dom = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    // A radio drawn as a card or a segment is an invisible input inside a
    // label, and the label draws the ring (app/newsletter.css, :has()).
    const holder = el.closest("label");
    let ring: string | null = null;
    for (const e of holder ? [el, holder] : [el]) {
      const cs = getComputedStyle(e);
      if (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2) {
        ring = `${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}`;
        break;
      }
    }
    // Its visible label: what aria-labelledby points at (a look card's name,
    // not its line of description), else its <label>, else itself.
    const labelledBy = (el.getAttribute("aria-labelledby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id))
      .filter((e): e is HTMLElement => e !== null);
    const label = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.labels?.[0] : null;
    const sources: Node[] = labelledBy.length ? labelledBy : [label ?? holder ?? el];
    // The text a sighted person sees: words in a visually hidden span
    // (.stg-sr-only, a 1px clipped box) are heard and not seen.
    let visible = "";
    for (const source of sources) {
      const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const box = t.parentElement?.getBoundingClientRect();
        if (box && box.width > 1 && box.height > 1) visible += `${t.textContent ?? ""} `;
      }
    }
    return {
      tag: el.tagName + (el instanceof HTMLInputElement ? ` ${el.type}` : ""),
      id: el.id,
      visible,
      ring,
      inFrame: el.tagName === "IFRAME",
    };
  });
  const tree = await page.accessibility.snapshot({ interestingOnly: false, includeIframes: true });
  const hit = findFocused(tree);
  const ax = hit?.node;
  // Chrome's computed names, with runs of whitespace collapsed: a hidden
  // no-break space beside the space Chrome adds around a hidden span comes
  // out of the tree as "Remove  product 1" (4 Dec 2026). These are NOT what
  // NVDA speaks. Chrome named the button "Remove product 1" even while NVDA
  // heard "Removeproduct 1", so words running together are guarded by
  // tests/spoken-separators.test.tsx, not here.
  const spoken = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  return {
    tag: dom?.tag ?? "BODY",
    id: dom?.id ?? "",
    role: ax?.role ?? "",
    name: spoken(ax?.name),
    description: spoken(ax?.description),
    checked: ax?.checked,
    disabled: ax?.disabled,
    invalid: ax?.invalid,
    groups: (hit?.groups ?? []).map(spoken),
    visible: (dom?.visible ?? "").replace(/\s+/g, " ").trim(),
    ring: dom?.ring ?? null,
    inFrame: dom?.inFrame ?? false,
  };
}
