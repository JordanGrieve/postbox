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

let reveal: (els: Element[]) => void;
let options: IntersectionObserverInit | undefined;
let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: { target: Element; isIntersecting: boolean }[]) => void, o?: IntersectionObserverInit) {
        options = o;
        reveal = (els) => cb(els.map((target) => ({ target, isIntersecting: true })));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: reducedMotion }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A heading on the first screen, and a grid of two cards far below it. */
function page() {
  const tops: Record<string, number> = { title: 100, one: 5000, two: 5000 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, tops[this.id] ?? 0, 100, 100);
  });
  const view = render(
    <>
      <section className="home-section">
        <h2 id="title">Title</h2>
        <div className="home-grid" id="grid">
          <div id="one">One</div>
          <div id="two">Two</div>
        </div>
      </section>
      <ScrollReveal />
    </>,
  );
  const el = (id: string) => view.container.querySelector<HTMLElement>(`#${id}`)!;
  return { ...view, el, state: (id: string) => el(id).dataset.reveal };
}

describe("ScrollReveal", () => {
  it("sets aside only what is below the window, a group's items one by one", () => {
    const { state } = page();
    expect(state("title")).toBeUndefined();
    expect(state("grid")).toBeUndefined();
    expect([state("one"), state("two")]).toEqual(["waiting", "waiting"]);
  });

  it("brings them in, the second just after the first, then leaves no trace", () => {
    const { el, state } = page();
    act(() => reveal([el("one"), el("two")]));
    expect([state("one"), state("two")]).toEqual(["in", "in"]);
    expect([el("one").style.transitionDelay, el("two").style.transitionDelay]).toEqual(["0ms", "70ms"]);

    const end = new Event("transitionend", { bubbles: true });
    Object.defineProperty(end, "propertyName", { value: "opacity" });
    el("two").dispatchEvent(end);
    expect(state("two")).toBeUndefined();
    expect(el("two").style.transitionDelay).toBe("");
  });

  it("counts everything above the window, so a jump to the end hides nothing it passed", () => {
    page();
    expect(options?.rootMargin).toMatch(/^100000px /);
  });

  it("does nothing for a reader who asked for less motion", () => {
    reducedMotion = true;
    const { state } = page();
    expect([state("one"), state("two")]).toEqual([undefined, undefined]);
  });

  it("puts everything back when the page goes away", () => {
    const { el, unmount } = page();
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
