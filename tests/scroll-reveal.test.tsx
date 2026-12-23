// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import postcss from "postcss";
import ScrollReveal from "../components/marketing/ScrollReveal";
import { readSource, stylesheets } from "./css-source";

/**
 * Blocks on the public pages rise into place as they are scrolled to
 * (23 Dec 2026). What must hold is that nobody is left with a missing block.
 */

type Report = { target: Element; isIntersecting: boolean; boundingClientRect: DOMRect };
let send: (reports: Report[]) => void;
let options: IntersectionObserverInit | undefined;
let observed: Set<Element>;
let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  observed = new Set();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: Report[]) => void, o?: IntersectionObserverInit) {
        options = o;
        send = cb;
      }
      observe(el: Element) {
        observed.add(el);
      }
      unobserve(el: Element) {
        observed.delete(el);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: reducedMotion }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Where a block's top is when the browser reports it. The window is 768 tall. */
const at = (target: Element, top: number): Report => ({
  target,
  isIntersecting: top < window.innerHeight * 0.92,
  boundingClientRect: new DOMRect(0, top, 100, 100),
});

/** A heading on the first screen, and a grid of three cards far below it. */
function page() {
  const view = render(
    <>
      <section className="home-section">
        <h2 id="title">Title</h2>
        <div className="home-grid" id="grid">
          <div id="one">One</div>
          <div id="two">
            <button type="button">Two</button>
          </div>
          <div id="three">Three</div>
        </div>
      </section>
      <ScrollReveal />
    </>,
  );
  const el = (id: string) => view.container.querySelector<HTMLElement>(`#${id}`)!;
  const state = (id: string) => el(id).dataset.reveal;
  /** The browser's first report, with the window at the top of the page. */
  const start = () =>
    act(() => send([at(el("title"), 100), at(el("one"), 5000), at(el("two"), 5000), at(el("three"), 5000)]));
  return { ...view, el, state, start };
}

function end(el: Element, property: string) {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: property });
  el.dispatchEvent(event);
}

describe("ScrollReveal", () => {
  it("sets aside only what is below the window, a group's items one by one", () => {
    const { el, state, start } = page();
    expect(observed.has(el("grid"))).toBe(false);
    start();
    expect(state("title")).toBeUndefined();
    expect([state("one"), state("two"), state("three")]).toEqual(["waiting", "waiting", "waiting"]);
  });

  it("hides nothing the Back button returned to, even at the window's very edge", () => {
    // Back restores the scroll after the page mounts and before the first
    // report. The blocks on screen were hidden, then faded in again.
    const { el, state } = page();
    act(() => send([at(el("title"), -2500), at(el("one"), 200), at(el("two"), window.innerHeight - 10), at(el("three"), 5000)]));
    expect([state("title"), state("one"), state("two")]).toEqual([undefined, undefined, undefined]);
    expect(state("three")).toBe("waiting");
  });

  it("brings them in, the second just after the first, then leaves no trace", () => {
    const { el, state, start } = page();
    start();
    act(() => send([at(el("one"), 600), at(el("two"), 600), at(el("three"), 760)]));
    expect([state("one"), state("two"), state("three")]).toEqual(["in", "in", "waiting"]);
    expect([el("one").style.transitionDelay, el("two").style.transitionDelay]).toEqual(["0ms", "70ms"]);

    // A button's own hover ending inside the block is not the block arriving.
    end(el("two").querySelector("button")!, "opacity");
    expect(state("two")).toBe("in");
    end(el("two"), "opacity");
    expect(state("two")).toBeUndefined();
    expect(el("two").style.transitionDelay).toBe("");
  });

  it("a jump to the end shows what it passed, and does not keep the end waiting for it", () => {
    const { el, state, start } = page();
    start();
    act(() => send([at(el("one"), -900), at(el("two"), -700), at(el("three"), 300)]));
    expect([state("one"), state("two"), state("three")]).toEqual([undefined, undefined, "in"]);
    expect(el("three").style.transitionDelay).toBe("0ms");
    expect(options?.rootMargin, "blocks above the window are never reported").toMatch(/^100000px /);
  });

  it("a block tabbed into is simply there", () => {
    const { el, state, start } = page();
    start();
    act(() => el("two").querySelector("button")!.focus());
    expect(state("two")).toBeUndefined();
    act(() => send([at(el("two"), 300)]));
    expect(state("two")).toBeUndefined();
  });

  it("does nothing for a reader who asked for less motion", () => {
    reducedMotion = true;
    page();
    expect(observed.size).toBe(0);
  });

  it("puts everything back when the page goes away", () => {
    const { el, start, unmount } = page();
    start();
    const one = el("one");
    expect(one.dataset.reveal).toBe("waiting");
    unmount();
    expect(one.dataset.reveal).toBeUndefined();
  });
});

describe("the styles", () => {
  const css = readSource("app/home.css");

  it("show a waiting block that holds the keyboard's focus, and hide nothing in print", () => {
    const root = postcss.parse(css);
    const hidden: string[] = [];
    root.walkRules((rule) => {
      if (!rule.selector.includes('[data-reveal="waiting"]')) return;
      hidden.push(rule.selector);
      const parent = rule.parent;
      expect(parent?.type === "atrule" && (parent as postcss.AtRule).params).toBe("screen");
    });
    expect(hidden).toEqual(['[data-reveal="waiting"]:not(:focus-within)']);
  });

  it("scroll-linked motion is asked for only where motion is welcome", () => {
    // The blanket rule in globals.css shortens durations, and an animation
    // driven by a scroll position has none to shorten.
    let found = 0;
    for (const file of stylesheets()) {
      postcss.parse(readSource(file)).walkDecls("animation-timeline", (decl) => {
        found += 1;
        const around: string[] = [];
        for (let n: postcss.Node | undefined = decl.parent; n; n = n.parent) {
          if (n.type === "atrule") around.push((n as postcss.AtRule).params);
        }
        expect(around.join(" "), `${file}: ${decl}`).toContain("prefers-reduced-motion: no-preference");
      });
    }
    expect(found).toBeGreaterThan(0);
  });
});
