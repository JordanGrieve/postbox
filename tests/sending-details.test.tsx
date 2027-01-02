// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

/**
 * Settings → Website & email → Sending: setting up the shop's own address,
 * pressed and typed into. tests/settings-views-render.test.tsx draws each state
 * for the browser probes.
 */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => "/settings/website",
  useSearchParams: () => new URLSearchParams(""),
}));

import SendingDetails from "../app/(dashboard)/settings/website/SendingDetails";
import type { SendingDomainView } from "../lib/sending-domain";
import { DNS_RECORDS, foundFirst, sendingDomain } from "./sending-domain-view";

const OURS = "Open Door Bakery <replies@postbox.help>";
const THEIRS = "Open Door Bakery <hello@shop.example.com>";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  refresh.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (stored: SendingDomainView | null, mayAdd = true) =>
  render(
    <SendingDetails name="Open Door Bakery" postboxAddress="replies@postbox.help" mayAdd={mayAdd} stored={stored} />,
  );

const answer = (domain: SendingDomainView) => Response.json({ ok: true, domain });
const button = (name: string) => screen.getByRole("button", { name });
const press = (el: HTMLElement) =>
  act(async () => {
    fireEvent.click(el);
  });
const field = () => screen.getByLabelText(/^Your (replies|emails) come from$/);
const type = (value: string) => fireEvent.change(field(), { target: { value } });
/** "METHOD /url" of every request so far. */
const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`);

describe("before there is one", () => {
  it("shows Postbox's address, and takes the shop's", async () => {
    show(null);
    expect(screen.getByText(OURS)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();

    await press(button("Use your own address"));
    expect(document.activeElement).toBe(field());
    type("hello@shop.example.com");
    fetchMock.mockResolvedValueOnce(answer(sendingDomain()));
    await press(button("Save"));

    expect(calls()).toEqual(["PUT /api/workspace/sender"]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ address: "hello@shop.example.com" });
    // Ours is still the one in use, and the records are there to add.
    expect(screen.getByText(OURS)).toBeTruthy();
    expect(screen.getByText(/^hello@shop\.example\.com takes over as soon as its records are found/)).toBeTruthy();
    expect(screen.getByText("Records for shop.example.com")).toBeTruthy();
    // The button that had focus is gone, so focus is on what it changed.
    expect(document.activeElement?.textContent).toContain(OURS);
    expect(refresh).toHaveBeenCalled();
  });

  it("says why an address is refused, at the field, and keeps what was typed", async () => {
    show(null);
    await press(button("Use your own address"));
    type("bakery@gmail.com");
    fetchMock.mockResolvedValueOnce(Response.json({ error: "Use one from your own website." }, { status: 400 }));
    await press(button("Save"));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Use one from your own website.");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(document.activeElement).toBe(field());
    expect((field() as HTMLInputElement).value).toBe("bakery@gmail.com");
  });

  it("is only read on a trial, unless one already works", () => {
    show(null, false);
    expect(screen.getByText(OURS)).toBeTruthy();
    expect(screen.getByText("You can use your own address once you’re on a plan.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();

    cleanup();
    show(sendingDomain({ status: "verified" }), false);
    expect(screen.getByText(THEIRS)).toBeTruthy();
    expect(button("Change your address")).toBeTruthy();
  });
});

describe("waiting for the records", () => {
  it("lists each one, whether it is found, and a Copy button named for what it copies", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show(sendingDomain({ records: foundFirst(1) }));

    const records = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(records).toHaveLength(4);
    expect(records.map((r) => /Found|Not found yet/.exec(r.textContent ?? "")?.[0])).toEqual([
      "Found",
      "Not found yet",
      "Not found yet",
      "Not found yet",
    ]);
    expect(records.map((r) => r.textContent?.includes("Priority10"))).toEqual([false, true, false, false]);

    await press(button("Copy the name of record 1"));
    await press(button("Copy the value of record 2"));
    expect(writeText.mock.calls).toEqual([[DNS_RECORDS[0]!.name], [DNS_RECORDS[1]!.value]]);
    // Said, because the button's name does not change with its words.
    expect(screen.getAllByText("Copied").map((el) => el.getAttribute("role"))).toEqual(["status", "status"]);
  });

  it("offers to add them at the DNS provider only when it can", () => {
    show(sendingDomain());
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Add these where your domain is managed, usually where you bought it.")).toBeTruthy();

    cleanup();
    show(sendingDomain({ dnsProvider: "godaddy" }));
    const link = screen.getByRole("link", { name: /^Add them at GoDaddy\s\(opens in a new tab\)$/ });
    expect(link.getAttribute("href")).toBe("/api/workspace/sender/connect");
    // It ends at Resend, with no way back, so this page has to stay open.
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("checks once at a time, and says what it found", async () => {
    show(sendingDomain());
    let found: (res: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (found = resolve)));
    const check = button("Check now");
    check.focus();
    await press(check);

    expect(check.textContent).toBe("Checking…");
    expect(check.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(check);
    await press(check);
    expect(calls()).toEqual(["POST /api/workspace/sender/check"]);

    await act(async () => found(answer(sendingDomain({ records: foundFirst(2) }))));
    expect(screen.getByText("Found 2 of 4 records. New ones can take a few hours to show up.").getAttribute("role")).toBe(
      "status",
    );
    expect(screen.getAllByText("Found")).toHaveLength(2);
    expect(document.activeElement).toBe(button("Check now"));
  });

  it("starts using the address when they are all there, and focus is not lost", async () => {
    show(sendingDomain());
    fetchMock.mockResolvedValueOnce(answer(sendingDomain({ status: "verified", records: foundFirst(4) })));
    const check = button("Check now");
    check.focus();
    await press(check);

    expect(screen.getByText(THEIRS)).toBeTruthy();
    expect(screen.queryByText("Records for shop.example.com")).toBeNull();
    const said = screen.getByText("Your emails now come from hello@shop.example.com.");
    expect(said.getAttribute("role")).toBe("status");
    expect(document.activeElement).toBe(said);
  });

  it("says so when it could not check", async () => {
    show(sendingDomain());
    fetchMock.mockResolvedValueOnce(Response.json({ error: "We couldn’t check just now." }, { status: 503 }));
    await press(button("Check now"));
    expect(screen.getByRole("alert").textContent).toBe("We couldn’t check just now.");
    expect(button("Check now").getAttribute("aria-disabled")).toBe("false");
  });

  it("asks before removing it", async () => {
    show(sendingDomain());
    await press(button("Remove hello@shop.example.com"));
    const dialog = screen.getByRole("dialog", { name: "Remove hello@shop.example.com?" });
    expect(dialog.textContent).toContain("Your emails carry on coming from Postbox’s address.");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    await press(within(dialog).getByRole("button", { name: "Remove" }));
    expect(calls()).toEqual(["DELETE /api/workspace/sender"]);
    expect(screen.getByText("Removed. Your emails come from Postbox’s address.")).toBeTruthy();
    expect(screen.queryByText("Records for shop.example.com")).toBeNull();
    expect(button("Use your own address")).toBeTruthy();
  });

  it("stays removed when a check begun before that is answered after it", async () => {
    show(sendingDomain());
    let found: (res: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (found = resolve)));
    await press(button("Check now"));
    await press(button("Remove hello@shop.example.com"));
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    await press(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect(calls()).toEqual(["POST /api/workspace/sender/check", "DELETE /api/workspace/sender"]);

    await act(async () => found(answer(sendingDomain({ status: "verified", records: foundFirst(4) }))));
    expect(screen.getByText(OURS)).toBeTruthy();
    expect(screen.queryByText(THEIRS)).toBeNull();
    expect(screen.getByText(/^Removed\./)).toBeTruthy();
  });

  it("does not go on saying Saved of one that has been removed", async () => {
    show(null);
    await press(button("Use your own address"));
    type("hello@shop.example.com");
    fetchMock.mockResolvedValueOnce(answer(sendingDomain()));
    await press(button("Save"));
    expect(screen.getByText("Saved.")).toBeTruthy();

    await press(button("Remove hello@shop.example.com"));
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    await press(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect(screen.getByText(/^Removed\./)).toBeTruthy();
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("has a way out when it has no records to show", () => {
    show(sendingDomain({ records: [] }));
    expect(
      screen.getByText("There are no records to show. Reload the page, or remove this and start again."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(button("Remove hello@shop.example.com")).toBeTruthy();
  });
});

describe("the name of the row", () => {
  it("speaks for replies alone until the shop's address is the one in use", () => {
    for (const stored of [null, sendingDomain(), sendingDomain({ status: "failed" })]) {
      show(stored);
      expect(screen.getByText("Your replies come from")).toBeTruthy();
      cleanup();
    }
    show(sendingDomain({ status: "verified" }));
    expect(screen.getByText("Your emails come from")).toBeTruthy();
  });
});

describe("working", () => {
  const working = sendingDomain({ status: "verified", records: foundFirst(4), workedBefore: true });

  it("shows theirs and no records, and changes the part before the @", async () => {
    show(working);
    expect(screen.getByText(THEIRS)).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();

    await press(button("Change your address"));
    type("orders@shop.example.com");
    fetchMock.mockResolvedValueOnce(answer({ ...working, address: "orders@shop.example.com" }));
    await press(button("Save"));
    expect(calls()).toEqual(["PUT /api/workspace/sender"]);
    expect(screen.getByText("Open Door Bakery <orders@shop.example.com>")).toBeTruthy();
    expect(screen.getByText("Saved.")).toBeTruthy();
    expect(document.activeElement).toBe(button("Change your address"));
  });

  it("goes back to Postbox's address after a yes", async () => {
    show(working);
    await press(button("Change your address"));
    await press(button("Remove hello@shop.example.com"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Your emails go back to coming from Postbox’s address.");
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    await press(within(dialog).getByRole("button", { name: "Remove" }));
    expect(calls()).toEqual(["DELETE /api/workspace/sender"]);
    expect(screen.getByText(OURS)).toBeTruthy();
    expect(document.activeElement).toBe(button("Use your own address"));
  });
});

describe("not working", () => {
  it.each([
    [true, "hello@shop.example.com has stopped working, so your emails come from Postbox’s address for now."],
    [false, "The records for hello@shop.example.com were never found, so your emails still come from Postbox’s address."],
  ])("says so, and shows ours (worked before: %s)", (workedBefore, sentence) => {
    show(sendingDomain({ status: "failed", workedBefore }));
    expect(screen.getByText(OURS)).toBeTruthy();
    expect(screen.getByText((text) => text.startsWith(sentence))).toBeTruthy();
    expect(screen.getAllByText("Not found")).toHaveLength(4);
    expect(button("Check again")).toBeTruthy();
    expect(button("Remove hello@shop.example.com")).toBeTruthy();
  });

  it("sends somebody to the records only when one is missing", () => {
    const CHECK = /Check that the records below are all still in place\.$/;
    show(sendingDomain({ status: "failed", workedBefore: true, records: foundFirst(3) }));
    expect(screen.getByText(CHECK)).toBeTruthy();
    for (const records of [foundFirst(4), []]) {
      cleanup();
      show(sendingDomain({ status: "failed", workedBefore: true, records }));
      expect(screen.getByText(/has stopped working/)).toBeTruthy();
      expect(screen.queryByText(CHECK)).toBeNull();
    }
  });

  it("still says so while Resend is looking again", () => {
    show(sendingDomain({ status: "pending", workedBefore: true }));
    expect(screen.getByText(/has stopped working/)).toBeTruthy();
    expect(screen.queryByText(/takes over as soon as/)).toBeNull();
  });
});
