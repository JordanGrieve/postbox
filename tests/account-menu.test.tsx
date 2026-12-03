// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MailCountsDTO } from "../components/mail/types";

/**
 * The account menu at the foot of the navigation (28 Nov 2026 review).
 *
 *  - A disclosure, not half an ARIA menu: no role="menu" or menuitem with
 *    none of the arrow-key behaviour those roles promise.
 *  - Escape closes it and gives focus back to the button.
 *  - Help inside the app (3.3.5): the FAQ and an email to Postbox.
 *  - Closing "Report a bug" returns focus to the account button; the row
 *    that opened it no longer exists to take it.
 *  - Sending a report moves focus to Done, and the thanks is said from a
 *    region that was already in the dialog.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));
vi.mock("@/components/AuditedSignOutButton", () => ({
  default: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <button type="button" className={className}>
      {children}
    </button>
  ),
}));

import MailNavShell from "../components/mail/MailNavShell";

const counts = { inbox: 3, closed: 1 } satisfies MailCountsDTO;

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  // happy-dom's <dialog> has no showModal/close of its own in every version;
  // give it the two the shared Modal calls, with the close event it waits for.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <MailNavShell
      workspaceName="Open Door Bakery"
      userLabel="emma@opendoorbakery.co.uk"
      counts={counts}
      billing={null}
      contactEmail="hello@postbox.help"
    />,
  );
}

const trigger = () => screen.getByRole("button", { name: /Account menu for/ });

describe("the account menu is a disclosure", () => {
  it("claims no menu roles", () => {
    const { container } = show();
    expect(trigger().hasAttribute("aria-haspopup")).toBe(false);
    fireEvent.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[role="menu"], [role="menuitem"]')).toBeNull();
    // aria-controls names the group it opens.
    const id = trigger().getAttribute("aria-controls");
    expect(id && document.getElementById(id)).toBeTruthy();
  });

  it("Escape closes it and puts focus back on the button", () => {
    show();
    fireEvent.click(trigger());
    screen.getByRole("link", { name: "Help & FAQ" }).focus();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger());
  });

  it("offers help and a way to reach Postbox beside Report a bug", () => {
    show();
    fireEvent.click(trigger());
    expect(screen.getByRole("link", { name: "Help & FAQ" }).getAttribute("href")).toBe("/faq");
    expect(screen.getByRole("link", { name: "Email Postbox" }).getAttribute("href")).toBe(
      "mailto:hello@postbox.help",
    );
    expect(screen.getByRole("button", { name: "Report a bug" })).toBeTruthy();
  });

  it("offers the setup checklist, which a phone and a dismissal both hid", () => {
    show();
    fireEvent.click(trigger());
    expect(screen.getByRole("link", { name: "Getting started" }).getAttribute("href")).toBe(
      "/getting-started",
    );
  });
});

describe("the role under the name", () => {
  // Every non-admin read "Owner" until 28 Nov 2026, teammates included.
  it("says Owner for the owner and Team member for a teammate", () => {
    const { unmount } = render(
      <MailNavShell
        workspaceName="Open Door Bakery"
        userLabel="emma@opendoorbakery.co.uk"
        role="owner"
        counts={counts}
        billing={null}
        contactEmail="hello@postbox.help"
      />,
    );
    expect(document.querySelector(".pbm-account-role")?.textContent).toBe("Owner");
    unmount();
    render(
      <MailNavShell
        workspaceName="Open Door Bakery"
        userLabel="sam@opendoorbakery.co.uk"
        role="member"
        counts={counts}
        billing={null}
        contactEmail="hello@postbox.help"
      />,
    );
    expect(document.querySelector(".pbm-account-role")?.textContent).toBe("Team member");
  });

  it("guesses nothing when the role is not known", () => {
    show();
    expect(document.querySelector(".pbm-account-role")).toBeNull();
  });
});

describe("Report a bug", () => {
  it("gives focus back to the account button when it closes", () => {
    show();
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    // The menu row that opened it is gone.
    expect(screen.queryByRole("button", { name: "Report a bug" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close report a bug" }));
    expect(document.activeElement).toBe(trigger());
  });

  it("once sent, says so from a region already in the dialog and puts focus on Done", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    show();
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    const dialog = document.querySelector("dialog")!;
    const regions = [...dialog.querySelectorAll('[role="status"]')];
    expect(regions.length, "no status region in the dialog before sending").toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("What went wrong?"), { target: { value: "The send button vanished." } });
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));

    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Done"));
    const spoken = regions.find((r) => /been sent/.test(r.textContent ?? ""));
    expect(spoken, "the thanks did not come from a region that was already there").toBeTruthy();
  });

  /*
    NVDA 2026.3, 2 Dec 2026: Send was `disabled` while empty and while
    sending. Sending said "unavailable" and dropped focus to the dialog,
    and an empty form's Tab skipped Send and left the dialog, so a
    screen-reader user was never told it existed.
  */
  function openReport() {
    show();
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    return {
      field: screen.getByLabelText("What went wrong?") as HTMLTextAreaElement,
      send: screen.getByRole("button", { name: "Send report" }) as HTMLButtonElement,
    };
  }

  it("Send is in the tab order before anything is written, marked aria-disabled rather than disabled", () => {
    const { send } = openReport();
    expect(send.disabled, "a disabled Send is skipped by Tab").toBe(false);
    expect(send.getAttribute("aria-disabled")).toBe("true");
  });

  it("pressing Send with nothing written says why, from a region already there, and puts focus on the field", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { field, send } = openReport();
    const alerts = [...document.querySelectorAll("dialog [role='alert']")];
    expect(alerts.length, "no alert region in the dialog before the press").toBeGreaterThan(0);

    send.focus();
    fireEvent.click(send);

    expect(fetchMock, "an empty report went out").not.toHaveBeenCalled();
    const said = alerts.find((a) => a.textContent === "Write what went wrong first.");
    expect(said, "the refusal was not said, or not from a region that was already there").toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(said!.id);

    // Writing answers it: the refusal goes and Send is live.
    fireEvent.change(field, { target: { value: "The send button vanished." } });
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(send.hasAttribute("aria-disabled")).toBe(false);
  });

  it("keeps focus on Send while it sends, and a second press sends nothing more", async () => {
    let release!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (release = r)));
    vi.stubGlobal("fetch", fetchMock);
    const { field, send } = openReport();
    fireEvent.change(field, { target: { value: "The send button vanished." } });

    send.focus();
    fireEvent.click(send);
    await vi.waitFor(() => expect(send.textContent).toBe("Sending…"));
    expect(send.disabled, "a disabled button gives its focus away").toBe(false);
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(send);

    fireEvent.click(send);
    expect(fetchMock, "a press mid-send sent the report twice").toHaveBeenCalledTimes(1);

    release(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Done"));
  });

  it("an aria-disabled .stg-button looks like a disabled one, and does not glow on hover", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(/\.stg-button:disabled,\s*\.stg-button\[aria-disabled="true"\]\s*\{[^}]*opacity:\s*0\.5/);
    expect(css).toMatch(/\.stg-button:hover:not\(:disabled, \[aria-disabled="true"\]\)/);
  });
});
