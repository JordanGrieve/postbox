import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, ButtonLink } from "@/components/Button";

/*
  Jordan, 10 Dec 2026: "we need a primary, secondary and a tertiary button
  and that's it. So ensure components are reused."

  There were more than twenty buttons, one drawn per stylesheet, and the only
  thing keeping a new one out was a sentence in the style guide. This is the
  sentence as a test: one file draws a button, it knows three, and none of the
  old ones come back.

  Discovered, not listed: a guard is only as wide as its input.
*/

const ROOT = join(__dirname, "..");

function files(extension: string): string[] {
  const found: string[] = [];
  for (const dir of ["app", "components"]) {
    for (const f of readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })) {
      if (f.endsWith(extension)) found.push(`${dir}/${f.replaceAll("\\", "/")}`);
    }
  }
  return found;
}

/** Comments out: they may name a class to say it has gone. */
const code = (f: string) =>
  readFileSync(join(ROOT, f), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "$1");

const TSX = files(".tsx");
const CSS = files(".css");

/** Skeletons wear the class on a <span> or <div>, for a button's size. */
const isSkeleton = (f: string) => f.endsWith("/loading.tsx") || /Skeleton\.tsx$/.test(f);

/** Every button style that became one of the three, and must stay gone. */
const DELETED = [
  "pba-btn", "pba-linkbtn", "pba-logout",
  "pbm-btn", "pbm-confirm-btn", "nl-confirm-btn", "pbm-send", "pbm-done-btn", "pbm-pro-btn", "pbm-search-go",
  "pbn-add", "pbn-del", "pbo-go", "pbo-all", "pbo-dismiss", "pbo-copy", "pb-copy",
  "pbf-btn", "pbt-cta",
  "nl-linkbtn", "nl-send", "nl-queue", "nl-unqueue", "nl-save", "nl-new", "nl-delete",
  "nl-duplicate", "nl-danger", "nl-secondary", "nl-back", "nl-import-link", "nl-product-x",
  "nw-back", "nw-add", "psb-back",
  "stg-biz-action", "stg-biz-more", "stg-brand-reset", "stg-remove", "stg-link-btn",
  "sti-download", "sti-code-more",
  "home-btn", "ct-button", "s-button", "u-button", "prc-cta",
];

describe("three buttons, drawn once", () => {
  it("found the files it is guarding", () => {
    expect(TSX.length).toBeGreaterThan(100);
    expect(CSS.length).toBeGreaterThan(20);
    expect(TSX).toContain("components/Button.tsx");
  });

  it("only components/Button.tsx puts the button's class on a control", () => {
    const raw = TSX.filter((f) => f !== "components/Button.tsx" && /\bstg-button\b/.test(code(f)));
    expect(
      raw.filter((f) => !isSkeleton(f)),
      "use <Button> or <ButtonLink> from components/Button.tsx",
    ).toEqual([]);
    // In a skeleton it must be a drawing: a real control there would be
    // something to press that does nothing.
    const pressable = raw
      .filter(isSkeleton)
      .filter((f) => /<(button|a|Link)\b[^>]*\bstg-button\b/.test(code(f)));
    expect(pressable, "a skeleton has a real control in it").toEqual([]);
  });

  it("no deleted button style is back, in a component or a stylesheet", () => {
    const back: string[] = [];
    for (const f of [...TSX, ...CSS]) {
      const src = code(f);
      for (const name of DELETED) {
        // The whole class, so .nl-queue-row and .nl-saved are not matches; a
        // BEM variant of it (pba-btn-danger, home-btn--sm) is.
        const variant = /-(btn|button)$/.test(name) || name === "pb-copy" ? "(-[\\w-]*)?" : "(--[\\w-]*)?";
        if (new RegExp(`(?<![\\w-])${name}${variant}(?![\\w-])`).test(src)) back.push(`${f}: ${name}`);
      }
    }
    expect(back).toEqual([]);
  });

  it("there are exactly three, plus the danger ink and the full width", () => {
    const modifiers = new Set<string>();
    for (const f of CSS) for (const m of code(f).matchAll(/\.stg-button--([a-z]+)/g)) modifiers.add(m[1]!);
    expect([...modifiers].sort()).toEqual(["danger", "secondary", "tertiary", "wide"]);

    const union = code("components/Button.tsx").match(/type ButtonVariant = ([^;]+);/)?.[1];
    expect(union).toBe('"primary" | "secondary" | "tertiary"');
  });

  it("they are one size: no variant sets its own height, font or radius", () => {
    const css = code("app/globals.css");
    const base = css.match(/\n\.stg-button\s*\{([^}]*)\}/)?.[1];
    expect(base, "no .stg-button rule").toBeDefined();
    expect(base).toContain("min-height: var(--tap-min, 44px)");
    for (const m of css.matchAll(/\.stg-button--(?:secondary|tertiary|danger|wide)[^{]*\{([^}]*)\}/g)) {
      expect(m[1], m[0]).not.toMatch(/(height|font-size|font-weight|border-radius):/);
    }
  });
});

describe("hover fades instead of blinking (23 Dec 2026)", () => {
  /*
    A gradient cannot be transitioned. The primary was filled with one and
    hovered to a plain colour, so the fill vanished at once and the new one
    faded in from nothing: the page showed through the button.
  */
  it("no .stg-button rule is filled with a gradient", () => {
    const rules = [...code("app/globals.css").matchAll(/([^{}]*\.stg-button[^{}]*)\{([^{}]*)\}/g)];
    const fills = rules.filter((r) => /background/.test(r[2]));
    expect(fills.length, "found no button fills to check").toBeGreaterThan(5);
    const gradients = fills.filter((r) => /-grad\)|gradient\(/.test(r[2])).map((r) => r[1].trim());
    expect(gradients).toEqual([]);
  });
});

describe("the components", () => {
  it("a Button is a primary that does not submit, unless it is told to", () => {
    expect(renderToStaticMarkup(<Button>Save</Button>)).toBe(
      '<button type="button" class="stg-button">Save</button>',
    );
    expect(
      renderToStaticMarkup(
        <Button type="submit" variant="secondary" tone="danger" wide className="x" aria-label="Delete it">
          Delete
        </Button>,
      ),
    ).toBe(
      '<button type="submit" class="stg-button stg-button--secondary stg-button--danger stg-button--wide x" aria-label="Delete it">Delete</button>',
    );
  });

  it("a ButtonLink to a page is a link, and to a file or an address a plain anchor", () => {
    const tag = (el: React.ReactElement) => renderToStaticMarkup(el);
    expect(tag(<ButtonLink variant="tertiary" href="/pricing">See</ButtonLink>)).toBe(
      '<a class="stg-button stg-button--tertiary" href="/pricing">See</a>',
    );
    // next/link and <a> render alike, so read which one the source chose.
    const src = code("components/Button.tsx");
    expect(src).toContain('href.startsWith("/api/")');
    expect(tag(<ButtonLink href="/api/workspace/export" download>Get</ButtonLink>)).toContain("download");
    expect(tag(<ButtonLink href="mailto:a@b.co">Email</ButtonLink>)).toContain('href="mailto:a@b.co"');
  });
});
