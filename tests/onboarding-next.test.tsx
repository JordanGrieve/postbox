// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import OnboardingNext from "../components/mail/OnboardingNext";
import { onboardingProgress, type OnboardingFacts } from "../lib/onboarding";

/**
 * The phone's setup card is a strip of every step left (2 Dec 2026), and
 * its arrows move it one card at a time for anybody not swiping.
 *
 * happy-dom does no layout, so the strip's sizes are set by hand: a 300px
 * card in a 340px window onto a strip as wide as the cards. The swipe
 * itself is the browser's native scroll and is not code of ours to test.
 */

afterEach(cleanup);

const nothingDone = {
  hasFormTicket: false,
  hasAnyTicket: false,
  hasSentReply: false,
  autoReplyEnabled: false,
  hasPostalAddress: false,
  hasSubscriber: false,
  hasImportedList: false,
  hasSentNewsletter: false,
  hasTeammate: false,
  newslettersAvailable: true,
} satisfies OnboardingFacts;

function strip(cardWidth = 300) {
  const track = document.getElementById("pbo-next-steps") as HTMLOListElement;
  const cards = track.children.length;
  Object.defineProperty(track.firstElementChild, "offsetWidth", { value: cardWidth });
  Object.defineProperty(track, "clientWidth", { value: 340 });
  Object.defineProperty(track, "scrollWidth", { value: cards * (cardWidth + 12) });
  // vitest loads no CSS, so the gap is set inline: without it the step
  // would be the card alone, and a move() that forgot the gap would pass.
  track.style.columnGap = "12px";
  const scrollBy = vi.spyOn(track, "scrollBy").mockImplementation(() => {});
  return { track, scrollBy };
}

describe("the phone's setup strip", () => {
  it("has a card for every step left, the next one first", () => {
    const progress = onboardingProgress(nothingDone, {
      inboundEmail: "bakery-k3f9@inbound.postbox.help",
    });
    render(<OnboardingNext progress={progress} />);
    const links = screen.getAllByRole("link", { name: /^Do it: / });
    expect(links.map((a) => a.getAttribute("aria-label"))).toEqual(
      progress.steps.map((s) => `Do it: ${s.title}`),
    );
    expect(links[0]!.getAttribute("aria-label")).toBe(`Do it: ${progress.next!.title}`);
  });

  it("leaves out the steps already done", () => {
    const progress = onboardingProgress({
      ...nothingDone,
      hasAnyTicket: true,
      autoReplyEnabled: true,
    });
    render(<OnboardingNext progress={progress} />);
    expect(screen.queryByRole("link", { name: "Do it: Send yourself a test enquiry" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Do it: Turn on your auto-reply" })).toBeNull();
    expect(screen.getAllByRole("link", { name: /^Do it: / })[0]!.getAttribute("aria-label"))
      .toBe("Do it: Answer your first enquiry");
  });

  it("moves one card at a time, and not past either end", () => {
    render(<OnboardingNext progress={onboardingProgress(nothingDone)} />);
    const { track, scrollBy } = strip();
    const back = screen.getByRole("button", { name: "Show the previous step" });
    const forward = screen.getByRole("button", { name: "Show the next step" });

    // At the start, back does nothing.
    expect(back.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(back);
    expect(scrollBy).not.toHaveBeenCalled();

    fireEvent.click(forward);
    // One card and the gap after it.
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 312 });
    // The press says what it brought into view: focus stays on the arrow.
    expect(screen.getByRole("status").textContent).toBe(
      "Answer your first enquiry, 2 of 8",
    );

    // Somewhere in the middle, both ways are open.
    track.scrollLeft = 312;
    fireEvent.scroll(track);
    expect(back.getAttribute("aria-disabled")).toBe("false");
    expect(forward.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(back);
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -312 });
    expect(screen.getByRole("status").textContent).toBe(
      "Send yourself a test enquiry, 1 of 8",
    );

    // At the end, forward does nothing.
    track.scrollLeft = track.scrollWidth - track.clientWidth;
    fireEvent.scroll(track);
    expect(forward.getAttribute("aria-disabled")).toBe("true");
    scrollBy.mockClear();
    fireEvent.click(forward);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("keeps 'Don't show this again' clear of 'See every step'", () => {
    /*
      The dismiss button grows its hit area upward with a negative inset,
      and "See every step" ends exactly where the dismiss's top margin
      begins. With 6px of margin under a 7px reach, a tap on the link's
      bottom row hid the checklist for good (review of PR 44).
    */
    const css = readFileSync(
      join(process.cwd(), "components/mail/onboarding.css"),
      "utf8",
    );
    const margin = css.match(/\.pbo-phone \.pbo-dismiss \{\s*margin: (\d+)px/);
    const reach = css.match(/\.pbo-dismiss::after \{[^}]*inset: -(\d+)px/);
    expect(margin, "no margin rule for the phone's dismiss").not.toBeNull();
    expect(reach, "no grown hit area on the dismiss").not.toBeNull();
    expect(Number(margin![1])).toBeGreaterThan(Number(reach![1]));
  });

  it("has no arrows when there is one step left", () => {
    const progress = onboardingProgress({
      ...nothingDone,
      hasAnyTicket: true,
      hasSentReply: true,
      autoReplyEnabled: true,
      hasPostalAddress: true,
      hasSubscriber: true,
      hasImportedList: true,
      hasSentNewsletter: true,
    });
    render(<OnboardingNext progress={progress} />);
    expect(screen.getAllByRole("link", { name: /^Do it: / })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Show the/ })).toBeNull();
  });
});
