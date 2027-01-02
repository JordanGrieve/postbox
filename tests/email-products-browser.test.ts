/*
  ── THE PRODUCTS IN AN EMAIL, AT A PHONE'S WIDTH (1 Jan 2027) ──
  Jordan: two products side by side on a phone, without the box round them, so
  they fit. Where a photo ends up is the work of a table, three inline styles
  and the rules in emailHead together, so reading any one of them proves
  nothing. This lays the real email out in headless Chrome and measures it.

  Chrome is not a mail app. This guards the email's own rules, and says
  nothing about a client that drops or rewrites them.
*/
import type { Browser, Page } from "puppeteer-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CampaignProduct } from "../db/schema";
import { NO_BRAND, PALETTES, renderCampaign, type TemplateKey } from "../lib/newsletter";
import { launchChrome, newPage, PHOTO_HOST } from "./browser/harness";

const LOOKS = Object.keys(PALETTES) as TemplateKey[];

/** Answered by the harness with a picture of this size. */
const photo = (w: number, h: number) => `https://${PHOTO_HOST}/p.jpg?w=${w}&h=${h}`;

const loaf = {
  name: "Sourdough loaf",
  imageUrl: photo(640, 640),
  price: "£4.50",
  url: "https://shop.example.com/loaf",
} satisfies CampaignProduct;
/** No link, so its card is a div where the loaf's is an anchor. */
const buns = { ...loaf, name: "Cinnamon buns", url: null } satisfies CampaignProduct;

let browser: Browser | undefined;
const pages: Page[] = [];

beforeAll(async () => {
  browser = await launchChrome();
}, 60_000);
afterAll(async () => {
  await browser?.close();
}, 60_000);
afterEach(async () => {
  await Promise.all(pages.splice(0).map((p) => p.close()));
});

/** The email, laid out at a width, with every card and its parts measured. */
async function layOut(look: TemplateKey, width: number, products: CampaignProduct[]) {
  const { html } = renderCampaign({
    campaign: { subject: "New in", preheader: null, templateKey: look, body: "New in\n\nHello." },
    recipient: { email: "a@example.com", name: null },
    workspaceName: "Open Door Bakery",
    unsubscribeUrl: "https://postbox.help/u/t",
    sender: { workspaceName: "Open Door Bakery", legalName: null, postalAddress: "1 A Street" },
    brand: NO_BRAND,
    hero: null,
    products,
  });
  const page = await newPage(browser!);
  pages.push(page);
  await page.setViewport({ width, height: 800 });
  await page.setContent(html, { waitUntil: "load" });
  const measured = await page.evaluate(() => {
    const grid = document.querySelector(".pb-grid")!.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - window.innerWidth,
      grid: { left: grid.left, right: grid.right, width: grid.width },
      cards: [...document.querySelectorAll(".pb-box")].map((card) => {
        const box = card.getBoundingClientRect();
        const img = card.querySelector("img");
        const pic = img?.getBoundingClientRect();
        // The name and the price are the last two lines of every card.
        const name = card.lastElementChild!.previousElementSibling!;
        const style = getComputedStyle(card);
        const cell = card.parentElement!.getBoundingClientRect();
        return {
          cell: { left: cell.left, right: cell.right },
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          photo: pic ? { left: pic.left, right: pic.right, top: pic.top, width: pic.width, loaded: img!.naturalWidth > 0 } : null,
          nameTop: name.getBoundingClientRect().top,
          align: getComputedStyle(name).textAlign,
          box: `${style.paddingLeft} ${style.borderLeftWidth} ${style.backgroundColor}`,
        };
      }),
    };
  });
  // Nothing drawn measures the same as nothing wrong.
  expect(measured.cards, "the email did not draw every product").toHaveLength(products.length);
  for (const [i, card] of measured.cards.entries()) {
    expect(card.photo !== null, `product ${i + 1}'s photo`).toBe(products[i]!.imageUrl !== null);
    if (card.photo) expect(card.photo.loaded, `product ${i + 1}'s photo did not load`).toBe(true);
  }
  return measured;
}

const NO_BOX = "0px 0px rgba(0, 0, 0, 0)";

