// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LOCAL_DRAFT_PREFIX } from "../lib/use-local-draft";

/**
 * Signing out clears the unsent text kept on this device (3 Dec 2026).
 *
 * lib/use-local-draft.ts keeps an unsent reply or newsletter in localStorage
 * so a reload or a dropped connection cannot lose it. That text is customer
 * data. On a shared computer the next person to sign in is not entitled to
 * it, so AuditedSignOutButton, the only way to sign out, clears it first.
 */

const signOut = vi.fn<(opts: { redirectUrl: string }) => Promise<void>>();
vi.mock("@clerk/nextjs", () => ({ useClerk: () => ({ signOut }) }));

const { default: AuditedSignOutButton } = await import("../components/AuditedSignOutButton");

const DRAFT = `${LOCAL_DRAFT_PREFIX}ws1:user1:reply:42`;
const OTHER = "pb:onboarding-dismissed";

beforeEach(() => {
  window.localStorage.clear();
  signOut.mockReset();
  signOut.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signing out", () => {
  it("clears kept drafts before Clerk signs out, and nothing else", async () => {
    window.localStorage.setItem(DRAFT, JSON.stringify({ text: "Dear Margarethe" }));
    window.localStorage.setItem(OTHER, "1");
    let draftAtSignOut: string | null = "unset";
    signOut.mockImplementation(async () => {
      draftAtSignOut = window.localStorage.getItem(DRAFT);
    });

    render(<AuditedSignOutButton>Log out</AuditedSignOutButton>);
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    // Gone by the time Clerk navigates away, not after.
    expect(draftAtSignOut).toBeNull();
    expect(window.localStorage.getItem(DRAFT)).toBeNull();
    // A preference that is not a draft stays.
    expect(window.localStorage.getItem(OTHER)).toBe("1");
  });

  /*
    A draft is stored first in both cases, so the throwing call is really
    reached. The first version of this test began with storage empty, so the
    stubs were never called and it passed with every try/catch removed
    (release review, 3 Dec 2026).
  */
  it("still signs out when removing a draft throws", async () => {
    window.localStorage.setItem(DRAFT, JSON.stringify({ text: "Dear Margarethe" }));
    // The instance, not Storage.prototype: happy-dom's localStorage does not
    // go through the prototype, so a prototype stub is never called.
    const remove = vi.spyOn(window.localStorage, "removeItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });

    render(<AuditedSignOutButton>Log out</AuditedSignOutButton>);
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    expect(remove, "the throwing path was never reached").toHaveBeenCalled();
  });

  it("still signs out when listing the drafts throws", async () => {
    window.localStorage.setItem(DRAFT, JSON.stringify({ text: "Dear Margarethe" }));
    const key = vi.spyOn(window.localStorage, "key").mockImplementation(() => {
      throw new Error("storage disabled");
    });

    render(<AuditedSignOutButton>Log out</AuditedSignOutButton>);
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    expect(key, "the throwing path was never reached").toHaveBeenCalled();
  });
});
