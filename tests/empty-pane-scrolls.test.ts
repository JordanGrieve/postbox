import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The empty thread pane holds the setup checklist on desktop and iPad.
 *
 * It centred its content with `justify-content: center` inside a card with
 * `overflow: hidden`. The checklist is taller than a laptop window, and a
 * centred child that overflows is pushed past BOTH edges, so the heading and
 * the last steps were cut off with nothing to scroll (Jordan, 30 Nov 2026:
 * "its going off the screen"). Measured in the mail harness with the shell
 * held to 360px: the old rules put the card's top 24px above the pane.
 */
const css = readFileSync(join(process.cwd(), "app/mail.css"), "utf8");

/**
 * Every declaration block whose selector line is exactly `selector`.
 *
 * Whole lines, not substrings: ".pbm-thread--empty {" is also the tail of
 * ".pbm .pbm-thread--empty {", and a substring match let the desktop
 * override's declaration satisfy the base rule's check (CodeRabbit, PR 38).
 */
function blocks(selector: string): string[] {
  const out: string[] = [];
  const lines = css.split("\n");
  lines.forEach((line, n) => {
    if (line.trim() !== `${selector} {`) return;
    const rest = lines.slice(n + 1).join("\n");
    out.push(rest.slice(0, rest.indexOf("}")));
  });
  return out;
}

describe("the empty thread pane", () => {
  it("scrolls rather than clipping what it holds", () => {
    const base = blocks(".pbm-thread--empty").join("");
    expect(base).toContain("overflow-y: auto");
    // The card rule at the top of mail.css sets overflow: hidden on every
    // thread pane at 769px and up, and outranks the base rule above.
    expect(blocks(".pbm .pbm-thread--empty").join("")).toContain("overflow-y: auto");
  });

  it("does not centre with justify-content, which pushes an overflow past the top", () => {
    const base = blocks(".pbm-thread--empty").join("");
    expect(base).not.toContain("justify-content: center");
    // Auto margins centre it instead, and fall to zero when it overflows.
    expect(blocks(".pbm-thread--empty > :first-child").join("")).toContain("margin-top: auto");
    expect(blocks(".pbm-thread--empty > :last-child").join("")).toContain("margin-bottom: auto");
  });
});
