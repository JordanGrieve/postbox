import {
  STARTER_CAMPAIGN_BODY,
  type CampaignProduct,
  type HeroImage,
  type TemplateKey,
} from "./newsletter";

/**
 * What a new campaign can start from.
 *
 * ── WHY TEMPLATES AT ALL ──
 * Jordan, 11 Sep 2026: "you assign a template for actions, ie, next drop,
 * signup". The signup one became its own feature — see lib/welcome.ts, which
 * sends automatically rather than waiting to be written. What is left is the
 * campaigns somebody sits down to write, and the observation behind
 * STARTER_CAMPAIGN_BODY applies to each of them: a blank field asks a
 * time-poor non-expert to do creative work at the moment they have the least
 * context, and a default turns creation into editing.
 *
 * ── FIVE, AND EACH ONE LOOKS DIFFERENT ──
 * There were ten from 28 Nov 2026, and Jordan, 30 Nov 2026: "there are too
 * many and so many look the same". They did: nine of the ten were "Hi
 * {first_name}," and three bracketed lines in whatever layout was already
 * selected, so choosing one changed the words and nothing you could see.
 * Now each template names its layout and brings its own pictures — a
 * photograph, a product grid, or both — so the preview changes shape the
 * moment a chip is pressed.
 *
 * From 2 Dec 2026 each one also has a look of its own, one per look: Next
 * drop in Journal, Launch in Feature, Offer in Poster, Event in Spotlight,
 * Thank you in Postcard. Four of those set the first paragraph as the
 * headline, so those templates open with a headline slot and greet by name
 * in the line after it; "Hi {first_name}," as a 34px headline in a colour
 * block is not a greeting anybody wants. Thank you keeps its greeting,
 * because Postcard has no headline.
 *
 * ── THE BRACKETS ARE DELIBERATE, HERE TOO ──
 * Every slot names the decision the author has to make rather than sounding
 * like finished prose, so nobody sends it unedited by mistake — and
 * `unfilledSlots` plus the composer's readiness checklist catch them if they
 * try. That is the opposite of the welcome email, whose default has no
 * brackets at all because it sends unattended.
 *
 * The photographs follow the same rule. They are SAMPLES — stock photos from
 * Unsplash, there so the template looks like what it makes — and a client's
 * customers must never be sent somebody else's product. `isSampleImage`
 * lets the readiness checklist count each one still in place as a
 * placeholder, exactly like a bracket.
 *
 * Pure data. Adding one is an entry in this array and nothing else.
 */

export type CampaignTemplate = {
  key: string;
  /** On the chip. */
  name: string;
  /** One line under the row, for the selected one. */
  description: string;
  /** Empty means "leave the subject alone" — only the blank start does that. */
  subject: string;
  body: string;
  /**
   * The layout this preset is written for, or undefined to leave whatever the
   * author has selected alone. Every template but the blank start names one:
   * the layout is most of what makes two templates look different.
   */
  templateKey?: TemplateKey;
  /** A sample photograph above the body. See isSampleImage. */
  hero?: HeroImage;
  /** Sample products under the body. Their photographs are samples too. */
  products?: CampaignProduct[];
};

/**
 * An Unsplash photograph, cropped by Unsplash's own image service.
 *
 * `fm=jpg` rather than `auto=format`: auto picks WebP or AVIF from the
 * request's Accept header, and Outlook on Windows renders neither. A fixed
 * width and height crop every sample to the same shape, so a product grid's
 * cards line up whatever the original photograph was.
 *
 * Heroes crop around faces: a centre crop of the Launch photograph to 3:2
 * kept the tracksuit and cut off the person wearing it. With no face in
 * the picture, the service falls back to the centre.
 */
function sample(photo: string, w: number, h: number, crop = ""): string {
  const at = crop ? `&crop=${crop}` : "";
  return `https://images.unsplash.com/photo-${photo}?w=${w}&h=${h}&fit=crop${at}&fm=jpg&q=80`;
}

