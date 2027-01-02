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

/** The photo made smaller, or the same file when it is not one, is small
 *  already, or cannot be read. Never throws. */
export async function shrinkPhoto(file: File): Promise<File> {
  const iphone = IPHONE.test(file.type);
  if (!PHOTO.test(file.type) || (file.size <= SMALL_ENOUGH && !iphone)) return file;
  try {
    const photo = await createImageBitmap(file);
    const scale = Math.min(1, LONGEST_SIDE / Math.max(photo.width, photo.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    const drawing = canvas.getContext("2d");
    if (!drawing) return file;
    // A JPEG has no see-through parts, and they would come out black.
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
