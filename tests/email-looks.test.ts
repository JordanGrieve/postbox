import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_TEMPLATE_KEY,
  NO_BRAND,
  PALETTES,
  POSTER_BLOCK_INK,
  TEMPLATE_KEYS,
  TEMPLATE_LABELS,
  emailAccent,
  isTemplateKey,
  parseProducts,
  renderCampaign,
  type Brand,
  type TemplateKey,
} from "../lib/newsletter";
import { contrastRatio, parseHex, AAA_CONTRAST } from "../lib/email-colour";
import {
  CAMPAIGN_TEMPLATES,
  PREVIEW_SAMPLE_HERO,
  PREVIEW_SAMPLE_PRODUCTS,
  SAMPLE_IMAGE_URLS,
  isSampleImage,
} from "../lib/campaign-templates";

/**
 * The five looks a newsletter or a welcome email can be sent in.
 *
 * ── WHERE THEY CAME FROM ──
 * Jordan, 2 Dec 2026, on the welcome screen's Look picker: Feature "is the
 * only good newsletter example here". Plain and Branded were removed — not
 * hidden — and four looks built around a picture took their place: Journal,
 * Spotlight, Poster and Postcard. Every stored row that named a retired look
 * was moved to DEFAULT_TEMPLATE_KEY by migration 0038.
 *
 * Each look's ink is measured against its own ground in
 * tests/email-colour.test.ts, and Feature has tests/campaign-editorial.test.ts.
 * This file is the rest: that each look is the shape it claims to be, that
 * the retired keys cannot come back by any door, and the one new pairing no
 * palette describes — white type on Poster's block of brand colour.
 */

const base = {
  recipient: { email: "sam@example.com", name: "Sam Reid" },
  workspaceName: "Open Door Bakery",
  unsubscribeUrl: "https://postbox.help/u/token",
  sender: {
    workspaceName: "Open Door Bakery",
    legalName: "Open Door Bakery Ltd",
    postalAddress: "12 Mill Lane, Stroud, GL5 1AB",
  },
};

const BODY = [
  "Sourdough on Saturdays",
  "",
  "Hi {first_name}, the long-proved loaf is back.",
  "",
  "Collect from 8am, or reply to keep one aside.",
].join("\n");

const HERO = { url: "https://cdn.example.com/hero.jpg", alt: "A tray of sourdough" };

function render(templateKey: string, opts: { brand?: Brand; hero?: typeof HERO | null; body?: string } = {}) {
  return renderCampaign({
    ...base,
    campaign: { subject: "Saturdays", preheader: null, templateKey, body: opts.body ?? BODY },
    brand: opts.brand ?? NO_BRAND,
    hero: opts.hero === undefined ? HERO : opts.hero,
    products: [],
  });
}

/** The look's own opening tag for its headline, wherever the shell puts it. */
const HEADLINE_TAG: Record<TemplateKey, RegExp | null> = {
  // Feature's headline is the letter-spaced <p> campaign-editorial pins.
  editorial: /<p style="[^"]*letter-spacing:2px;[^"]*">Sourdough on Saturdays<\/p>/,
  journal: /<h1 style="[^"]*Georgia[^"]*">Sourdough on Saturdays<\/h1>/,
  spotlight: /<h1 style="[^"]*">Sourdough on Saturdays<\/h1>/,
  poster: /<h1 style="[^"]*">Sourdough on Saturdays<\/h1>/,
  postcard: null,
};

/** Each look's photograph width: edge to edge, or the column it sits in. */
const HERO_WIDTH: Record<TemplateKey, number> = {
  editorial: 600,
  journal: 600,
  spotlight: 250,
  poster: 600,
  postcard: 506,
};

