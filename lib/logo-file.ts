import { LOGO_PIXELS, fitWithin } from "./brand-logo";

/**
 * Turn the logo file somebody chose into the PNG an email carries. Browser
 * only: it draws the file on a canvas.
 *
 * ── WHY IT IS REDRAWN AND NOT UPLOADED AS IT IS ──
 * Most logos are an SVG, which Gmail and Outlook do not show at all, or a
 * picture far bigger than an email needs. Every email pays for that again on
 * somebody's phone. Drawn here, what is stored is always a small PNG.
 */
export const LOGO_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";

export type LogoFileResult =
  | { ok: true; png: Blob; preview: string; width: number; height: number }
  | { ok: false; error: string };

const UNREADABLE = "That file couldn’t be read as a picture. Try a PNG or a JPG.";

export async function readLogoFile(file: File): Promise<LogoFileResult> {
  const isSvg = file.type === "image/svg+xml";
  const source = isSvg ? sizedSvg(await file.text()) : file;
  const img = source && (await loadImage(source));
  if (!img) return { ok: false, error: UNREADABLE };

  const size = fitWithin({ width: img.naturalWidth, height: img.naturalHeight }, LOGO_PIXELS);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { ok: false, error: UNREADABLE };
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, size.width, size.height);

  const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  if (!png) return { ok: false, error: UNREADABLE };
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
  if (svg.localName !== "svg") return null;

  const box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const hasBox = box.length === 4 && box[2]! > 0 && box[3]! > 0;
  const shape = hasBox
    ? { width: box[2]!, height: box[3]! }
    : {
        width: parseFloat(svg.getAttribute("width") ?? ""),
        height: parseFloat(svg.getAttribute("height") ?? ""),
      };
  if (!(shape.width > 0 && shape.height > 0)) return null;

  const size = fitWithin(shape, LOGO_PIXELS, { grow: true });
  if (!hasBox) svg.setAttribute("viewBox", `0 0 ${shape.width} ${shape.height}`);
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  return new Blob([new XMLSerializer().serializeToString(doc)], { type: "image/svg+xml" });
}
