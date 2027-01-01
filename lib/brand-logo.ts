import type { BrandLogo, BrandLogos, LogoGround } from "@/db/schema";

/**
 * A workspace's logos: how big one is drawn, what a stored one must look like,
 * and the address it is served from. Pure, so the browser that shrinks the
 * file, the route that stores it and the email that shows it share one answer.
 */

/** The most room a logo gets at the top of an email, in CSS pixels. */
export const LOGO_BOX = { width: 200, height: 72 } as const;

/** Stored at three times that, for a phone's screen. */
export const LOGO_PIXELS = { width: 600, height: 216 } as const;

/**
 * The biggest PNG the upload takes. Four bytes for every pixel at full size,
 * and a little over, so nothing lib/logo-file.ts makes can be refused for it.
 */
export const LOGO_BYTES_MAX = 600_000;

type Size = { width: number; height: number };

/**
 * `size` made to fit inside `box`, its shape kept. Never made bigger unless
 * `grow`, which is for an SVG: it has no pixels to blur.
 */
export function fitWithin(size: Size, box: Size, { grow = false } = {}): Size {
  const scale = Math.min(box.width / size.width, box.height / size.height);
  const by = grow ? scale : Math.min(scale, 1);
  return {
    width: Math.max(1, Math.round(size.width * by)),
    height: Math.max(1, Math.round(size.height * by)),
  };
}

export function isLogoGround(value: unknown): value is LogoGround {
  return value === "light" || value === "dark";
}

const KEY = /^[0-9a-f]{32}$/;

/** The key in a requested file name, or null. See app/logo/[file]/route.ts. */
export function logoKeyFromFile(file: string): string | null {
  const key = file.endsWith(".png") ? file.slice(0, -".png".length) : "";
  return KEY.test(key) ? key : null;
}

/** A logo as an email or a screen shows it: where it is, and how big. */
export type EmailLogo = { url: string } & Size;

/** One for each kind of background, or just one of them. */
export type EmailLogos = Partial<Record<LogoGround, EmailLogo>>;

/**
 * The stored logos, ready to show, or null when there are none. A stored value
 * that is not a logo goes without, rather than into an email.
 *
 * The app's address is passed in, as everywhere near lib/newsletter.ts.
 */
export function emailLogos(stored: BrandLogos | null, appUrl: string): EmailLogos | null {
  const light = emailLogo(stored?.light, appUrl);
  const dark = emailLogo(stored?.dark, appUrl);
  if (!light && !dark) return null;
  return { ...(light && { light }), ...(dark && { dark }) };
}

function emailLogo(stored: BrandLogo | undefined, appUrl: string): EmailLogo | null {
  if (!stored || !KEY.test(stored.key)) return null;
  if (!(stored.width >= 1 && stored.height >= 1)) return null;
  return { url: `${appUrl}/logo/${stored.key}.png`, ...fitWithin(stored, LOGO_BOX) };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Every PNG ends with this empty chunk. */
const PNG_END = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

/**
 * The size of an uploaded PNG, or null for anything Postbox will not serve:
 * not a PNG, cut short, or bigger than the browser would ever have made it.
 *
 * The browser has already done all of this. It is checked again because the
 * upload is an address anybody signed in can post to.
 */
export function readLogoPng(bytes: Uint8Array): Size | null {
  if (bytes.length > LOGO_BYTES_MAX || bytes.length < 45) return null;
  if (!PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return null;
  if (!PNG_END.every((b, i) => bytes[bytes.length - PNG_END.length + i] === b)) return null;
  // The first chunk is the header: its length and name, then width and height.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isHeader = view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452;
  const size = { width: view.getUint32(16), height: view.getUint32(20) };
  const fits =
    size.width >= 1 &&
    size.height >= 1 &&
    size.width <= LOGO_PIXELS.width &&
    size.height <= LOGO_PIXELS.height;
  return isHeader && fits ? size : null;
}