describe("the looks", () => {
  it("are the five Jordan chose, Feature first", () => {
    expect([...TEMPLATE_KEYS]).toEqual(["editorial", "journal", "spotlight", "poster", "postcard"]);
    expect(TEMPLATE_KEYS.map((k) => TEMPLATE_LABELS[k].name)).toEqual([
      "Feature",
      "Journal",
      "Spotlight",
      "Poster",
      "Postcard",
    ]);
  });

  it("no longer include Plain or Branded, by key or by name", () => {
    for (const retired of ["plain", "branded"]) expect(isTemplateKey(retired), retired).toBe(false);
    const names = TEMPLATE_KEYS.map((k) => TEMPLATE_LABELS[k].name);
    expect(names).not.toContain("Plain");
    expect(names).not.toContain("Branded");
  });

  it("default to one of themselves", () => {
    expect(isTemplateKey(DEFAULT_TEMPLATE_KEY)).toBe(true);
  });

  it("render a retired or unknown stored key exactly as the default", () => {
    // A row the migration missed — written by hand, or restored from a
    // backup — gets a whole look: the default's palette AND its shell, never
    // one look's ink in another's frame.
    const fallback = render(DEFAULT_TEMPLATE_KEY).html;
    for (const stored of ["plain", "branded", "fancy", ""]) {
      expect(render(stored).html, stored).toBe(fallback);
    }
  });

  it("are all different from one another", () => {
    const pages = TEMPLATE_KEYS.map((k) => render(k).html);
    expect(new Set(pages).size).toBe(TEMPLATE_KEYS.length);
  });
});

describe("each look is the shape it says it is", () => {
  for (const key of TEMPLATE_KEYS) {
    describe(TEMPLATE_LABELS[key].name, () => {
      const { html, text } = render(key);

      it("paints its own canvas", () => {
        expect(html).toContain(`background:${PALETTES[key].canvas}`);
      });

      it("carries the photograph at its own width, before the words under it", () => {
        const width = HERO_WIDTH[key];
        expect(html).toMatch(new RegExp(`<img[^>]+hero\\.jpg[^>]+width="${width}"[^>]+max-width:${width}px`));
        expect(html).toContain('alt="A tray of sourdough"');
        expect(html.indexOf("hero.jpg")).toBeLessThan(html.indexOf("Collect from 8am"));
      });

      it("draws no photograph, and no empty row for one, without one", () => {
        const without = render(key, { hero: null }).html;
        expect(without).not.toContain("<img");
        expect(without).not.toMatch(/<tr><td[^>]*>\s*<\/td><\/tr>/);
      });

      it(
        HEADLINE_TAG[key]
          ? "sets the opening block as its headline, once"
          : "keeps the opening block as a paragraph",
        () => {
          const tag = HEADLINE_TAG[key];
          if (tag) {
            expect(html).toMatch(tag);
            expect(PALETTES[key].headlineFirstBlock).toBe(true);
          } else {
            expect(html).not.toContain("<h1");
            expect(html).toMatch(/<p style="[^"]*">Sourdough on Saturdays<\/p>/);
            expect(PALETTES[key].headlineFirstBlock).toBe(false);
          }
          // Whatever the look does with it, it says it exactly once.
          expect(html.split("Sourdough on Saturdays").length - 1).toBe(1);
        },
      );

      it("merges the name and keeps every word in the text part", () => {
        expect(html).toContain("Hi Sam, the long-proved loaf is back.");
        for (const words of ["Sourdough on Saturdays", "Hi Sam,", "Collect from 8am"]) {
          expect(text, words).toContain(words);
        }
      });

      it("ends with the unsubscribe link and the postal address", () => {
        expect(html).toContain('href="https://postbox.help/u/token"');
        expect(html).toContain("12 Mill Lane");
      });

      it("says its language and carries the subject as its title", () => {
        expect(html).toMatch(/<html lang="en-GB">/);
        expect(html).toContain("<title>Saturdays</title>");
      });

      // Gmail's documented opt-out, in its exact words. See emailHead.
      it("asks Gmail to leave its colours alone only if it is the black one", () => {
        const schemes = [...html.matchAll(/<meta name="color-scheme" content="([^"]*)"/g)].map((m) => m[1]);
        expect(schemes).toEqual([key === "editorial" ? "light only" : "light"]);
      });
    });
  }
});

