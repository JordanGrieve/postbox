import { describe, expect, it } from "vitest";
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
  const elements = clerkAppearance.elements as Record<string, Record<string, string>>;

  for (const key of ["socialButtonsBlockButton", "formFieldInput", "formButtonPrimary"]) {
    it(`${key} is at least 44px tall`, () => {
      expect(elements[key]?.minHeight).toBe(TAP);
    });
  }
});

/*
  The primary button's ink follows the theme. It was "#ffffff" until 28 Nov
  2026: white on the dark palette's #8fd4ac accent, about 1.7:1, on the
  sign-in page anyone with a dark system sees (it carries no data-theme).
*/
describe("the Clerk card's primary button", () => {
  it("reads --on-accent for its ink, never a literal colour", () => {
    expect(clerkAppearance.variables.colorPrimaryForeground).toBe("var(--on-accent)");
  });
});
