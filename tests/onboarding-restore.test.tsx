// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import OnboardingDismiss, { OnboardingRestore } from "../components/mail/OnboardingDismiss";

/**
 * "Don't show this again" can be taken back (28 Nov 2026).
 *
 * Until then the dismissal was permanent in that browser: nothing anywhere
 * brought the setup checklist back. /getting-started now carries
 * OnboardingRestore, which appears only while the checklist is hidden, puts
 * it back, and says so from a region that was already on the page.
 */

const KEY = "pb:onboarding-dismissed";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("dismissing and restoring", () => {
  it("offers nothing to restore when nothing was dismissed", () => {
    render(<OnboardingRestore />);
    expect(screen.queryByRole("button", { name: /Show these steps/ })).toBeNull();
  });

  it("brings the checklist back after 'Don't show this again'", () => {
    render(
      <>
        <OnboardingDismiss>
          <p>The checklist</p>
        </OnboardingDismiss>
        <OnboardingRestore />
      </>,
    );
    expect(screen.getByText("The checklist")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Don.t show this again/ }));
    expect(window.localStorage.getItem(KEY)).toBe("1");
    expect(screen.queryByText("The checklist")).toBeNull();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show these steps in my inbox again" }));
    });
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(screen.getByText("The checklist")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show these steps/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "These steps will show in your inbox again.",
    );
  });
});