describe("the business name above the message", () => {
  it("is escaped, in every look that shows it", () => {
    for (const key of ["journal", "spotlight", "poster", "postcard"] as const) {
      const out = renderCampaign({
        ...base,
        workspaceName: "<b>Bakery</b> & Co",
        campaign: { subject: "s", preheader: null, templateKey: key, body: BODY },
        brand: NO_BRAND,
        hero: null,
        products: [],
      });
      expect(out.html, key).toContain("&lt;b&gt;Bakery&lt;/b&gt; &amp; Co");
      expect(out.html, key).not.toContain("<b>Bakery</b>");
    }
  });
});

describe("Spotlight on a phone", () => {
  const { html } = render("spotlight");

  it("stacks the photograph above the words", () => {
    // Both columns carry pb-col, which the head's media query stacks below
    // 480px; the photograph's column also carries pb-side, which moves its
    // gutter underneath and lets it take the full width.
    expect(html).toMatch(/<td class="pb-col pb-side"[^>]*>.*hero\.jpg/);
    expect(html).toMatch(/<td class="pb-col" valign="middle">/);
    expect(html).toMatch(/\.pb-side \{[^}]*padding: 0 0 20px 0 !important;/);
    expect(html).toMatch(/\.pb-side img \{[^}]*width: 100% !important;/);
  });

  it("puts the paragraph after the headline beside the photograph, the rest under the rule", () => {
    const beside = html.indexOf("Hi Sam,");
    const rule = html.indexOf(`background:${PALETTES.spotlight.rule}`);
    const after = html.indexOf("Collect from 8am");
    expect(beside).toBeGreaterThan(html.indexOf("hero.jpg"));
    expect(beside).toBeLessThan(rule);
    expect(rule).toBeLessThan(after);
  });
});

describe("Poster's block of brand colour", () => {
  /*
    The one pairing no palette lists: white type on a ground that is the
    CLIENT's colour. It is safe because the block is the accent resolved to
    7:1 against white, and contrast is symmetric — this measures that rather
    than trusting the argument, for a pale colour that has to be darkened a
    long way and for the default.
  */
  for (const accentHex of ["#ffe94a", "#9be3c3", "#174a33", null]) {
    it(`keeps white type at 7:1 for ${accentHex ?? "the default"}`, () => {
      const block = emailAccent(accentHex, PALETTES.poster.accentOn, PALETTES.poster.accentMin);
      const { html } = render("poster", { brand: { accentHex, signOff: null, logo: null } });
      expect(html).toContain(`padding:40px 30px 44px;background:${block};`);
      expect(html).toMatch(new RegExp(`<h1 style="[^"]*color:${POSTER_BLOCK_INK};`));
      expect(contrastRatio(parseHex(POSTER_BLOCK_INK)!, parseHex(block)!)).toBeGreaterThanOrEqual(AAA_CONTRAST);
    });
  }

  it("never paints the colour as authored when white cannot sit on it", () => {
    expect(render("poster", { brand: { accentHex: "#ffe94a", signOff: null, logo: null } }).html).not.toContain("#ffe94a");
  });
});

describe("where the default is written down", () => {
  const root = process.cwd();

  it("the welcome column's default is DEFAULT_TEMPLATE_KEY", () => {
    // The schema imports nothing from lib/, so the key is written out there.
    const schema = readFileSync(join(root, "db/schema.ts"), "utf8");
    const column = schema.match(/templateKey: text\("template_key"\)\.notNull\(\)\.default\("([^"]+)"\)/);
    expect(column?.[1], "the welcome_emails template_key default has moved").toBe(DEFAULT_TEMPLATE_KEY);
  });

  it("migration 0038 moves both retired looks, in both tables, to it", () => {
    const sql = readFileSync(join(root, "db/migrations/0038_five_looks.sql"), "utf8");
    for (const table of ["welcome_emails", "campaigns"]) {
      expect(sql).toContain(
        `UPDATE "${table}" SET "template_key" = '${DEFAULT_TEMPLATE_KEY}' WHERE "template_key" IN ('plain', 'branded');`,
      );
    }
    expect(sql).toContain(`ALTER COLUMN "template_key" SET DEFAULT '${DEFAULT_TEMPLATE_KEY}'`);
  });
});

