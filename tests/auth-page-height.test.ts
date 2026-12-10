import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
  Sign-in and sign-up do not scroll on a phone.

  Jordan, 10 Dec 2026: "The login page is scrollable on mobile, it should not
  be." They were min-height: 100vh, which on iOS is the height with the
  browser's bars hidden.
*/

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const PAGES = [
  "app/sign-in/[[...sign-in]]/page.tsx",
  "app/sign-up/[[...sign-up]]/page.tsx",
  "components/skeletons/CentredSkeleton.tsx",
];

/** The body of the first rule whose whole selector is `selector`. */
function rule(file: string, selector: string): string {
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, sel]) => sel!.trim() === selector);
  expect(found, `${file} has no ${selector}`).toBeDefined();
  return found![2]!;
}

describe("the sign-in and sign-up pages", () => {
  for (const page of PAGES) {
    it(`${page} sets no height of its own`, () => {
      expect(read(page)).not.toMatch(/\d(vh|dvh|svh|lvh)\b/);
    });
  }

  it(".auth-page is the visible height at least, and can grow past it", () => {
    const body = rule("app/auth.css", ".auth-page");
    // The last one wins; 100vh before it is for browsers with no svh.
    const heights = [...body.matchAll(/min-height:\s*([^;]+);/g)].map((m) => m[1]);
    expect(heights.at(-1)).toBe("100svh");
    // Growing is what keeps the card reachable at 200% zoom or sideways.
    expect(body).not.toMatch(/(^|[;\s])(height|max-height|overflow):/);
  });

  it("their skeleton is the same box, with the sheet that draws it", () => {
    expect(read("components/skeletons/CentredSkeleton.tsx")).toContain('className="auth-page pbk"');
    for (const page of PAGES.slice(0, 2)) {
      expect(read(page.replace("page.tsx", "loading.tsx"))).toContain('import "../../auth.css"');
    }
  });

  it("does not rubber-band, and is not locked still either", () => {
    const body = rule("app/auth.css", "html:has(.auth-page)");
    expect(body).toMatch(/overscroll-behavior:\s*none;/);
    expect(body).not.toMatch(/overflow:/);
  });

  for (const page of PAGES.slice(0, 2)) {
    it(`${page} wears it`, () => {
      expect(read(page)).toContain('import "../../auth.css"');
      expect(read(page)).toContain('<main id="main" className="auth-page">');
    });
  }
});
