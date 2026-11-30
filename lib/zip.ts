/**
 * Just enough of the ZIP format to take one file out of an export.
 *
 * Mailchimp, Squarespace and Substack hand over their subscriber lists as a
 * ZIP, and until 30 Nov 2026 the import refused one with "open it and upload
 * the CSV inside" — at the first step of the most common migration. This
 * reads the archive on the server instead, where the file is re-read on every
 * request anyway (lib/subscriber-import-store.ts).
 *
 * No dependency: the format is a directory at the end of the file pointing
 * at entries that are either stored or raw-deflated, and node:zlib inflates.
 *
 * ── AN ARCHIVE IS UNTRUSTED ──
 * Every size in it is the archive's own claim. The directory's uncompressed
 * size is not believed: inflation stops at `maxBytes` whatever the entry
 * says, so a few kilobytes that inflate to gigabytes (a "zip bomb") cost
 * `maxBytes` of memory and a refusal, never more. Offsets are bounds-checked
 * before every read. Encrypted entries, ZIP64 and compression methods other
 * than stored and deflate are refused rather than guessed at; no export tool
 * we import from produces them for a file this size.
 *
 * This file is pure, so the browser can list an archive too. Inflating is
 * environment-specific: lib/zip-inflate.ts on the server (node:zlib),
 * lib/zip-browser.ts in the browser (DecompressionStream). Both stop at a cap.
 */

export type ZipEntry = {
  /** The path inside the archive, e.g. "subscribed_members_export_ab12.csv". */
  name: string;
  /** 0 stored, 8 deflate. Anything else is refused on read. */
  method: number;
  encrypted: boolean;
  compressedSize: number;
  /** Where the entry's local header starts. */
  localOffset: number;
};

export type ZipReadError = "too_large" | "unsupported" | "corrupt";

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
/** End-of-directory record plus the longest comment it can carry. */
const EOCD_SEARCH = 22 + 0xffff;
/** ZIP64 marks a field it moved elsewhere with all ones. */
const ZIP64_MARK = 0xffffffff;

/**
 * Every entry in the archive's central directory, or null when there is no
 * readable directory (not a ZIP, truncated, or ZIP64).
 */
export function listZip(bytes: Uint8Array): ZipEntry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.byteLength;

  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - EOCD_SEARCH); i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;

  const count = view.getUint16(eocd + 10, true);
  const dirSize = view.getUint32(eocd + 12, true);
  const dirOffset = view.getUint32(eocd + 16, true);
  if (dirSize === ZIP64_MARK || dirOffset === ZIP64_MARK) return null;
  if (dirOffset + dirSize > eocd) return null;

  const names = new TextDecoder("utf-8");
  const entries: ZipEntry[] = [];
  let at = dirOffset;
  for (let n = 0; n < count; n++) {
    if (at + 46 > len || view.getUint32(at, true) !== CENTRAL_SIG) return null;
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    if (at + 46 + nameLen > len) return null;
    if (compressedSize === ZIP64_MARK || localOffset === ZIP64_MARK) return null;
    entries.push({
      name: names.decode(bytes.subarray(at + 46, at + 46 + nameLen)),
      method,
      encrypted: (flags & 1) === 1,
      compressedSize,
      localOffset,
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * One entry's bytes as stored: still deflated when method is 8. Bounds and
 * method checked here, so both inflaters start from the same refusals. A
 * stored entry over `maxBytes` is refused here; a deflated one is capped by
 * whichever inflater reads it.
 */
export function zipEntryData(
  bytes: Uint8Array,
  entry: ZipEntry,
  maxBytes: number,
): { method: 0 | 8; data: Uint8Array } | { error: ZipReadError } {
  if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
    return { error: "unsupported" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = entry.localOffset;
  if (at + 30 > bytes.byteLength || view.getUint32(at, true) !== LOCAL_SIG) {
    return { error: "corrupt" };
  }
  // The local header's own name and extra lengths: the extra field here can
  // differ from the central directory's copy.
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  const end = start + entry.compressedSize;
  if (end > bytes.byteLength) return { error: "corrupt" };
  const data = bytes.subarray(start, end);

  if (entry.method === 0 && data.byteLength > maxBytes) return { error: "too_large" };
  return { method: entry.method, data };
}
