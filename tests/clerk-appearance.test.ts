import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clerkAppearance } from "../lib/clerk-appearance";

/**
 * Clerk's sign-in and sign-up card meets the same 44px target as the app.
 *
 * 22 Nov 2026 mobile journey test: "Continue with Google", the email field
 * and "Continue" were 32px tall — the first controls a new customer touches,
 * and the only ones in the product under 2.5.5's 44px (STYLE-GUIDE.md §4).
 */

const TAP = "var(--tap-min, 44px)";

describe("the Clerk card's controls", () => {
  for (const key of ["socialButtonsBlockButton", "formFieldInput", "formButtonPrimary"] as const) {
    it(`${key} is at least 44px tall`, () => {
      expect(clerkAppearance.elements[key].minHeight).toBe(TAP);
    });
  }
});

/*
  The primary button's ink follows the theme. It was "#ffffff" until 28 Nov
  2026: white on the dark palette's #8fd4ac accent, about 1.7:1, on the
  sign-in page anyone with a dark system sees (it carries no data-theme).
*/
describe("the Clerk card's primary button", () => {
  const AUTH = readFileSync(join(process.cwd(), "app/auth.css"), "utf8");

  it("reads --on-accent for its ink, never a literal colour", () => {
    expect(clerkAppearance.variables.colorPrimaryForeground).toBe("var(--auth-on-accent)");
    expect(AUTH).toContain("--auth-on-accent: var(--on-accent);");
  });

  it("paints the fill and the ink itself, from the accent pair", () => {
    const own = clerkAppearance.elements.formButtonPrimary["&&&"];
    expect(own.backgroundColor).toBe("var(--auth-accent)");
    expect(own.color).toBe("var(--auth-on-accent)");
    expect(AUTH).toContain("--auth-accent: var(--accent);");
  });

  it("gives the Google button a border it can be seen by", () => {
    expect(clerkAppearance.elements.socialButtonsBlockButton["&&&"].border).toBe(
      "1px solid var(--auth-border-strong)",
    );
    expect(AUTH).toContain("--auth-border-strong: var(--border-strong);");
  });

  /*
    10 Dec 2026, live: Clerk declares --accent, --accentHover,
    --accentContrast, --border and --alpha on each button, set to the colours
    it was given. Given var(--accent) that is "--accent: var(--accent)": a
    cycle, so invalid, and "Continue" was near-black on near-black.
  */
  it("never hands Clerk a name Clerk declares itself", () => {
    const given = JSON.stringify(clerkAppearance);
    const used = [...given.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(10);
    const clerks = ["--accent", "--accentHover", "--accentContrast", "--border", "--alpha"];
    expect(used.filter((name) => clerks.includes(name!))).toEqual([]);
  });

  it("every name it hands over is declared", () => {
    const css = AUTH + readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    const used = [...JSON.stringify(clerkAppearance).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!);
    expect(used.filter((name) => !css.includes(`${name}:`))).toEqual([]);
  });
});
