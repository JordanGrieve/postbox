import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * ── ONE NODE MAJOR ──
 * Until 3 Dec 2026 CI and .nvmrc said Node 22 while Vercel's project setting
 * ran 24.x, so every check passed on a runtime production did not use. Nothing
 * failed, because nothing compared the copies.
 *
 * .nvmrc is now the one place the major is written in the repo: both CI jobs
 * read it, and these pin @types/node and the install docs to it. Vercel's
 * setting lives in its dashboard, which no test can read; move it with
 * .nvmrc.
 */

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
const major = read(".nvmrc").trim();

describe("the Node major", () => {
  it("is a bare major in .nvmrc", () => {
    expect(major).toMatch(/^\d+$/);
  });

  it("is what every workflow's setup-node reads, never a number of its own", () => {
    const dir = join(root, ".github/workflows");
    const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
    let steps = 0;
    for (const file of files) {
      const text = readFileSync(join(dir, file), "utf8");
      // Each setup-node step and the `with:` block under it.
      for (const m of text.matchAll(/uses: actions\/setup-node@[^\n]*\n((?:\s+[^\n]*\n)*?)\s+- /g)) {
        steps += 1;
        const block = m[1]!;
        expect(block, `${file}: setup-node pins its own version`).not.toMatch(/^\s*node-version:/m);
        expect(block, `${file}: setup-node does not read .nvmrc`).toMatch(
          /^\s*node-version-file: \.nvmrc\s*$/m,
        );
      }
    }
    // Both CI jobs install Node. Finding none means the pattern broke, not
    // that the rule holds.
    expect(steps).toBeGreaterThanOrEqual(2);
  });

  it("is the major @types/node describes", () => {
    const pkg = JSON.parse(read("package.json")) as {
      devDependencies: Record<string, string>;
    };
    const range = pkg.devDependencies["@types/node"];
    expect(range, "no @types/node in devDependencies").toBeDefined();
    expect(range!.match(/^\D*(\d+)\./)?.[1], `@types/node ${range}`).toBe(major);
  });

  it("is the one the install instructions name", () => {
    const engineering = read("ENGINEERING.md").split("\n").find((l) => l.startsWith("| Install |"));
    expect(engineering, "ENGINEERING.md has no Install row").toBeDefined();
    expect(engineering).toContain(`Node ${major}`);

    const readme = read("README.md").split("\n").find((l) => l.includes("npm 11, Node"));
    expect(readme, "README.md names no Node version for install").toBeDefined();
    expect(readme).toContain(`Node ${major}`);
  });
});
