import { readLogoFile } from "@/lib/logo-file";

/** What tests/logo-file-browser.test.ts asks of the page, file as base64. */
export type ReadLogo = (file: { type: string; base64: string }) => Promise<
  | { ok: true; png: string; preview: string; width: number; height: number; corner: number[]; middle: number[] }
  | { ok: false; error: string }
>;
declare global {
  interface Window {
    readLogo: ReadLogo;
  }
}

window.readLogo = async ({ type, base64 }) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const read = await readLogoFile(new File([bytes], "logo", { type }));
  if (!read.ok) return read;
  // The finished PNG, decoded again: two of its pixels, as RGBA.
  const bitmap = await createImageBitmap(read.png);
  const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data];
  const png = Array.from(new Uint8Array(await read.png.arrayBuffer()), (b) => String.fromCharCode(b));
  return {
    ok: true,
    png: btoa(png.join("")),
    preview: read.preview,
    width: read.width,
    height: read.height,
    corner: pixel(0, 0),
    middle: pixel(bitmap.width >> 1, bitmap.height >> 1),
  };
};
