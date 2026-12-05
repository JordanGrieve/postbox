/*
  The browser harness's static server (tests/browser/harness.ts) serves its
  own folder and nothing beside it. It checked `file.startsWith(dir)`, which
  a sibling folder whose name begins with the served one's passed: a
  request with its slashes encoded walked out into it (5 Dec 2026). Only a
  test on 127.0.0.1 ever talks to it, but a check that says "inside" should
  mean inside.
*/
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveInside, serveDir } from "./browser/harness";

let root = "";
let dir = "";
let served: { url: string; close(): Promise<void> } | undefined;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "postbox-serve-"));
  dir = join(root, "site");
  // The sibling's name starts with the served folder's: the case a bare
  // startsWith let through.
  const sibling = join(root, "site-private");
  mkdirSync(dir);
  mkdirSync(sibling);
  writeFileSync(join(dir, "index.html"), "home");
  writeFileSync(join(dir, "app.js"), "console.log(1)");
  writeFileSync(join(sibling, "secret.txt"), "secret");
  writeFileSync(join(root, "outside.txt"), "outside");
  served = await serveDir(dir);
});

afterAll(async () => {
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

const ESCAPES = [
  "/..%2Fsite-private%2Fsecret.txt",
  "/..%2Foutside.txt",
  "/%2E%2E%2Fsite-private%2Fsecret.txt",
  "/..%5Csite-private%5Csecret.txt",
  "/app.js%2F..%2F..%2Fsite-private%2Fsecret.txt",
];

describe("resolveInside", () => {
  it("finds the files in the folder, and index.html for /", () => {
    expect(resolveInside(dir, "/")).toBe(join(dir, "index.html"));
    expect(resolveInside(dir, "/app.js")).toBe(join(dir, "app.js"));
  });

  it.each(ESCAPES)("names nothing outside the folder for %s", (path) => {
    const file = resolveInside(dir, path);
    // A backslash is a separator on Windows and an ordinary character
    // elsewhere, where %5C names an odd file INSIDE the folder; either is
    // fine. Outside it is not.
    expect(file === null || file.startsWith(dir + sep), String(file)).toBe(true);
  });

  it("refuses a path that does not decode", () => {
    expect(resolveInside(dir, "/%E0%A4%A")).toBeNull();
  });
});

describe("serveDir", () => {
  it("serves the folder", async () => {
    const home = await fetch(served!.url);
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("home");
    const script = await fetch(`${served!.url}app.js`);
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/);
  });

  it.each(ESCAPES)("answers 404, and nothing from outside, for %s", async (path) => {
    const res = await fetch(served!.url.replace(/\/$/, "") + path);
    const body = await res.text();
    expect(res.status, body).toBe(404);
    expect(body).not.toMatch(/secret|outside/);
  });
});
