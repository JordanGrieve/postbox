// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Pricing from "../app/pricing/page";
import { PLANS, formatPrice } from "../lib/pricing";
import { INBOX_RIVALS, aboutGbp, teamMonthlyUsd } from "../lib/competitor-prices";

/*
  ── WORDS THAT RAN TOGETHER (NVDA 2026.3 run, 2 Dec 2026) ──
  NVDA read "£12per month", "Help Scout StandardInbox only, per person$75
  (about £59)", "To reply0" and "Inbox12". Each is text in two flex or grid
  items side by side, and none of them had a separator a screen reader
  could get at.

  `spoken()` is the text NVDA reads from an element in Chrome: its rendered
  text runs, joined with nothing between them. The rules below were measured
  in Chrome by dumping the InlineTextBox nodes of each variant over CDP,
  not assumed:

   - whitespace that sits directly between flex or grid items is not
     rendered, so it is not read ("To reply" + "0" is "To reply0");
   - a visually hidden span is out of flow, and its leading and trailing
     spaces collapse like the ends of a line (", " is read as ",");
   - a no-break space never collapses, so a hidden "&nbsp;" survives.

  `layout` is the flex or grid container whose own whitespace children are
  dropped. A no-break space is read as a space.
*/
const HIDDEN = ["stg-sr-only", "pbm-sr"];

function spoken(layout: Element): string {
  const runs: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      expect(parent, "a text node with no element around it").not.toBeNull();
      let text = node.textContent ?? "";
      if (HIDDEN.some((c) => parent!.classList.contains(c))) {
        text = text.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
      }
      if (parent === layout && /^[ \t\n\r]*$/.test(text)) return;
      runs.push(text);
      return;
    }
    node.childNodes.forEach(walk);
  };
  walk(layout);
  return runs.join("").replace(/ /g, " ");
}

describe("spoken() is the reading Chrome gave, so these tests can fail", () => {
  const host = (html: string) => {
    const div = document.createElement("div");
    div.innerHTML = html;
    return div.firstElementChild!;
  };

  it("runs two flex items together, as NVDA did", () => {
    expect(spoken(host("<a><span>£12</span><span>per month</span></a>"))).toBe("£12per month");
  });
  it("drops a plain space between them, or a plain space hidden in a span", () => {
    expect(spoken(host("<a><span>£12</span> <span>per month</span></a>"))).toBe("£12per month");
    expect(spoken(host('<a><span>£12</span><span class="stg-sr-only"> </span><span>per month</span></a>'))).toBe(
      "£12per month",
    );
    expect(spoken(host('<a>To reply<span class="pbm-sr">, </span><span>0</span></a>'))).toBe("To reply,0");
  });
  it("keeps a hidden no-break space", () => {
    expect(spoken(host('<a><span>£12</span><span class="stg-sr-only">&nbsp;</span><span>per month</span></a>'))).toBe(
      "£12 per month",
    );
  });
});

describe("the pricing page reads with its spaces", () => {
  const doc = new DOMParser().parseFromString(renderToStaticMarkup(Pricing()), "text/html");

  it("says each plan's price as '£12 per month', not '£12per month'", () => {
    const prices = [...doc.querySelectorAll(".prc-price")];
    expect(prices).toHaveLength(PLANS.length);
    expect(prices.map(spoken)).toEqual(PLANS.map((p) => `${formatPrice(p.price)} per month`));
  });

  it("says each comparison row as name, what it buys, price", () => {
    const rows = [...doc.querySelectorAll(".prc-compare-row")];
    expect(rows).toHaveLength(INBOX_RIVALS.length + 1);
    const growth = PLANS.find((p) => p.id === "growth")!;
    const seats = growth.limits.seats;
    expect(rows.map(spoken)).toEqual([
      `Postbox ${growth.name}, Inbox and newsletters, whole team, ${formatPrice(growth.price)}`,
      ...INBOX_RIVALS.map((r) => {
        const usd = teamMonthlyUsd(r, seats);
        return `${r.name} ${r.plan}, Inbox only, per person, $${usd} (about £${aboutGbp(usd)})`;
      }),
    ]);
  });
});
