// @vitest-environment happy-dom
import { describe, it, expect, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { within } from "@testing-library/react";
import Pricing from "../app/pricing/page";
import MessageList from "../components/mail/MessageList";
import MailNavShell from "../components/mail/MailNavShell";
import ProductsHeroEditor, { blankDraftProduct } from "../components/newsletter/ProductsHeroEditor";
import { PLANS, formatPrice } from "../lib/pricing";
import { INBOX_RIVALS, aboutGbp, teamMonthlyUsd } from "../lib/competitor-prices";
import type { MailCountsDTO } from "../components/mail/types";

vi.mock("next/navigation", () => ({
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));
// Clerk, which has no business in a markup test.
vi.mock("@/components/AuditedSignOutButton", () => ({
  default: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
}));

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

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
const HIDDEN = ["stg-sr-only", "pbm-sr", "pshot-sr"];
/** U+00A0, spelled out so the file holds no invisible character. */
const NBSP = String.fromCharCode(0xa0);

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
  return runs.join("").split(NBSP).join(" ");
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

describe("a count is read apart from its label", () => {
  it("the list's tabs read 'To reply, 2' and 'Done, 1'", () => {
    const doc = parse(
      renderToStaticMarkup(
        <MessageList rows={[]} view="inbox" counts={{ toReply: 2, done: 1 }} page={1} pageCount={1} total={2} />,
      ),
    );
    const tabs = [...doc.querySelectorAll(".pbm-tab")];
    expect(tabs.map(spoken)).toEqual(["To reply, 2", "Done, 1"]);
    // And the accessible name a Tab onto each says carries the pause too.
    // The computation spaces around the hidden span ("To reply , 2"), as
    // Chrome's own did when measured; the comma is the part that matters.
    const nav = within(doc.body).getByRole("navigation", { name: "Inbox" });
    expect(within(nav).getAllByRole("link")).toHaveLength(2);
    expect(within(nav).getByRole("link", { name: /^To reply\s*,\s+2$/ })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: /^Done\s*,\s+1$/ })).toBeTruthy();
  });

  it("the nav's Inbox row reads 'Inbox, 3 to reply'", () => {
    const counts = { inbox: 3, closed: 1 } satisfies MailCountsDTO;
    const doc = parse(
      renderToStaticMarkup(
        <MailNavShell
          workspaceName="Open Door Bakery"
          userLabel="emma@opendoorbakery.co.uk"
          counts={counts}
          billing={null}
          contactEmail="hello@postbox.help"
        />,
      ),
    );
    const inbox = doc.querySelector('.pbm-folder[href="/inbox"]');
    expect(inbox, "no Inbox row in the nav").not.toBeNull();
    expect(spoken(inbox!)).toBe("Inbox, 3 to reply");
  });
});

/*
  ── EVERY HIDDEN SPAN IN THE SOURCE (4 Dec 2026) ──
  The cases below render the components someone thought to list. The same
  mistake then shipped in one nobody had listed, the product editor's
  Remove button. So this scans every .tsx under app/ and components/ for an
  element with a hidden class whose own text has a plain space at its edge,
  on the same line, where JSX keeps it and layout then drops it. A space
  JSX trims (a newline and indent) is not flagged. Words that touch with no
  separator at all are a different shape, and only rendering finds those.
*/
type HiddenUse = { file: string; line: number; text: string };

function hiddenUses(): HiddenUse[] {
  const uses: HiddenUse[] = [];
  const classes = HIDDEN.join("|");
  const tag = new RegExp(`<\\w+[^>]*className="(?:[^"]*\\s)?(?:${classes})(?:\\s[^"]*)?"[^>]*>([^<]*)<`, "g");
  for (const root of ["app", "components"]) {
    const files = readdirSync(join(process.cwd(), root), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
    for (const f of files) {
      const file = join(root, f);
      const source = readFileSync(join(process.cwd(), file), "utf8");
      for (const m of source.matchAll(tag)) {
        uses.push({ file, line: source.slice(0, m.index).split("\n").length, text: m[1] });
      }
    }
  }
  return uses;
}

describe("no hidden words lean on a plain space", () => {
  const uses = hiddenUses();

  it("found the hidden text there is, so a clean result means something", () => {
    expect(uses.length).toBeGreaterThan(10);
    expect(uses.some((u) => u.file.endsWith("ProductsHeroEditor.tsx"))).toBe(true);
    expect(uses.some((u) => u.file.endsWith(join("pricing", "page.tsx")))).toBe(true);
  });

  it("starts and ends every hidden text with a no-break space or a word, never a plain space", () => {
    // Text that stops inside an open expression ("{said && <span") ends in
    // code, not in words, so only its start is text.
    const inCode = (t: string) => (t.match(/\{/g) ?? []).length > (t.match(/\}/g) ?? []).length;
    const leaning = uses.filter(
      (u) =>
        /^[ \t]+$/.test(u.text) ||
        /^[ \t]+\S/.test(u.text) ||
        /^\{" "\}/.test(u.text.trim()) ||
        (!inCode(u.text) && (/\S[ \t]+$/.test(u.text) || /\{" "\}$/.test(u.text.trim()))),
    );
    expect(leaning.map((u) => `${u.file}:${u.line} ${JSON.stringify(u.text)}`)).toEqual([]);
  });
});

describe("the product editor reads with its spaces", () => {
  // NVDA 2026.3 on the welcome email screen, 4 Dec 2026: Shift+Tab onto a
  // row's button said "Removeproduct 1". The hidden words began with a plain
  // space, which collapses at the edge of an out-of-flow span.
  it("says each row as 'Product 1' and its button as 'Remove product 1'", () => {
    const doc = parse(
      renderToStaticMarkup(
        <ProductsHeroEditor
          heroImageUrl=""
          heroImageAlt=""
          products={[blankDraftProduct(1), blankDraftProduct(2)]}
          disabled={false}
          showHero={false}
          onChange={() => true}
          newProduct={() => blankDraftProduct(3)}
        />,
      ),
    );
    expect([...doc.querySelectorAll(".nl-product-n")].map(spoken)).toEqual(["Product 1", "Product 2"]);
    expect([...doc.querySelectorAll(".nl-product-remove")].map(spoken)).toEqual(["Remove product 1", "Remove product 2"]);
  });
});

describe("the pricing page reads with its spaces", () => {
  const doc = parse(renderToStaticMarkup(Pricing()));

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
