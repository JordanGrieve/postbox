import { inflateRawSync } from "node:zlib";
import { zipEntryData, type ZipEntry, type ZipReadError } from "./zip";

/**
 * One ZIP entry's contents on the server, never more than `maxBytes` of them
 * whatever the archive claims (see lib/zip.ts). The browser's twin is
 * lib/zip-browser.ts.
 */
export function readZipEntry(
  bytes: Uint8Array,
  entry: ZipEntry,
  maxBytes: number,
): Uint8Array | { error: ZipReadError } {
  const raw = zipEntryData(bytes, entry, maxBytes);
  if ("error" in raw) return raw;
  if (raw.method === 0) return raw.data;
  try {
    return new Uint8Array(inflateRawSync(raw.data, { maxOutputLength: maxBytes }));
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    return { error: code === "ERR_BUFFER_TOO_LARGE" ? "too_large" : "corrupt" };
  }
}