const heroPhoto = (photo: string): string => sample(photo, 1200, 800, "faces");
const productPhoto = (photo: string): string => sample(photo, 600, 600);

/** One product card, with every field the author has to fill named as a slot. */
function sampleProduct(photo: string, price = "[Price]"): CampaignProduct {
  return { name: "[Product name]", imageUrl: productPhoto(photo), price, url: null };
}

const HERO_ALT = "[What the photo shows, for people with images turned off]";

export const CAMPAIGN_TEMPLATES: CampaignTemplate[] = [
  {
    key: "blank",
    name: "From scratch",
    description: "The bare structure, with the merge tags shown in place.",
    subject: "",
    body: STARTER_CAMPAIGN_BODY,
  },
  /**
   * ── NEXT DROP ──
   * The one Jordan asked for by name on 11 Sep 2026. A product grid and no
   * photograph above it: the new things ARE the pictures. It absorbed "Back
   * in stock", which was the same email about older things.
   */
  {
    key: "next_drop",
    name: "Next drop",
    description: "New things have landed: a line or two, then the products in a grid.",
    subject: "[What has landed] — new at {company}",
    templateKey: "journal",
    body: [
      "[What has landed, in a few words]",
      "",
      "Hi {first_name} — [what has just landed, in one sentence. Name the thing.]",
      "",
      "[When they can get it, and whether it is likely to sell out.]",
    ].join("\n"),
    products: [
      sampleProduct("1514228742587-6b1558fcca3d"),
      sampleProduct("1610701596007-11502861dcfa"),
      sampleProduct("1485955900006-10f4d324d411"),
      sampleProduct("1544816155-12df9643f363"),
    ],
  },
  /**
   * ── LAUNCH ──
   * Jordan, 27 Sep 2026, sending over a fashion brand's launch email: "this
   * would be a preset we would use." The look is the `editorial` layout in
   * lib/newsletter.ts; this is the copy shaped for it.
   *
   * It reads differently from the others on purpose, and each difference is
   * a property of that layout rather than a style preference:
   *
   *  - No greeting. The first block is set as the headline, so "Hi
   *    {first_name}," would be rendered in capitals across the middle of the
   *    page. The name goes in the line under it instead, where it still
   *    personalises the message.
   *  - The date and time are their own block, on three lines inside one
   *    paragraph (single newlines, so they stay one centred stack). That is
   *    the one fact a launch email exists to deliver, and it is the fact the
   *    email this came from had rendered at about 2.5:1 on black.
   *  - A photograph run to the edges, and a pair of products under it.
   */
  {
    key: "launch",
    name: "Launch",
    description: "Something is coming: a big photograph, a headline and the date it goes live.",
    subject: "[What is launching] is coming",
    templateKey: "editorial",
    body: [
      "[The headline — a few words, no full stop]",
      "",
      "[One sentence on what it is and who it is for, {first_name}.]",
      "",
      "Launching\n[Date]\n[Time]",
      "",
      "[Where to get it — a link, or the shop's opening time.]",
    ].join("\n"),
    hero: { url: heroPhoto("1515886657613-9f3515b0c78f"), alt: HERO_ALT },
    products: [
      sampleProduct("1521572163474-6864f9cf17ab"),
      sampleProduct("1618354691373-d851c5c3a990"),
    ],
  },
  {
    key: "offer",
    name: "Offer",
    description: "A sale or a discount code, with the things it is on.",
    subject: "[The offer, in a few words] — until [end date]",
    templateKey: "poster",
    body: [
      "[The offer, in a few words]",
      "",
      "Hi {first_name} — [the offer in one sentence: what is cheaper or free, and by how much.]",
      "",
      "Use the code\n[CODE]\nuntil [end date]",
      "",
      "[Where to use it — at the till, or a link to the shop — and anything it does not cover.]",
    ].join("\n"),
    hero: { url: heroPhoto("1607082348824-0a96f2a4b9da"), alt: HERO_ALT },
    products: [
      sampleProduct("1590874103328-eac38a683ce7", "[Now £ — was £]"),
      sampleProduct("1584917865442-de89df76afd3", "[Now £ — was £]"),
    ],
  },
  {
    key: "event",
    name: "Event",
    description: "An evening, a class, a tasting or an open day people can come to.",
    subject: "[Event name] — [date]",
    templateKey: "spotlight",
    body: [
      "[Event name]",
      "",
      "Hi {first_name} — [what the event is and who it is for, in one sentence.]",
      "",
      "[Date]\n[Time]\n[Where]",
      "",
      "[How to book or reply, how many places there are, and whether it costs anything.]",
    ].join("\n"),
    hero: { url: heroPhoto("1517248135467-4c7edcad34c4"), alt: HERO_ALT },
  },
  {
    key: "thank_you",
    name: "Thank you",
    description: "Thank your customers, and ask them for a review.",
    subject: "Thank you from {company}",
    templateKey: "postcard",
    body: [
      "Hi {first_name},",
      "",
      "[A sentence of thanks — for a year, a milestone, or simply for coming in.]",
      "",
      "[If you would like a review, ask here and put the link next to it.]",
      "",
      "[A last line, signed by a real person if you can.]",
    ].join("\n"),
    hero: { url: heroPhoto("1556742049-0cfed4f6a45d"), alt: HERO_ALT },
  },
];

