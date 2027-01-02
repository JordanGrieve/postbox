// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { signedInHint } from "../lib/use-signed-in";
import AccountActions from "../components/marketing/AccountActions";
import MarketingMenu from "../components/marketing/MarketingMenu";

/**
 * The public pages' buttons for somebody already signed in (2 Jan 2027).
 * The signed-in menu links to the help page, and the bar there, on pricing and
 * on contact went on offering "Sign in" and a free trial.
 */

// Says which links the router handles, rather than the browser.
vi.mock("next/link", () => ({
  default: ({ prefetch, ...rest }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a {...rest} data-router={String(prefetch)} />
  ),
}));

const TRIAL = { trialHref: "/sign-up", trialLabel: "Start free trial" };
const SIGNED_IN = "__client_uat=1767350000";

const setCookie = (cookie: string) => {
  document.cookie = `${cookie}; path=/`;
};
const buttons = (root: ParentNode) =>
  [...root.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
  for (const name of ["__client_uat", "__client_uat_abc123"]) {
    document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }
});

describe("what the cookie says", () => {
  it.each([
    ["signed in", SIGNED_IN, true],
    ["signed in, beside other cookies", `theme=dark; ${SIGNED_IN}; a=b`, true],
    ["signed in, on an instance that adds a suffix", "__client_uat_abc123=1767350000", true],
    ["signed in under one name and out under the other", "__client_uat=0; __client_uat_abc123=1767350000", true],
    ["signed out, which Clerk writes as 0", "__client_uat=0", false],
    ["never signed in", "", false],
    ["only somebody else's cookies", "my__client_uat=1; __client_uatx=1", false],
    ["an empty value", "__client_uat=", false],
    ["a value that isn't a time", "__client_uat=yes", false],
  ])("%s", (_, cookies, expected) => {
    expect(signedInHint(cookies)).toBe(expected);
  });
});

describe("the buttons", () => {
  it("are the way back to the inbox, and nothing else, when signed in", () => {
    setCookie(SIGNED_IN);
    const { container } = render(<AccountActions {...TRIAL} />);
    expect(buttons(container)).toEqual([["Dashboard", "/inbox"]]);
  });

  it("the way back is a real page load, where Clerk can renew a session", () => {
    // The router's own request can't, and was answered with the sign-in page.
    setCookie(SIGNED_IN);
    const { container } = render(<AccountActions {...TRIAL} />);
    expect(container.querySelector("a")!.hasAttribute("data-router")).toBe(false);
    cleanup();
    setCookie("__client_uat=0");
    const signedOut = render(<AccountActions {...TRIAL} />).container;
    expect(signedOut.querySelectorAll("a[data-router]")).toHaveLength(2);
  });

  it("are Sign in and the trial when signed out", () => {
    const { container } = render(<AccountActions {...TRIAL} />);
    expect(buttons(container)).toEqual([
      ["Sign in", "/sign-in"],
      ["Start free trial", "/sign-up"],
    ]);
  });

  it("are the signed-out pair in the page as built, which everybody is sent", () => {
    setCookie(SIGNED_IN);
    const html = renderToString(<AccountActions {...TRIAL} />);
    expect(html).toContain("Sign in");
    expect(html).not.toContain("Dashboard");
  });

  it("change when the tab is looked at again after signing in or out in another", () => {
    const { container } = render(<AccountActions {...TRIAL} />);
    setCookie(SIGNED_IN);
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(buttons(container)).toEqual([["Dashboard", "/inbox"]]);
    setCookie("__client_uat=0");
    act(() => void window.dispatchEvent(new Event("pageshow")));
    expect(buttons(container).map(([label]) => label)).toEqual(["Sign in", "Start free trial"]);
  });

  it("are the same in the phone menu, which still closes when one is pressed", () => {
    setCookie(SIGNED_IN);
    render(<MarketingMenu {...TRIAL} />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const panel = document.querySelector<HTMLElement>(".home-menu")!;
    const actions = panel.querySelector<HTMLElement>(".home-menu-actions")!;
    expect(buttons(actions)).toEqual([["Dashboard", "/inbox"]]);
    fireEvent.click(screen.getByText("Dashboard"));
    expect(panel.dataset.open).toBe("false");
  });
});
