import { describe, expect, it } from "vitest";
import { unusableLink } from "../lib/unusable-link";
import { parseProducts } from "../lib/newsletter";

/**
 * The rule behind "That link can't be used" under every picture and product
 * link (lib/unusable-link.ts, from ProductsHeroEditor on 5 Dec 2026).
 */
describe("unusableLink", () => {
  it("counts an empty box as no link, not a bad one", () => {
    expect(unusableLink("")).toBe(false);
    expect(unusableLink("   ")).toBe(false);
  });

  it("accepts an https link, with space around it", () => {
    expect(unusableLink("https://opendoorbakery.co.uk/loaf.jpg")).toBe(false);
    expect(unusableLink("  https://opendoorbakery.co.uk/loaf  ")).toBe(false);
  });

  it.each([
    ["plain http", "http://opendoorbakery.co.uk/loaf.jpg"],
    ["a script", "javascript:alert(1)"],
    ["inline data", "data:image/png;base64,AAAA"],
    ["no scheme", "opendoorbakery.co.uk/loaf.jpg"],
    ["half typed", "https://"],
    ["credentials in it", "https://trusted.example@evil.example/loaf.jpg"],
    ["too long to store", `https://opendoorbakery.co.uk/${"a".repeat(2000)}`],
  ])("refuses %s", (_label, value) => {
    expect(unusableLink(value)).toBe(true);
  });

  it("says unusable exactly where a save would refuse", () => {
    // The field's warning promises that a save will be stopped; parseProducts
    // is what stops it on the server. Both must agree on every case above.
    for (const link of [
      "",
      "https://opendoorbakery.co.uk/loaf",
      "http://opendoorbakery.co.uk/loaf",
      "javascript:alert(1)",
      "https://trusted.example@evil.example/",
    ]) {
      const saved = parseProducts([{ name: "Sourdough loaf", url: link }]);
      expect(unusableLink(link), link).toBe(!saved.ok);
    }
  });
});
