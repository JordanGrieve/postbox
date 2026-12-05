import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * ── A HOLD IS HELD BY NPM TOO ──
 * Two dependencies are held back on purpose, each with its reason and its
 * way out beside its ignore in .github/dependabot.yml (ENGINEERING.md
 * section 8): TypeScript below 6.1, and ESLint below 10.
 *
 * Until 5 Dec 2026 only Dependabot held TypeScript: package.json said
 * "^6.0.3", which admits 6.1, so any `npm update` or regenerated lockfile
 * would have pulled it in (release review of PR #77). ESLint's hold was
 * added the same day, after PR #68 took it to 10 past three plugins whose
 * peer ranges stop at 9.
 *
 * The ceiling is read from each Dependabot ignore, so lifting a hold there
 * without widening package.json (or the reverse) fails here instead of
 * drifting.
 */

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Version = { major: number; minor: number };
const atMost = (a: Version, b: Version) =>
  a.major < b.major || (a.major === b.major && a.minor <= b.minor);
const show = (v: Version) => `${v.major}.${v.minor}`;

/** The Dependabot ignore's lower bound: ">=6.1" gives 6.1. */
function heldFrom(name: string): Version {
  const lines = read(".github/dependabot.yml").split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() === `- dependency-name: "${name}"`);
  expect(at, `no ${name} ignore in .github/dependabot.yml`).toBeGreaterThan(-1);
  // Only this entry's own lines: up to the next list item, so a missing
  // versions line cannot borrow the next entry's.
  const after = lines.slice(at + 1);
  const end = after.findIndex((l) => /^\s*-\s/.test(l));
  const entry = (end === -1 ? after : after.slice(0, end)).join("\n");
  const m = entry.match(/^\s*versions: \[">=(\d+)\.(\d+)"\]/m);
  expect(m, `the ${name} ignore names no ">=major.minor" version`).not.toBeNull();
  return { major: Number(m![1]), minor: Number(m![2]) };
}

/**
 * The first major.minor a range does NOT admit. An exact version or a tilde
 * stops at the next minor; a caret (from 1.0) at the next major. Anything
 * else is refused, because a range this cannot read is a range nobody has
 * checked against the hold.
 */
function firstExcluded(range: string): Version {
  const m = range.match(/^([~^]?)(\d+)\.(\d+)\.\d+$/);
  expect(m, `"${range}" is not an exact version, a ~ range or a ^ range`).not.toBeNull();
  const major = Number(m![2]);
  const minor = Number(m![3]);
  if (m![1] === "^" && major > 0) return { major: major + 1, minor: 0 };
  return { major, minor: minor + 1 };
}

const pkg = JSON.parse(read("package.json")) as {
  devDependencies: Record<string, string>;
};
const lock = JSON.parse(read("package-lock.json")) as {
  packages: Record<string, { version?: string; devDependencies?: Record<string, string> }>;
};

describe.each(["typescript", "eslint"])("the %s hold", (name) => {
  const range = pkg.devDependencies[name];

  it("is a range in package.json that cannot reach the held version", () => {
    const held = heldFrom(name);
    expect(range, `no ${name} in devDependencies`).toBeDefined();
    const stop = firstExcluded(range!);
    expect(
      atMost(stop, held),
      `${name} "${range}" admits ${show(held)}, which Dependabot holds back`,
    ).toBe(true);
  });

  it("is the range the lockfile was made from", () => {
    expect(lock.packages[""]?.devDependencies?.[name]).toBe(range);
  });

  it("is what the lockfile installs", () => {
    const held = heldFrom(name);
    const installed = lock.packages[`node_modules/${name}`]?.version;
    expect(installed, `no ${name} in package-lock.json`).toBeDefined();
    const [major, minor] = installed!.split(".").map(Number);
    expect(
      atMost({ major: major!, minor: minor! + 1 }, held),
      `package-lock.json installs ${name} ${installed}`,
    ).toBe(true);
  });
});
