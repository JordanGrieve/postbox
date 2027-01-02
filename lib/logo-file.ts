import type { LogoGround } from "@/db/schema";
import { LOGO_EDGE, LOGO_PAPER, LOGO_PIXELS, fitWithin, readsOnEveryPaper } from "./brand-logo";

/**
 * Turn the logo file somebody chose into the PNG an email carries. Browser
 * only: it draws the file on a canvas.
 *
 * ── WHY IT IS REDRAWN AND NOT UPLOADED AS IT IS ──
 * Most logos are an SVG, which Gmail and Outlook do not show at all, or a
 * picture far bigger than an email needs. Every email pays for that again on
 * somebody's phone. Drawn here, what is stored is always a small PNG, with its
 * background painted in where it would be lost without it (see LOGO_PAPER).
 */
export const LOGO_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";

export type LogoFileResult =
  | { ok: true; png: Blob; preview: string; width: number; height: number }
  | { ok: false; error: string };

const UNREADABLE = "That file couldn’t be read as a picture. Try a PNG or a JPG.";

/** The room for the logo itself, inside its edge. */
const ROOM = {
  width: LOGO_PIXELS.width - 2 * LOGO_EDGE,
  height: LOGO_PIXELS.height - 2 * LOGO_EDGE,
};

export async function readLogoFile(file: File, ground: LogoGround): Promise<LogoFileResult> {
  try {
    return (await draw(file, ground)) ?? { ok: false, error: UNREADABLE };
  } catch {
    // A browser can refuse at any step: a file that moved after it was chosen,
    // or a picture it will draw but not give back. Each is the same to whoever
    // chose it, and saying nothing would look like a broken page.
    return { ok: false, error: UNREADABLE };
  }
}

async function draw(file: File, ground: LogoGround): Promise<LogoFileResult | null> {
  const isSvg = file.type === "image/svg+xml";
  const source = isSvg ? sizedSvg(await file.text()) : file;
  const img = source && (await loadImage(source));
  if (!img) return null;

  const drawn = fitWithin({ width: img.naturalWidth, height: img.naturalHeight }, ROOM);
  const size = { width: drawn.width + 2 * LOGO_EDGE, height: drawn.height + 2 * LOGO_EDGE };
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, LOGO_EDGE, LOGO_EDGE, drawn.width, drawn.height);
  if (!readsOnEveryPaper(ctx.getImageData(0, 0, size.width, size.height).data)) {
    // Behind what is already drawn.
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = LOGO_PAPER[ground];
    ctx.fillRect(0, 0, size.width, size.height);
  }

  const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  if (!png) return null;
  return { ok: true, png, preview: canvas.toDataURL("image/png"), ...size };
}

async function loadImage(source: Blob): Promise<HTMLImageElement | null> {
  const url = URL.createObjectURL(source);
  try {
    return await new Promise((done) => {
      const img = new Image();
      img.onload = () => done(img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null);
      img.onerror = () => done(null);
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * An SVG with its size written on it, as big as a logo is ever stored.
 *
 * Many say only what shape they are (a viewBox) and not how big. A browser
 * then picks a size of its own, or none, and the logo comes out blurred,
 * squashed or not at all. Null when it is not an SVG, or says neither.
 */
function sizedSvg(text: string): Blob | null {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement;
  if (!(svg instanceof SVGSVGElement)) return null;
  // A browser will not give back a canvas with a foreignObject on it. One that
  // requires an extension is never drawn (Illustrator keeps its editing data in
  // one), so it can go. Any other may be part of the logo, so the file is refused.
  for (const html of doc.querySelectorAll("foreignObject[requiredExtensions]")) html.remove();

  const box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const hasBox = box.length === 4 && box[2]! > 0 && box[3]! > 0;
  const shape = hasBox
    ? { width: box[2]!, height: box[3]! }
    : { width: inSvgUnits(svg.width), height: inSvgUnits(svg.height) };
  if (!(shape.width > 0 && shape.height > 0)) return null;

  const size = fitWithin(shape, ROOM, { grow: true });
  if (!hasBox) svg.setAttribute("viewBox", `0 0 ${shape.width} ${shape.height}`);
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  return new Blob([new XMLSerializer().serializeToString(doc)], { type: "image/svg+xml" });
}

/** A width or height in the units the SVG is drawn in, whether it was written
 *  in mm or px. 0 for a percentage, which says nothing without a page. */
function inSvgUnits({ baseVal }: SVGAnimatedLength): number {
  return baseVal.unitType === SVGLength.SVG_LENGTHTYPE_PERCENTAGE ? 0 : baseVal.value;
}
