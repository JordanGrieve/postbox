import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  renderCampaign,
  emailAccent,
  DEFAULT_EMAIL_ACCENT,
  NO_BRAND,
  PALETTES,
  SIGN_OFF_MAX,
  TEMPLATE_KEYS,
  normalizeSignOff,
  type Brand,
  type HeroImage,
  type TemplateKey,
} from "../lib/newsletter";
import { LOGO_PAPER, type EmailLogos } from "../lib/brand-logo";
import { contrastRatio, parseHex, relativeLuminance, MIN_CONTRAST } from "../lib/email-colour";

/**
 * Per-workspace newsletter branding (PIVOT 42).
 *
 * The accent colour, the sign-off and the logo.
 */

const SENDER = {
  workspaceName: "Bramble Bakery",
  legalName: "Bramble Bakery Ltd",
  postalAddress: "12 High Street\nHarrogate\nHG1 1AA",
};

// Postcard by default: white ground and no headline, so every paragraph —
// the one with the link included — is body copy in the accent's own setting.
function render(brand: Brand, templateKey = "postcard", hero: HeroImage | null = null) {
  return renderCampaign({
    campaign: {
      subject: "News from {company}",
      preheader: "This month",
      templateKey,
      body: "Hi {first_name},\n\nWe have new sourdough. https://bramble.example/shop",
    },
    recipient: { email: "alex@example.com", name: "Alex Fenton" },
    workspaceName: "Bramble Bakery",
    unsubscribeUrl: "https://postbox.help/u/tok123",
    sender: SENDER,
    brand,
    hero,
  });
}

