import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDES } from "../lib/guides";
import { PLANS } from "../lib/pricing";
import { TITLE_TEMPLATE } from "../lib/page-metadata";
import sitemap from "../app/sitemap";
import { APP_URL } from "../lib/config";

/**
 * The guide pages (lib/guides.ts), added 23 Nov 2026 after an SEO/GEO check
 * found five indexable pages and a brand name owned by an email app.
 *
 * What makes them worth having is checked here: each one is a real route,
 * reachable from the sitemap and the footer, with a search result that fits
 * on the screen, an answer short enough to be quoted, and no price of ours
 * typed by hand.
 */
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("the guides", () => {
  it("are all there", () => {
    expect(GUIDES.length).toBe(8);
    expect(new Set(GUIDES.map((g) => g.path)).size).toBe(GUIDES.length);
    expect(new Set(GUIDES.map((g) => g.title)).size).toBe(GUIDES.length);
  });

  for (const g of GUIDES) {
    describe(g.path, () => {
      it("is a route that renders this guide", () => {
        const file = join("app", ...g.path.split("/").filter(Boolean), "page.tsx");
        expect(existsSync(join(process.cwd(), file)), `${file} is missing`).toBe(true);
        expect(read(file)).toContain(`guide("${g.path}")`);
      });

      it("fits a search result", () => {
        // Google cuts titles near 60 characters and descriptions near 160.
        expect(TITLE_TEMPLATE.replace("%s", g.title).length).toBeLessThanOrEqual(60);
        expect(g.description.length).toBeLessThanOrEqual(160);
        expect(g.description.length).toBeGreaterThan(70);
      });

      it("answers first, in a quotable length, naming Postbox", () => {
        expect(g.answer).toMatch(/Postbox/);
        expect(g.answer.split(/\s+/).length).toBeLessThanOrEqual(65);
      });

      it("has questions to answer", () => {
        expect(g.faq.length).toBeGreaterThanOrEqual(3);
      });

      it("dates any competitor's figures and links to them", () => {
        if (!g.comparison) return expect(g.path.startsWith("/vs/")).toBe(false);
        expect(g.comparison.checked).toMatch(/^[A-Z][a-z]+ 20\d\d$/);
        expect(g.comparison.source.href).toMatch(/^https:\/\//);
        expect(g.comparison.rows.length).toBeGreaterThanOrEqual(4);
      });
    });
  }

  it("never types one of our prices by hand", () => {
    const source = read("lib/guides.ts");
    for (const plan of PLANS) {
      expect(source).not.toContain(`£${plan.price} `);
      expect(source).not.toContain(`£${plan.price}"`);
    }
  });

  it("are in the sitemap", () => {
    const urls = sitemap().map((e) => new URL(e.url).pathname);
    for (const g of GUIDES) expect(urls).toContain(g.path);
  });

  it("are listed in /llms.txt for AI assistants", async () => {
    const { GET } = await import("../app/llms.txt/route");
    const text = await GET().text();
    for (const g of GUIDES) expect(text).toContain(`${APP_URL}${g.path}`);
  });

  it("are linked from the footer on every public page", () => {
    expect(read("components/marketing/MarketingFooter.tsx")).toMatch(/GUIDES\.map/);
  });
});

/*
  The questions a café or a salon asks first (28 Nov 2026), each answered
  the way the code behaves: list import (lib/subscriber-import.ts), which
  shipped the same day the old "no, by design" answers were still live, and
  connecting a Wix or Squarespace form (lib/form-platforms.ts and the inbound
  Reply-To rule in lib/inbound-sender.ts).
*/
describe("the FAQ answers what new clients ask", () => {
  const faq = GUIDES.find((g) => g.path === "/faq")!.faq;
  const answer = (q: RegExp) => {
    const found = faq.find((f) => q.test(f.q));
    expect(found, `the FAQ has no question matching ${q}`).toBeTruthy();
    return found!.a;
  };

  it("bringing a list from Mailchimp, Shopify or another tool: yes, by file", () => {
    expect(answer(/Mailchimp, Shopify or another tool/)).toMatch(/^Yes\b.*CSV/);
  });

  it("people who unsubscribed are skipped and never added back", () => {
    expect(answer(/unsubscribed/)).toMatch(/never added back/);
  });

  it("imported people get no welcome email", () => {
    expect(answer(/welcome email/)).toMatch(/^No\b/);
  });

  it("a Wix or Squarespace site connects through its notification emails and the reply-to", () => {
    const a = answer(/Wix or Squarespace/);
    expect(a).toMatch(/notification emails/);
    expect(a).toMatch(/reply-to/);
  });

  it("no guide still says a list cannot be imported", () => {
    const all = GUIDES.flatMap((g) => [
      ...g.faq.map((f) => f.a),
      ...g.sections.flatMap((s) => s.paragraphs),
      ...(g.comparison?.rows.map((r) => r.postbox) ?? []),
    ]).join("\n");
    expect(all).not.toMatch(/by design|Not by importing|never imported|by hand or by import/i);
    // The setup page has not been called "Install" since 21 Nov 2026.
    expect(all).not.toMatch(/Settings and then Install/);
  });
});