/** Every photograph a template brings, exactly as the template spells it. */
export const SAMPLE_IMAGE_URLS: ReadonlySet<string> = new Set(
  CAMPAIGN_TEMPLATES.flatMap((t) => [
    ...(t.hero ? [t.hero.url] : []),
    ...(t.products ?? []).flatMap((p) => (p.imageUrl ? [p.imageUrl] : [])),
  ]),
);

/**
 * Is this one of the templates' sample photographs, still in place?
 *
 * Exact match, not "anything on images.unsplash.com": a client is free to
 * use an Unsplash photo of their own choosing, and that is a decision they
 * made rather than a placeholder they forgot.
 */
export function isSampleImage(url: string | null | undefined): boolean {
  return SAMPLE_IMAGE_URLS.has((url ?? "").trim());
}

/**
 * The photograph the welcome email's preview shows where the client's own
 * will go, until they add one.
 *
 * Jordan, 2 Dec 2026, looking at the Look picker: "can we also get
 * placeholder images so they get a better understanding of what it looks
 * like". Every look is built around a picture, and without one the preview
 * shows a layout that is not the one the client chose — Spotlight without
 * its photograph is just a page.
 *
 * It is the PREVIEW's, never the email's. Nothing saves it and nothing sends
 * it: the welcome screen says, beside the preview, that it is a sample and
 * that the email goes without a picture until one is added. A shop counter,
 * because that is most of who signs up to Postbox; the same photograph the
 * Thank you template brings, so isSampleImage already knows it.
 */
export const PREVIEW_SAMPLE_HERO: HeroImage = {
  url: heroPhoto("1556742049-0cfed4f6a45d"),
  alt: "A sample photo of a shop counter",
};

/**
 * The products the welcome email's preview shows where the client's own will
 * go, until they add some. Jordan, 3 Dec 2026: "add sample products to the
 * preview too", after the Look picker's cards got a pair.
 *
 * Every term of PREVIEW_SAMPLE_HERO applies: the PREVIEW's, never saved,
 * never sent, and said to be a sample in words beside the preview. The two
 * the picker draws (a plant from Next drop, a T-shirt from Launch), at the
 * email's own square crop, so these are the exact URLs those templates bring
 * and isSampleImage already knows them. Named as samples, because a product's
 * name is what the email shows under it and what its photo's alt text says.
 */
export const PREVIEW_SAMPLE_PRODUCTS: CampaignProduct[] = [
  {
    name: "Sample plant",
    price: "£12.00",
    imageUrl: productPhoto("1485955900006-10f4d324d411"),
    url: null,
  },
  {
    name: "Sample T-shirt",
    price: "£20.00",
    imageUrl: productPhoto("1618354691373-d851c5c3a990"),
    url: null,
  },
];
