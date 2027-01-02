// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";

/**
 * /getting-started/business as somebody fills it in (2 Jan 2027). Most of it
 * arrives answered, so what is tested hardest is what is sent when nothing is
 * touched, and where focus goes when something is refused.
 */

const h = vi.hoisted(() => ({
  push: vi.fn(),
  save: vi.fn<
    typeof import("../app/(dashboard)/getting-started/business/actions").saveSetupAnswersAction
  >(),
  skip: vi.fn<
    typeof import("../app/(dashboard)/getting-started/business/actions").skipSetupQuestionsAction
  >(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("../app/(dashboard)/getting-started/business/actions", () => ({
  saveSetupAnswersAction: h.save,
  skipSetupQuestionsAction: h.skip,
}));

import SetupQuestions from "../app/(dashboard)/getting-started/business/SetupQuestions";
import { DEFAULT_BODY, DEFAULT_OUT_OF_HOURS_BODY } from "../lib/auto-reply";
import { DEFAULT_BUSINESS_HOURS } from "../lib/business-hours";

type Props = React.ComponentProps<typeof SetupQuestions>;

/** What an owner sees the first time. */
const FIRST = {
  name: "Open Door Bakery",
  siteBuilder: null,
  hours: DEFAULT_BUSINESS_HOURS,
  timezone: null,
  autoReply: true,
  message: DEFAULT_BODY,
  closedMessage: DEFAULT_OUT_OF_HOURS_BODY,
  postalAddress: "",
  firstTime: true,
} satisfies Props;

const show = (over: Partial<Props> = {}) => render(<SetupQuestions {...FIRST} {...over} />);
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const save = () => press("Save and go to my inbox");
const name = () => screen.getByLabelText<HTMLInputElement>("What’s your business called?");

beforeEach(() => {
  vi.clearAllMocks();
  h.save.mockResolvedValue({ ok: true });
  h.skip.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the first visit", () => {
  it("can be saved without touching anything, and lands in the inbox", async () => {
    show();
    await save();
    expect(h.save).toHaveBeenCalledExactlyOnceWith({
      name: "Open Door Bakery",
      siteBuilder: null,
      hours: DEFAULT_BUSINESS_HOURS,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      autoReply: true,
      postalAddress: "",
    });
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/inbox");
  });

  /*
    The first box on a phone ends in a Go key. With a submit button, Go presses
    it, and saved every answer below, the automatic reply's Yes among them,
    before it had been seen. With none it submits the form itself, which puts
    the answers, the postal address among them, in the page's address.
  */
  it("Enter in a box neither saves nor leaves", () => {
    const { container } = show();
    expect(container.querySelectorAll("form button").length).toBeGreaterThanOrEqual(9);
    expect(container.querySelector("form button:not([type=button]), form input[type=submit]")).toBeNull();
    // False is "stopped": the browser does not go anywhere.
    expect(fireEvent.submit(container.querySelector("form")!)).toBe(false);
    expect(h.save).not.toHaveBeenCalled();
  });

  it("takes no answers until the page is running, or they would be shown and not sent", () => {
    const sent = document.createElement("div");
    sent.innerHTML = renderToString(<SetupQuestions {...FIRST} />);
    expect(sent.querySelector("form")!.hasAttribute("inert")).toBe(true);
    const { container } = show();
    expect(container.querySelector("form")!.hasAttribute("inert")).toBe(false);
  });

  it("offers the time zone the browser is in, which is not always London", async () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...real.call(this), timeZone: "Pacific/Auckland" };
    });
    show();
    expect(screen.getByLabelText<HTMLSelectElement>("Time zone").value).toBe("Pacific/Auckland");
    await save();
    expect(h.save.mock.calls[0]![0]).toMatchObject({ timezone: "Pacific/Auckland" });
  });

  it("shows the message Yes sends, in the client's own name, and not when it is No", async () => {
    show();
    const yes = screen.getByRole<HTMLInputElement>("radio", { name: "Yes, send this for me" });
    expect(yes.checked).toBe(true);
    expect(screen.getByText(/Thanks for getting in touch/).textContent).toContain("— Open Door Bakery");
    expect(screen.getByText(/While you’re closed/)).toBeTruthy();

    fireEvent.change(name(), { target: { value: "Mill Lane Bakery" } });
    expect(screen.getByText(/Thanks for getting in touch/).textContent).toContain("— Mill Lane Bakery");

    fireEvent.click(screen.getByRole("radio", { name: "No, I’ll answer them myself" }));
    expect(screen.queryByText(/Thanks for getting in touch/)).toBeNull();
    expect(screen.queryByText(/While you’re closed/)).toBeNull();
    await save();
    expect(h.save.mock.calls[0]![0]).toMatchObject({ autoReply: false, name: "Mill Lane Bakery" });
  });

  it("does not describe a closed message somebody has rewritten or taken out", () => {
    show({ closedMessage: "We’re shut. Ring Emma." });
    expect(screen.queryByText(/While you’re closed/)).toBeNull();
    cleanup();
    show({ closedMessage: null });
    expect(screen.queryByText(/While you’re closed/)).toBeNull();
  });

  it("Skip for now saves no answers, is remembered, and goes to the inbox", async () => {
    show();
    await press("Skip for now");
    expect(h.save).not.toHaveBeenCalled();
    expect(h.skip).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/inbox");
  });
});