describe("the accent a message is actually sent with", () => {
  it("falls back to the Postbox default when nothing is chosen", () => {
    expect(emailAccent(null, "#ffffff")).toBe(DEFAULT_EMAIL_ACCENT);
  });

  it("defaults to Postbox's own green, the light theme's --accent", () => {
    // 22 Nov 2026: the default was still the retired terracotta (#c14a22), so
    // a new workspace's welcome email and newsletters carried an orange
    // masthead and unsubscribe link no screen in the product uses any more.
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    const light = css.match(/--accent:\s*(#[0-9a-fA-F]{6});/);
    expect(light?.[1]).toBeTruthy();
    expect(DEFAULT_EMAIL_ACCENT.toLowerCase()).toBe(light![1].toLowerCase());
  });

  it("ships a default that passes the same bar clients are held to", () => {
    // A default that failed its own contrast rule would be indefensible.
    const ratio = contrastRatio(
      parseHex(DEFAULT_EMAIL_ACCENT)!,
      parseHex("#ffffff")!,
    );
    expect(ratio).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it("keeps a readable pick exactly as chosen", () => {
    // 9.49:1 on white: past AAA, so untouched.
    expect(emailAccent("#14477a", "#ffffff")).toBe("#14477a");
  });

  /*
    AAA since 28 Nov 2026. #1a5c9e is 6.84:1 on white: it passed the AA bar
    the light layouts used to ask and was sent as authored. It is darkened
    now, as little as gets it to 7:1.
  */
  it("darkens a pick that is AA but not AAA", () => {
    const out = emailAccent("#1a5c9e", "#ffffff");
    expect(out).not.toBe("#1a5c9e");
    expect(contrastRatio(parseHex(out)!, parseHex("#ffffff")!)).toBeGreaterThanOrEqual(7);
    // Still recognisably the client's blue, not washed to black or grey.
    const rgb = parseHex(out)!;
    expect(rgb.b).toBeGreaterThan(rgb.g);
    expect(rgb.g).toBeGreaterThan(rgb.r);
  });

  it("darkens a pick that could not be read", () => {
    const out = emailAccent("#ffe94a", "#ffffff");
    expect(out).not.toBe("#ffe94a");
    expect(
      contrastRatio(parseHex(out)!, parseHex("#ffffff")!),
    ).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it("treats junk as 'nothing chosen' rather than emitting it", () => {
    /*
     * This value reaches a `style` attribute. The API validates on the way in,
     * but the renderer is what actually protects the message — a row written
     * before that validation existed, or by a script, must not be able to put
     * arbitrary text into the HTML.
     */
    for (const junk of [
      "red",
      "javascript:alert(1)",
      "#ff0000; background: url(x)",
      "",
      "#gg0000",
    ]) {
      expect(emailAccent(junk, "#ffffff")).toBe(DEFAULT_EMAIL_ACCENT);
    }
  });
});

describe("what comes out of the renderer", () => {
  it("paints body links and the unsubscribe link in the accent", () => {
    const { html } = render({ accentHex: "#14477a", signOff: null, logo: null });
    expect(html).toContain('style="color:#14477a;"');
    expect(html).toContain("color:#14477a;text-decoration:underline;");
  });

  it("every layout says its language and carries the subject as its title", () => {
    // 3.1.1 and 2.4.2 (28 Nov 2026): no <html lang>, no <title>, in any look.
    for (const layout of TEMPLATE_KEYS) {
      const { html, subject } = render({ accentHex: null, signOff: null, logo: null }, layout);
      expect(html, layout).toMatch(/<html lang="en-GB">/);
      expect(html, layout).toContain(`<title>${subject}</title>`);
    }
  });

  it("never writes an unreadable colour into the markup", () => {
    const { html } = render({ accentHex: "#ffe94a", signOff: null, logo: null });
    expect(html).not.toContain("#ffe94a");
  });

  it("paints the brand colour as a block only where the look has one", () => {
    // Poster's headline block and Journal's bar are the brand colour as a
    // ground; Postcard has neither, so the colour appears there as ink only.
    const poster = render({ accentHex: "#14477a", signOff: null, logo: null }, "poster");
    const postcard = render({ accentHex: "#14477a", signOff: null, logo: null }, "postcard");
    expect(poster.html).toContain("background:#14477a");
    expect(postcard.html).not.toContain("background:#14477a");
  });

  it("puts the sign-off in BOTH parts, above the unsubscribe line", () => {
    const { text, html } = render({
      accentHex: null,
      signOff: "— Emma, Bramble Bakery",
      logo: null,
    });
    expect(text).toContain("— Emma, Bramble Bakery");
    expect(html).toContain("— Emma, Bramble Bakery");
    // Order matters: the message should end with a person, then the small print.
    expect(text.indexOf("— Emma")).toBeLessThan(text.indexOf("Unsubscribe"));
    expect(html.indexOf("— Emma")).toBeLessThan(html.indexOf("Unsubscribe"));
  });

  it("adds nothing at all when there is no sign-off", () => {
    const withOut = render(NO_BRAND);
    expect(withOut.text).not.toMatch(/\n\n\n/);
    expect(withOut.html).not.toContain("margin:22px 0 0");
  });

  it("escapes a sign-off, because a client typed it", () => {
    const { html } = render({
      accentHex: null,
      signOff: "<script>alert(1)</script>",
      logo: null,
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("the logo at the top", () => {
  const light = { url: "https://postbox.help/logo/a.png", width: 200, height: 50 };
  const dark = { url: "https://postbox.help/logo/b.png", width: 72, height: 72 };
  // With a photograph, which the logo has to come before.
  const photo = { url: "https://cdn.example.com/hero.jpg", alt: "A tray of sourdough" };
  const withLogo = (look: TemplateKey, logo: EmailLogos) =>
    render({ accentHex: null, signOff: null, logo }, look, photo).html;

  /** The row the logo is in: its picture, and the colour painted behind it. */
  function strip(html: string) {
    const found = html.match(/background:(#\w+);[^>]*>\s*<img src="([^"]+)"/);
    expect(found, "no logo was drawn").not.toBeNull();
    return { colour: found![1], src: found![2] };
  }

  it.each(TEMPLATE_KEYS)("%s: comes before everything else, in place of the name", (look) => {
    const body = (html: string) => html.slice(html.indexOf("<table"));
    const named = body(render(NO_BRAND, look).html);
    const html = body(withLogo(look, { light, dark }));

    const picture = html.indexOf("<img");
    expect(html.slice(0, picture).replace(/<[^>]*>/g, "").trim()).toBe("");
    expect(html.slice(picture)).toMatch(/^<img src="https:\/\/postbox\.help\/logo\/[ab]\.png" alt="Bramble Bakery"/);
    // The name in type: once in the footer, and once more at the top of every
    // look but Feature, which never had it there.
    const count = (s: string) => s.replace(/<[^>]*>/g, "").split("Bramble Bakery").length - 1;
    expect(count(named) - count(html)).toBe(look === "editorial" ? 0 : 1);
  });

  // The colour behind each is the one painted into it (lib/logo-file.ts), or
  // the picture would show as a box.
  const asLight = { src: light.url, colour: LOGO_PAPER.light };
  const asDark = { src: dark.url, colour: LOGO_PAPER.dark };

  it.each(TEMPLATE_KEYS)("%s: uses the one for its background", (look) => {
    expect(strip(withLogo(look, { light, dark }))).toEqual(look === "editorial" ? asDark : asLight);
  });

  it.each(TEMPLATE_KEYS)("%s: uses the only one there is", (look) => {
    expect(strip(withLogo(look, { light }))).toEqual(asLight);
    expect(strip(withLogo(look, { dark }))).toEqual(asDark);
  });

  it("puts each on a background it can be seen on, the dark one being Feature's own", () => {
    expect(relativeLuminance(parseHex(LOGO_PAPER.light)!)).toBeGreaterThan(0.9);
    expect(LOGO_PAPER.dark).toBe(PALETTES.editorial.surface);
  });

  it("gives both sizes, for the mail apps that ignore the style", () => {
    expect(withLogo("journal", { light })).toContain('width="200" height="50"');
  });

  it("escapes the name it stands in for", () => {
    const { html } = renderCampaign({
      campaign: { subject: "s", preheader: null, templateKey: "journal", body: "b" },
      recipient: { email: "a@example.com", name: null },
      workspaceName: 'Bits & "Bobs"',
      unsubscribeUrl: "https://postbox.help/u/t",
      sender: SENDER,
      brand: { accentHex: null, signOff: null, logo: { light } },
    });
    expect(html).toContain('alt="Bits &amp; &quot;Bobs&quot;"');
  });
});

describe("branding cannot break the things that are not optional", () => {
  /*
   * The rule from db/schema.ts, asserted rather than trusted: identity stops a
   * send, branding never does. Everything below renders with the most hostile
   * branding available and must still produce a lawful message.
   */
  const hostile: Brand = {
    accentHex: "not a colour",
    signOff: "   ",
    logo: null,
  };

  it("still renders with branding that is entirely rubbish", () => {
    const { html, text } = render(hostile);
    expect(html).toContain(DEFAULT_EMAIL_ACCENT);
    expect(text.length).toBeGreaterThan(0);
  });

  it("still carries the unsubscribe link in both parts", () => {
    const { html, text } = render(hostile);
    expect(text).toContain("https://postbox.help/u/tok123");
    expect(html).toContain("https://postbox.help/u/tok123");
  });

  it("still carries the postal address in both parts", () => {
    const { html, text } = render(hostile);
    expect(text).toContain("12 High Street");
    expect(html).toContain("12 High Street");
    expect(text).toContain("Bramble Bakery Ltd");
  });

  it("still refuses when the POSTAL ADDRESS is missing, branding or not", () => {
    // The one thing that must keep throwing. Branding must not rescue it.
    expect(() =>
      renderCampaign({
        campaign: {
          subject: "s",
          preheader: null,
          templateKey: "poster",
          body: "b",
        },
        recipient: { email: "a@example.com", name: null },
        workspaceName: "Bramble Bakery",
        unsubscribeUrl: "https://postbox.help/u/t",
        sender: { ...SENDER, postalAddress: null },
        brand: { accentHex: "#1a5c9e", signOff: "— Emma", logo: null },
      }),
    ).toThrow(/postal address/i);
  });
});

/**
 * The sign-off as stored by PATCH /api/workspace.
 *
 * Every sample has a letter "s" in it on purpose. The inline version of this
 * lost its backslash and became a regex that deleted every "s", which a sample
 * like "— Emma" could never have noticed.
 */
describe("normalizeSignOff", () => {
  it("keeps every letter, including s", () => {
    expect(normalizeSignOff("Best wishes, Bramble Bakery")).toBe(
      "Best wishes, Bramble Bakery",
    );
  });

  it("folds newlines and runs of whitespace into one space", () => {
    expect(normalizeSignOff("  Thanks,\n\n  Sam\tand the team  ")).toBe(
      "Thanks, Sam and the team",
    );
  });

  it("caps the length", () => {
    expect(normalizeSignOff("s".repeat(SIGN_OFF_MAX + 50))).toHaveLength(
      SIGN_OFF_MAX,
    );
  });

  it("stores empty and whitespace-only as null", () => {
    expect(normalizeSignOff("")).toBeNull();
    expect(normalizeSignOff(" \n\t ")).toBeNull();
  });
});
