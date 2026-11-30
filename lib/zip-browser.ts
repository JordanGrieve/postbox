import { zipEntryData, type ZipEntry, type ZipReadError } from "./zip";

/**
 * One ZIP entry's contents in the browser, never more than `maxBytes` of
 * them whatever the archive claims (see lib/zip.ts). The server's twin is
 * lib/zip-inflate.ts.
 *
 * DecompressionStream("deflate-raw") is in every browser Postbox supports;
 * where it is missing this says "unsupported" rather than throwing, and the
 * page asks for a newer browser.
 *
 * The cap is enforced while reading: the stream is cancelled the moment the
 * output passes `maxBytes`, so an archive built to inflate to gigabytes costs
 * `maxBytes` and a refusal.
 */
export async function readZipEntryInBrowser(
  bytes: Uint8Array,
  entry: ZipEntry,
  maxBytes: number,
): Promise<Uint8Array | { error: ZipReadError }> {
  const raw = zipEntryData(bytes, entry, maxBytes);
  if ("error" in raw) return raw;
  if (raw.method === 0) return raw.data;
  if (typeof DecompressionStream === "undefined") return { error: "unsupported" };

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    // A copy: the stream must not hold a view onto the whole upload.
    const input = new Blob([raw.data.slice()]).stream();
    const reader = input.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { error: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { error: "corrupt" };
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
