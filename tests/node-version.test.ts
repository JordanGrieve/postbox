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

const indent = (line: string) => line.length - line.trimStart().length;

/**
 * Every setup-node step in a workflow, as the text of the whole step.
 *
 * ── TO THE END OF THE STEP, NOT TO THE NEXT ONE (5 Dec 2026) ──
 * This used to be one regex that read from the uses: line to the next "- "
 * item. A setup-node step that was the last of its job, or of the file, had
 * no next item, so it was never read, and a pin of 22 there passed (found by
 * CodeRabbit on the release PR #77). A step is its own "- " line and every
 * line indented deeper than that dash, so it ends at the next line that is
 * not: the next step, the next job, or the end of the file.
 */
function setupNodeSteps(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const steps: string[] = [];
  lines.forEach((line, at) => {
    if (!/^\s*(?:-\s+)?uses:\s*["']?actions\/setup-node@/.test(line)) return;
    // The step's "- " line: this one, or the nearest less indented above it.
    let start = at;
    while (start >= 0 && !(/^\s*-\s/.test(lines[start]!) && (start === at || indent(lines[start]!) < indent(line)))) {
      start -= 1;
    }
    expect(start, `setup-node on line ${at + 1} is not inside a list of steps`).toBeGreaterThanOrEqual(0);
    const dash = indent(lines[start]!);
    let end = start + 1;
    while (end < lines.length) {
      const next = lines[end]!;
      const blank = next.trim() === "" || next.trim().startsWith("#");
      if (!blank && indent(next) <= dash) break;
      end += 1;
    }
    steps.push(lines.slice(start, end).join("\n"));
  });
  return steps;
}

describe("the Node major", () => {
  it("is a bare major in .nvmrc", () => {
    expect(major).toMatch(/^\d+$/);
  });

  it("reads a setup-node step to its end, wherever it falls", () => {
    // The guard below is only as good as this. The cases are the ones the
    // old regex could not see: the last step of a job, and of the file.
    const lastOfFile = [
      "jobs:",
      "  a:",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "      - uses: actions/setup-node@v4",
      "        with:",
      "          node-version: 22",
    ].join("\n");
    const lastOfJob = [
      "jobs:",
      "  a:",
      "    steps:",
      "      - name: Node",
      "        uses: actions/setup-node@v4",
      "        with:",
      "          # a comment, then the pin",
      "          node-version: 22",
      "  b:",
      "    steps:",
      "      - run: echo next job",
    ].join("\n");
    const quoted = [
      "jobs:",
      "  a:",
      "    steps:",
      "      - uses: \"actions/setup-node@v4\"",
      "        with:",
      "          node-version: 22",
    ].join("\n");
    const singleQuoted = quoted.replace('"actions/setup-node@v4"', "'actions/setup-node@v4'");
    const [file] = setupNodeSteps(lastOfFile);
    expect(file).toMatch(/node-version: 22/);
    const job = setupNodeSteps(lastOfJob);
    expect(job).toHaveLength(1);
    expect(job[0]).toMatch(/^ {6}- name: Node/);
    expect(job[0]).toMatch(/node-version: 22/);
    expect(job[0]).not.toContain("next job");
    const [quotedStep] = setupNodeSteps(quoted);
    expect(quotedStep).toMatch(/node-version: 22/);
    const [singleQuotedStep] = setupNodeSteps(singleQuoted);
    expect(singleQuotedStep).toMatch(/node-version: 22/);
  });

  it("is what every workflow's setup-node reads, never a number of its own", () => {
    const dir = join(root, ".github/workflows");
    const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
    let steps = 0;
    for (const file of files) {
      for (const step of setupNodeSteps(readFileSync(join(dir, file), "utf8"))) {
        steps += 1;
        expect(step, `${file}: setup-node pins its own version`).not.toMatch(/^\s*node-version:/m);
        expect(step, `${file}: setup-node does not read .nvmrc`).toMatch(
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
