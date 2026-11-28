// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent } from "@testing-library/react";
import TrialBannerDismiss from "../components/TrialBannerDismiss";

/**
 * The trial banner's dismiss button says what it dismisses (2.4.6, 4.1.2).
 *
 * It was named "Dismiss" — heard in a list of the page's buttons, or after
 * tabbing past the banner's text, that names nothing. Its "×" is drawn, not
 * read. (28 Nov 2026 review.)
 */

afterEach(() => {
  cleanup();
  try {
    window.localStorage.clear();
  } catch {
    // happy-dom always has storage; a real browser might not.
  }
});

describe("the trial banner's dismiss button", () => {
  it("is named for the notice it dismisses", () => {
    render(
      <TrialBannerDismiss dismissKey="trial-6">
        <span>6 days left of your free trial.</span>
      </TrialBannerDismiss>,
    );
    const btn = screen.getByRole("button", { name: "Dismiss the trial notice" });
    expect(btn.querySelector('[aria-hidden="true"]')?.textContent).toBe("×");
  });

  it("still dismisses", () => {
    const { container } = render(
      <TrialBannerDismiss dismissKey="trial-5">
        <span>5 days left of your free trial.</span>
      </TrialBannerDismiss>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss the trial notice" }));
    expect(container.querySelector(".pbt-slot")).toBeNull();
  });
});
