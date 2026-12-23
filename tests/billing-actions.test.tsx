// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, act, screen } from "@testing-library/react";

/**
 * The interactive parts of Settings → Billing (20 Nov 2026 design).
 *
 * Close workspace sends a request and then says so; it never claims anything
 * was closed. Choosing a plan posts only the plan id — the amount comes from
 * Stripe, never the browser — and follows the URL Stripe hands back.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => "/settings/billing",
  useSearchParams: () => new URLSearchParams(""),
}));

import {
  ChoosePlanButton,
  CloseWorkspaceRow,
} from "../app/(dashboard)/settings/billing/BillingActions";

let fetchMock: ReturnType<typeof vi.fn>;
const assign = vi.fn();

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign },
  });
  assign.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CloseWorkspaceRow", () => {
  it("asks first, sends the reason, and then says a request was sent", async () => {
    render(
      <dl>
        <CloseWorkspaceRow workspaceName="Open Door Bakery" email="emma@opendoorbakery.co.uk" />
      </dl>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close workspace Open Door Bakery" }));
    expect(screen.getByText(/Nothing is deleted until we’ve confirmed with you by email/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Closing the shop" } });
    // The region that will say it went is already here (28 Nov 2026): one
    // that mounts with its text is often not read out.
    const regionBefore = screen.getByRole("status");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Ask us to close it" }));
    });
    expect(screen.getByRole("status")).toBe(regionBefore);
    expect(document.activeElement, "focus fell to <body> with the button it was on").not.toBe(document.body);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/workspace/close-request");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ reason: "Closing the shop" });
    expect(screen.getByText("Request sent")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("emma@opendoorbakery.co.uk");
  });

  it("Cancel sends nothing", () => {
    render(
      <dl>
        <CloseWorkspaceRow workspaceName="Open Door Bakery" email="emma@opendoorbakery.co.uk" />
      </dl>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close workspace Open Door Bakery" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Request sent")).toBeNull();
  });
});

describe("ChoosePlanButton", () => {
  it("posts only the plan id and follows Stripe's URL", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/abc" }), { status: 200 }),
    );
    render(<ChoosePlanButton id="growth" name="Growth" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Choose Growth" }));
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/billing/checkout");
    expect(JSON.parse(String(init.body))).toEqual({ plan: "growth" });
    expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/abc");
  });

  it("puts focus on the reason when checkout is refused", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "You already have a subscription." }), { status: 409 }),
    );
    render(<ChoosePlanButton id="growth" name="Growth" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Choose Growth" }));
    });
    expect(screen.getByRole("alert").textContent).toBe("You already have a subscription.");
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    expect(assign).not.toHaveBeenCalled();
  });

  /** Holds each plan's checkout open until the test answers it. */
  function heldCheckouts() {
    const answer: Record<string, () => void> = {};
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve) => {
          const { plan } = JSON.parse(String(init.body)) as { plan: string };
          answer[plan] = () =>
            resolve(new Response(JSON.stringify({ url: `https://checkout.stripe.com/${plan}` }), { status: 200 }));
        }),
    );
    render(
      <>
        <ChoosePlanButton id="starter" name="Starter" />
        <ChoosePlanButton id="growth" name="Growth" />
      </>,
    );
    return answer;
  }

  it("goes to the plan pressed last, whichever answer comes back first", async () => {
    const answer = heldCheckouts();
    fireEvent.click(screen.getByRole("button", { name: "Choose Starter" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose Growth" }));
    await act(async () => answer.growth());
    await act(async () => answer.starter());
    expect(assign.mock.calls).toEqual([["https://checkout.stripe.com/growth"]]);
  });

  it("counts pressing the first plan again while it is still opening", async () => {
    const answer = heldCheckouts();
    const starter = screen.getByRole("button", { name: "Choose Starter" });
    fireEvent.click(starter);
    fireEvent.click(screen.getByRole("button", { name: "Choose Growth" }));
    fireEvent.click(starter);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => answer.growth());
    await act(async () => answer.starter());
    expect(assign.mock.calls).toEqual([["https://checkout.stripe.com/starter"]]);
  });
});
