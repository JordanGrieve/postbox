/**
 * Make a photo small enough to email, in the browser, before it is sent.
 *
 * A photo straight from a phone is 3 to 12 MB, and a whole reply can carry 4
 * (REPLY_BYTES_MAX). At this size one still fills a laptop's screen and comes
 * to roughly half a megabyte, so a reply can carry several.
 */

const LONGEST_SIDE = 2000;
const QUALITY = 0.8;

/** Small enough already. Saving it again would only make it look worse. */
const SMALL_ENOUGH = 500_000;

/** The iPhone's own format, which most computers cannot open. Always changed
 *  to a JPEG where the browser can read one (Safari). */
const IPHONE = /^image\/hei[cf]$/;
const PHOTO = /^image\/(jpeg|png|webp|hei[cf])$/;

/** A JPEG has no see-through parts. A logo sent as one would arrive in a box. */
const MAY_BE_SEE_THROUGH = /^image\/(png|webp)$/;

/** Looked for in a small copy, where any part of one still shows. */
function isSeeThrough(photo: ImageBitmap): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const drawing = canvas.getContext("2d");
  if (!drawing) return true;
  drawing.drawImage(photo, 0, 0, 64, 64);
  const { data } = drawing.getImageData(0, 0, 64, 64);
  for (let alpha = 3; alpha < data.length; alpha += 4) if (data[alpha]! < 250) return true;
  return false;
}

/** Whether shrinkPhoto has anything to do. */
export const isBigPhoto = (file: File): boolean =>
  IPHONE.test(file.type) || (PHOTO.test(file.type) && file.size > SMALL_ENOUGH);

/** The photo made smaller, or the same file when it is not one, is small
 *  already, is see-through, or cannot be read. Never throws. */
export async function shrinkPhoto(file: File): Promise<File> {
  if (!isBigPhoto(file)) return file;
  const iphone = IPHONE.test(file.type);
  try {
    const photo = await createImageBitmap(file);
    if (MAY_BE_SEE_THROUGH.test(file.type) && isSeeThrough(photo)) {
      photo.close();
      return file;
    }
    const scale = Math.min(1, LONGEST_SIDE / Math.max(photo.width, photo.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    const drawing = canvas.getContext("2d");
    if (!drawing) return file;
    // For a see-through spot too small to have been noticed. It would be black.
    drawing.fillStyle = "white";
    drawing.fillRect(0, 0, canvas.width, canvas.height);
    drawing.drawImage(photo, 0, 0, canvas.width, canvas.height);
    photo.close();

    const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", QUALITY));
    if (!jpeg || (jpeg.size >= file.size && !iphone)) return file;
    return new File([jpeg], `${file.name.replace(/\.[^.]+$/, "")}.jpg`, {
      type: "image/jpeg",
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  }
}
