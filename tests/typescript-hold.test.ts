import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * ── THE TYPESCRIPT HOLD IS HELD BY NPM TOO ──
 * TypeScript is held below 6.1 (the reason and the way out are in
 * .github/dependabot.yml; ENGINEERING.md section 8). Until 5 Dec 2026 only
 * Dependabot held it: package.json said "^6.0.3", which admits 6.1, so any
 * `npm update` or regenerated lockfile would have pulled 6.1 in and broken
 * lint and two guard tests (release review of PR #77).
 *
 * The ceiling is read from the Dependabot ignore, so lifting the hold there
 * without widening package.json (or the reverse) fails here instead of
 * drifting.
 */

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Version = { major: number; minor: number };
const below = (a: Version, b: Version) =>
  a.major < b.major || (a.major === b.major && a.minor < b.minor);

/** The Dependabot ignore's lower bound: ">=6.1" gives 6.1. */
function heldFrom(): Version {
  const m = read(".github/dependabot.yml").match(
    /- dependency-name: "typescript"\s*\n\s*versions: \[">=(\d+)\.(\d+)"\]/,
  );
  expect(m, "no typescript ignore in .github/dependabot.yml").not.toBeNull();
  return { major: Number(m![1]), minor: Number(m![2]) };
}

/**
 * The highest major.minor a range can resolve to. Only an exact version or a
 * tilde range has one below the next minor; a caret or anything looser
 * admits every later minor of its major, which is the bug this guards.
 */
function rangeCeiling(range: string): Version {
  const m = range.match(/^(~?)(\d+)\.(\d+)\.\d+$/);
  expect(m, `typescript "${range}" is not an exact version or a ~ range`).not.toBeNull();
  return { major: Number(m![2]), minor: Number(m![3]) };
}

describe("the TypeScript hold", () => {
  const pkg = JSON.parse(read("package.json")) as {
    devDependencies: Record<string, string>;
  };
  const lock = JSON.parse(read("package-lock.json")) as {
    packages: Record<string, { version?: string; devDependencies?: Record<string, string> }>;
  };
  const range = pkg.devDependencies["typescript"];

  it("is a range in package.json that cannot reach the held version", () => {
    const held = heldFrom();
    expect(range, "no typescript in devDependencies").toBeDefined();
    const ceiling = rangeCeiling(range!);
    expect(
      below(ceiling, held),
      `typescript "${range}" admits ${held.major}.${held.minor}, which Dependabot holds back`,
    ).toBe(true);
  });

  it("is the range the lockfile was made from", () => {
    expect(lock.packages[""]?.devDependencies?.["typescript"]).toBe(range);
  });

  it("is what the lockfile installs", () => {
    const held = heldFrom();
    const installed = lock.packages["node_modules/typescript"]?.version;
    expect(installed, "no typescript in package-lock.json").toBeDefined();
    const [major, minor] = installed!.split(".").map(Number);
    expect(
      below({ major: major!, minor: minor! }, held),
      `package-lock.json installs typescript ${installed}`,
    ).toBe(true);
  });
});
