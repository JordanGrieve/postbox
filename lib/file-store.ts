import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { del, get, list, put } from "@vercel/blob";

/**
 * Where the files themselves are kept: Vercel Blob, in a private store, so a
 * file can only be read through our own route. Production and staging have a
 * store each (DEPLOYMENT.md, "File storage").
 *
 * On a laptop with no store the files go in the computer's temporary folder,
 * so the whole feature runs without an account or a key.
 *
 * Nothing here knows whose a file is. lib/attachment-store.ts does.
 */

const hasBlobStore = () => !!(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
const onThisComputer = () => !hasBlobStore() && process.env.NODE_ENV !== "production";

/** False until a deployment has somewhere to put files. The reply box then has
 *  no button for them, and a customer's file waits where it is. */
export const canKeepFiles = (): boolean => hasBlobStore() || onThisComputer();

/**
 * The start of every key. Each database deletes the files it has no row for,
 * so if two ever shared a store, one without this would empty the other's.
 */
function environment(): string {
  const { VERCEL_ENV, DATABASE_ENV } = process.env;
  return VERCEL_ENV === "production" ? "production" : DATABASE_ENV?.trim().toLowerCase() || "undeclared";
}

export const allFiles = (): string => `${environment()}/ws/`;
export const workspaceFiles = (workspaceId: number): string => `${allFiles()}${workspaceId}/`;

/** Save a file and return its key. Throws when it cannot be saved. */
export async function saveFile(workspaceId: number, bytes: Uint8Array, mimeType: string): Promise<string> {
  const key = `${workspaceFiles(workspaceId)}${randomUUID()}`;
  if (onThisComputer()) {
    await mkdir(dirname(onDisk(key)), { recursive: true });
    await writeFile(onDisk(key), bytes);
  } else {
    // The same memory, not a second copy of a file that can be 25 MB.
    const same = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    await put(key, same, { access: "private", contentType: mimeType });
  }
  return key;
}

/** A saved file, or null when there is none under that key. */
export async function openFile(key: string): Promise<BodyInit | null> {
  if (onThisComputer()) {
    return readFile(onDisk(key)).then((b) => new Uint8Array(b), () => null);
  }
  const found = await get(key, { access: "private" });
  return found?.statusCode === 200 ? found.stream : null;
}

export async function deleteFiles(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  if (onThisComputer()) {
    await Promise.all(keys.map((key) => rm(onDisk(key), { force: true })));
  } else {
    await del(keys);
  }
}

export type KeptFile = { key: string; savedAt: Date };

/** Every saved file whose key starts like this, a page at a time. */
export async function* listFiles(prefix: string): AsyncGenerator<KeptFile[]> {
  if (onThisComputer()) {
    const names = await readdir(onDisk(prefix), { recursive: true }).catch(() => []);
    const found = await Promise.all(
      names.map(async (name) => {
        const key = `${prefix}${name.split("\\").join("/")}`;
        const info = await stat(onDisk(key));
        return info.isFile() ? [{ key, savedAt: info.mtime }] : [];
      }),
    );
    yield found.flat();
    return;
  }
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    yield page.blobs.map((b) => ({ key: b.pathname, savedAt: b.uploadedAt }));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
}

const onDisk = (key: string) => join(tmpdir(), "postbox-files", ...key.split("/"));
