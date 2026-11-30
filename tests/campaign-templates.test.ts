import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAMPAIGN_TEMPLATES,
  SAMPLE_IMAGE_URLS,
  isSampleImage,
} from "../lib/campaign-templates";
import { safeImageUrl, unfilledSlots } from "../lib/newsletter";

/**
 * The starting points a new campaign can be written from.
 *
 * Small surface, but two of these rules have teeth: a duplicate key would
 * light two chips at once, and a template whose slots do not look like slots
 * is a template somebody sends unedited.
 */

describe("the campaign templates", () => {
  it("has a blank start, and it is first", () => {
    // First because it is the status quo: the body every new campaign already
    // opened with before templates existed.
    expect(CAMPAIGN_TEMPLATES[0]?.key).toBe("blank");
  });

  it("has the one Jordan asked for", () => {
    expect(CAMPAIGN_TEMPLATES.map((t) => t.key)).toContain("next_drop");
  });

  it("offers five, after the blank start", () => {
    // 28 Nov 2026 took it from three to ten. Jordan, 30 Nov 2026: "there are
    // too many and so many look the same". Five, each a different shape.
    expect(CAMPAIGN_TEMPLATES.map((t) => t.key)).toEqual([
      "blank",
      "next_drop",
      "launch",
      "offer",
      "event",
      "thank_you",
    ]);
  });

  it("gives every template a layout and at least one picture", () => {
    for (const t of CAMPAIGN_TEMPLATES) {
      if (t.key === "blank") continue;
      expect(t.templateKey, t.key).toBeDefined();
      expect(Boolean(t.hero) || (t.products?.length ?? 0) > 0, t.key).toBe(true);
    }
  });

  it("makes no two templates the same shape", () => {
    // The complaint was that they all looked alike: same greeting, same three
    // lines, same layout. A shape is the layout, whether there is a photo,
    // and how many products; two templates sharing one is the old problem.
    const shapes = CAMPAIGN_TEMPLATES.filter((t) => t.key !== "blank").map(
      (t) => `${t.templateKey}|${t.hero ? "photo" : "none"}|${t.products?.length ?? 0}`,
    );
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it("uses sample photos an email client will show", () => {
    // https only (safeImageUrl refuses anything else), and JPEG named in the
    // URL: auto-format would hand WebP to clients that send no Accept
    // header for it, and Outlook on Windows renders no WebP.
    expect(SAMPLE_IMAGE_URLS.size).toBeGreaterThan(0);
    for (const url of SAMPLE_IMAGE_URLS) {
      expect(safeImageUrl(url), url).toBe(url);
      expect(url, url).toContain("fm=jpg");
    }
  });

  it("knows its own sample photos and nobody else's", () => {
    for (const url of SAMPLE_IMAGE_URLS) expect(isSampleImage(url), url).toBe(true);
    // A client's own Unsplash photo is a choice, not a placeholder.
    expect(isSampleImage("https://images.unsplash.com/photo-1?w=1200")).toBe(false);
    expect(isSampleImage("")).toBe(false);
    expect(isSampleImage(null)).toBe(false);
  });

  it("leaves slots in every picture's words", () => {
    // The photo is caught by isSampleImage; the words beside it by the same
    // bracket rule as the body, so a card cannot go out reading "Mug".
    for (const t of CAMPAIGN_TEMPLATES) {
      if (t.hero) expect(unfilledSlots(t.hero.alt).length, t.key).toBeGreaterThan(0);
      for (const p of t.products ?? []) {
        expect(unfilledSlots(p.name).length, t.key).toBeGreaterThan(0);
        expect(unfilledSlots(p.price ?? "").length, t.key).toBeGreaterThan(0);
      }
    }
  });

  it("lays the chips out in a row that wraps, so six fit on a phone", () => {
    // Six 44px chips are wider than any phone. Without wrapping, the row
    // runs off the side of the card at 320px (1.4.10).
    const root = join(__dirname, "..");
    const composer = readFileSync(join(root, "app/(dashboard)/newsletters/Composer.tsx"), "utf8");
    const css = readFileSync(join(root, "app/newsletter.css"), "utf8");
    const row = composer.match(/className="([^"]*)"\s+role="group"\s+aria-label="Start from a template"/);
    expect(row?.[1]).toContain("nl-seg--wrap");
    const rule = css.match(/\.nl-seg--wrap\s*\{([^}]*)\}/);
    expect(rule?.[1]).toMatch(/flex-wrap:\s*wrap/);
  });

  it("brings a template's pictures into the composer, and counts the samples left", () => {
    // A source assertion, like the layout one in campaign-editorial.test.ts:
    // without the first, choosing a template changes the words and none of
    // the pictures; without the second, a sample photo sends unremarked.
    const composer = readFileSync(
      join(__dirname, "..", "app/(dashboard)/newsletters/Composer.tsx"),
      "utf8",
    );
    const start = composer.indexOf("setStartedFrom(t.key)");
    expect(start, "the Start from handler has moved").toBeGreaterThan(-1);
    expect(composer.slice(start, start + 700)).toContain("templatePictures(t)");
    expect(composer).toMatch(/placeholders:\s*slots\.length \+ samplePhotos/);
  });

  it("has unique keys", () => {
    // The composer lights a chip on `key`, so a duplicate would light two.
    const keys = CAMPAIGN_TEMPLATES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("names every template and says what it is for", () => {
    for (const t of CAMPAIGN_TEMPLATES) {
      expect(t.name.trim(), t.key).not.toBe("");
      expect(t.description.trim(), t.key).not.toBe("");
      expect(t.body.trim(), t.key).not.toBe("");
    }
  });

  it("leaves visible slots the composer will catch", () => {
    // Every template except the blank start carries bracketed slots, and the
    // readiness checklist refuses to send while any remain. A template whose
    // prose reads as finished is one somebody mails as-is.
    for (const t of CAMPAIGN_TEMPLATES) {
      expect(unfilledSlots(t.body).length, t.key).toBeGreaterThan(0);
    }
  });

  it("only the blank start leaves the subject alone", () => {
    // An empty subject means "do not touch what is already typed". Every
    // other template replaces it, which is the point of choosing one.
    for (const t of CAMPAIGN_TEMPLATES) {
      if (t.key === "blank") expect(t.subject).toBe("");
      else expect(t.subject.trim(), t.key).not.toBe("");
    }
  });

  it("uses merge tags that actually resolve", () => {
    // {first_name} and {company} are filled by buildCampaignMergeValues. A
    // tag outside that set renders as literal braces to a real customer.
    const allowed = new Set(["first_name", "full_name", "email", "company", "unsubscribe_url"]);
    for (const t of CAMPAIGN_TEMPLATES) {
      for (const m of [...t.body.matchAll(/\{([a-z_]+)\}/g)]) {
        expect(allowed.has(m[1]!), `${t.key}: {${m[1]}}`).toBe(true);
      }
    }
  });
});