describe("what is asked", () => {
  it("not the postal address, on a plan with no newsletters to print it on", async () => {
    show({ postalAddress: null });
    expect(screen.queryByLabelText(/postal address/)).toBeNull();
    await save();
    expect(h.save.mock.calls[0]![0]).not.toHaveProperty("postalAddress");
  });

  it("the website, which the connecting page then opens on", async () => {
    show();
    fireEvent.change(screen.getByLabelText("What’s your website built with?"), { target: { value: "wix" } });
    await save();
    expect(h.save.mock.calls[0]![0]).toMatchObject({ siteBuilder: "wix" });
  });

  it("the days and times", async () => {
    show();
    const days = within(screen.getByRole("group", { name: "When are you open?" }));
    fireEvent.click(days.getByRole("button", { name: "Sat" }));
    fireEvent.click(days.getByRole("button", { name: "Mon" }));
    fireEvent.change(screen.getByLabelText("Opens"), { target: { value: "08:30" } });
    await save();
    const { hours } = h.save.mock.calls[0]![0] as { hours: { days: number[]; start: string; end: string } };
    expect([...hours.days].sort()).toEqual([2, 3, 4, 5, 6]);
    expect(hours.start).toBe("08:30");
  });
});

describe("coming back later", () => {
  it("shows what was said before, and offers Cancel rather than Skip", () => {
    show({
      firstTime: false,
      siteBuilder: "squarespace",
      timezone: "Europe/Dublin",
      autoReply: false,
      postalAddress: "12 Mill Lane",
    });
    expect(screen.getByLabelText<HTMLSelectElement>("What’s your website built with?").value).toBe("squarespace");
    expect(screen.getByLabelText<HTMLSelectElement>("Time zone").value).toBe("Europe/Dublin");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /^No/ }).checked).toBe(true);
    expect(screen.getByLabelText<HTMLTextAreaElement>("What’s your postal address?").value).toBe("12 Mill Lane");
    expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
    expect(screen.getByRole("link", { name: "Cancel" }).getAttribute("href")).toBe("/getting-started");
  });
});

describe("when something is wrong", () => {
  it("a blank name is said, tied to its box, and focused, with nothing sent", async () => {
    show();
    fireEvent.change(name(), { target: { value: "  " } });
    await save();
    expect(h.save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(name());
    expect(name().getAttribute("aria-invalid")).toBe("true");
    const said = document.getElementById(name().getAttribute("aria-describedby")!)!;
    expect(said.getAttribute("role")).toBe("alert");
    expect(said.textContent).toBe("Your business needs a name.");
  });

  it("no open days is said beside the hours, and focus goes there", async () => {
    show({ hours: { ...DEFAULT_BUSINESS_HOURS, days: [] } });
    await save();
    expect(h.save).not.toHaveBeenCalled();
    const opens = screen.getByLabelText("Opens");
    expect(document.activeElement).toBe(opens);
    expect(document.getElementById(opens.getAttribute("aria-describedby")!)!.textContent).toMatch(/at least one day/);
    expect(name().getAttribute("aria-invalid")).toBeNull();
  });

  it("the server's own refusal is said, focused, and leaves everything as typed", async () => {
    h.save.mockResolvedValue({ ok: false, field: null, error: "Not recorded." });
    show();
    fireEvent.change(name(), { target: { value: "Mill Lane Bakery" } });
    await save();
    expect(h.push).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Not recorded.");
    expect(name().value).toBe("Mill Lane Bakery");
  });

  it("no answer from Postbox is said too, for Save and for Skip", async () => {
    h.save.mockRejectedValue(new Error("Failed to fetch"));
    h.skip.mockRejectedValue(new Error("Failed to fetch"));
    show();
    for (const button of ["Save and go to my inbox", "Skip for now"]) {
      await press(button);
      expect(document.activeElement?.textContent, button).toMatch(/^Postbox didn’t answer, so we can’t tell/);
    }
    expect(h.push).not.toHaveBeenCalled();
  });

  it("a second press while the first is on its way sends nothing more", async () => {
    h.save.mockReturnValue(new Promise(() => {}));
    show();
    await save();
    await press("One moment…");
    await press("Skip for now");
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.skip).not.toHaveBeenCalled();
  });
});
