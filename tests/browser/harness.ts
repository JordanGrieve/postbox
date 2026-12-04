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
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import puppeteer, { type Browser, type Page, type SerializedAXNode } from "puppeteer-core";
import { build } from "vite";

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

  const server = createServer((req, res) => {
    const path = normalize(join(dir, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)));
    const file = path === normalize(dir + sep) ? join(dir, "index.html") : path;
    if (!file.startsWith(dir) || !existsSync(file)) {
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
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        rmSync(dir, { recursive: true, force: true });
      }),
  };
}

export function launchChrome(): Promise<Browser> {
  return puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    // A CI runner's kernel may refuse the sandbox's user namespaces; the
    // only page this browser opens is the harness, from 127.0.0.1.
    args: ["--no-sandbox"],
  });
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