describe("products in an email on a phone", () => {
  it.each(LOOKS)("%s: two sit side by side with no box, each photo filling its half", async (look) => {
    const { sideways, grid, cards } = await layOut(look, 375, [loaf, buns]);
    const [a, b] = cards as [(typeof cards)[0], (typeof cards)[0]];

    expect(b.top, "the second product is under the first").toBe(a.top);
    expect(b.left, "the two products touch").toBeGreaterThanOrEqual(a.right + 10);
    expect([a.box, b.box]).toEqual([NO_BOX, NO_BOX]);
    expect([a.align, b.align]).toEqual(["center", "center"]);

    // The pair spans the words above it, edge to edge, in two equal halves.
    expect(a.photo!.left).toBeCloseTo(grid.left, 0);
    expect(b.photo!.right).toBeCloseTo(grid.right, 0);
    expect(a.photo!.width).toBeCloseTo(b.photo!.width, 0);
    expect(a.photo!.width, "the photo is smaller than its half").toBeCloseTo(a.right - a.left, 0);
    expect(sideways).toBe(0);
  });

  it("holds the halves equal at 320px when a name is one very long word", async () => {
    const { sideways, cards } = await layOut("journal", 320, [
      loaf,
      { ...buns, name: "Donaudampfschifffahrtsgesellschaftskapitänsmütze" },
    ]);
    expect(sideways, "the email scrolls sideways").toBe(0);
    expect(cards[0]!.right - cards[0]!.left).toBeCloseTo(cards[1]!.right - cards[1]!.left, 0);
  });

  it("lines two photos up when only one of the names wraps", async () => {
    const { cards } = await layOut("journal", 375, [
      { ...loaf, name: "Sourdough loaf, seeded, sliced and ready to freeze" },
      buns,
    ]);
    expect(cards[0]!.bottom, "the long name did not wrap, so this proves nothing").toBeGreaterThan(cards[1]!.bottom);
    expect(cards[1]!.photo!.top).toBe(cards[0]!.photo!.top);
  });

  it("lines the names up when only one of the pair has a photo", async () => {
    const { cards } = await layOut("journal", 375, [loaf, { ...buns, imageUrl: null }]);
    expect(cards[1]!.nameTop).toBe(cards[0]!.nameTop);
  });

  it("keeps a product with no photo 44px tall, since all of it is the link", async () => {
    const { cards } = await layOut("journal", 375, [
      { ...loaf, imageUrl: null },
      { ...loaf, imageUrl: null, price: null },
    ]);
    for (const card of cards) expect(card.bottom - card.top).toBeGreaterThanOrEqual(44);
  });

  it("gives the only product of an email the whole width", async () => {
    const { grid, cards } = await layOut("journal", 375, [loaf]);
    const { left, right } = cards[0]!.photo!;
    expect({ left, right }, "the photo does not fill the row").toEqual({ left: grid.left, right: grid.right });
    expect(cards[0]!.box).toBe(NO_BOX);
  });

  it("keeps the box on anything wider than a phone, and the names level", async () => {
    const { cards } = await layOut("journal", 481, [loaf, { ...buns, imageUrl: photo(600, 900) }]);
    expect(cards[0]!.photo!.top, "the photos are one shape, so this proves nothing").not.toBe(cards[1]!.photo!.top);
    expect(cards[1]!.nameTop).toBe(cards[0]!.nameTop);
    expect(cards.map((c) => c.align)).toEqual(["start", "start"]);
    expect(cards.map((c) => c.box)).toEqual(["10px 1px rgb(255, 255, 255)", "10px 1px rgb(255, 255, 255)"]);
  });
});

/*
  Jordan, 2 Jan 2027, of one product on a computer: "ensure the image is always
  center or taking up more space". The photo stopped at 216px and sat to the
  left of its card, and the card to the left of the email.
*/
describe("a photo in its card, and a product with nobody beside it", () => {
  it.each(LOOKS)("%s: the photo fills the card on a computer", async (look) => {
    const { cards } = await layOut(look, 900, [loaf, buns]);
    for (const card of cards) {
      // 10px of padding and a 1px border, each side.
      expect(card.photo!.left - card.left).toBeCloseTo(11, 0);
      expect(card.right - card.photo!.right).toBeCloseTo(11, 0);
    }
  });

  for (const width of [375, 900]) {
    it.each(LOOKS)(`%s at ${width}px: the last of three is in the middle, the size of the others`, async (look) => {
      const { grid, cards, sideways } = await layOut(look, width, [loaf, buns, { ...loaf, name: "Focaccia" }]);
      const [first, , last] = cards;
      expect(last!.top).toBeGreaterThan(first!.bottom);
      expect(last!.left - grid.left).toBeCloseTo(grid.right - last!.right, 0);
      expect(last!.photo!.width).toBeCloseTo(first!.photo!.width, 0);
      expect(last!.align, "its words are not set like the others'").toBe(first!.align);
      expect(sideways).toBe(0);
    });
  }

  it.each(LOOKS)("%s: the only one is in the middle on a computer", async (look) => {
    const { grid, cards } = await layOut(look, 900, [loaf]);
    const [only] = cards;
    expect(only!.left - grid.left).toBeCloseTo(grid.right - only!.right, 0);
    expect(only!.right - only!.left).toBeCloseTo(grid.width / 2 - 10, 0);
  });
});