describe("the starter templates and the looks", () => {
  const written = CAMPAIGN_TEMPLATES.filter((t) => t.key !== "blank");

  it("use each look exactly once", () => {
    const looks = written.map((t) => t.templateKey);
    expect([...looks].sort()).toEqual([...TEMPLATE_KEYS].sort());
  });

  it("open with a headline, not a greeting, wherever the look sets one", () => {
    // The first block of these becomes a 24–34px headline. "Hi Sam," set as
    // one — in a colour block, in Poster's case — is not a greeting.
    for (const t of written) {
      if (!PALETTES[t.templateKey!].headlineFirstBlock) continue;
      const first = t.body.split(/\n{2,}/)[0]!;
      expect(first, t.key).not.toMatch(/^hi\b/i);
      expect(first, t.key).not.toContain("{first_name}");
    }
  });
});

describe("the preview's sample photograph", () => {
  it("is a photograph an email client would show, and says what it is", () => {
    expect(PREVIEW_SAMPLE_HERO.url).toMatch(/^https:\/\/images\.unsplash\.com\/.+fm=jpg/);
    expect(PREVIEW_SAMPLE_HERO.alt).toMatch(/sample/i);
  });

  it("is the photograph the Look picker draws", () => {
    // The cards and the preview show the same picture, so a client sees the
    // shape change between looks rather than the photograph.
    const css = readFileSync(join(process.cwd(), "app/newsletter.css"), "utf8");
    const photo = PREVIEW_SAMPLE_HERO.url.match(/photo-[0-9a-f-]+/)?.[0];
    expect(photo, "the sample is not an Unsplash photo id").toBeTruthy();
    expect(css).toMatch(new RegExp(`\\.nw-look-photo \\{[^}]*${photo}`));
  });
});

describe("the Look picker's sample products", () => {
  it("are two different photographs the templates already bring", () => {
    // The readiness checklist only knows the templates' photographs, so the
    // picker draws two of those rather than a stock photo of its own.
    const css = readFileSync(join(process.cwd(), "app/newsletter.css"), "utf8");
    const known = new Set(
      [...SAMPLE_IMAGE_URLS].map((u) => u.match(/photo-[0-9a-f]+-[0-9a-f]+/)?.[0]),
    );
    const drawn = [1, 2].map(
      (n) =>
        css.match(
          new RegExp(`\\.nw-look-product-photo--${n} \\{[^}]*(photo-[0-9a-f]+-[0-9a-f]+)`),
        )?.[1],
    );
    for (const [i, photo] of drawn.entries()) {
      expect(photo, `product ${i + 1} has no Unsplash photo`).toBeTruthy();
      expect(known.has(photo), `${photo} is not a template's sample`).toBe(true);
    }
    expect(drawn[0]).not.toBe(drawn[1]);
  });

  it("are the two the welcome preview borrows, at the email's own crop", () => {
    // The cards and the preview show the same products, as they show the same
    // photo. Exact template URLs, so isSampleImage knows them.
    const css = readFileSync(join(process.cwd(), "app/newsletter.css"), "utf8");
    expect(PREVIEW_SAMPLE_PRODUCTS).toHaveLength(2);
    for (const [i, p] of PREVIEW_SAMPLE_PRODUCTS.entries()) {
      expect(isSampleImage(p.imageUrl), p.name).toBe(true);
      expect(p.name, "a sample says so in its own name").toMatch(/^Sample /);
      const photo = p.imageUrl!.match(/photo-[0-9a-f]+-[0-9a-f]+/)![0];
      expect(css).toMatch(new RegExp(`\\.nw-look-product-photo--${i + 1} \\{[^}]*${photo}`));
    }
    // And they are products the email would accept from a client.
    const parsed = parseProducts(PREVIEW_SAMPLE_PRODUCTS);
    expect(parsed.ok && parsed.value).toEqual(PREVIEW_SAMPLE_PRODUCTS);
  });
});
