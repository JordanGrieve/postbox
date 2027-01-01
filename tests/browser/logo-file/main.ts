import type { LogoGround } from "@/db/schema";
import { readLogoFile } from "@/lib/logo-file";

type Pixel = number[];

/** What tests/logo-file-browser.test.ts asks of the page, file as base64. */
export type ReadLogo = (file: { type: string; base64: string; ground: LogoGround }) => Promise<
  | {
      ok: true;
      png: string;
      preview: string;
      width: number;
      height: number;
      /** The finished PNG's first and last pixels, as RGBA. */
      corners: Pixel[];
      middle: Pixel;
      /** A quarter and three quarters of the way across the middle. */
      quarters: Pixel[];
    }
  | { ok: false; error: string }
>;
declare global {
  interface Window {
    readLogo: ReadLogo;
  }
}

window.readLogo = async ({ type, base64, ground }) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const read = await readLogoFile(new File([bytes], "logo", { type }), ground);
  if (!read.ok) return read;
  const { width, height } = read;
  const bitmap = await createImageBitmap(read.png);
  const ctx = new OffscreenCanvas(width, height).getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data];
  const png = Array.from(new Uint8Array(await read.png.arrayBuffer()), (b) => String.fromCharCode(b));
  return {
    ok: true,
    png: btoa(png.join("")),
    preview: read.preview,
    width,
    height,
    corners: [pixel(0, 0), pixel(width - 1, height - 1)],
    middle: pixel(width >> 1, height >> 1),
    quarters: [pixel(width >> 2, height >> 1), pixel((width * 3) >> 2, height >> 1)],
  };
};
