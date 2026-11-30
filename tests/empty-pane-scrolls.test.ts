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

/** Every declaration block whose selector list is exactly `selector`. */
function blocks(selector: string): string[] {
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const i = css.indexOf(selector + " {", at);
    if (i < 0) return out;
    const open = css.indexOf("{", i);
    out.push(css.slice(open + 1, css.indexOf("}", open)));
    at = open;
  }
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
