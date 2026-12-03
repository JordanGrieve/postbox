import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";

/**
 * Every page that renders an editor which keeps unsaved work on the device
 * (lib/use-local-draft.ts) says whose work it is keeping.
 *
 * `draftScope` is optional on those editors, so the component tests and
 * render harnesses can leave it out — and leaving it out means keeping
 * nothing, silently. That is the same shape tests/render-campaign-callers
 * guards: optional at the component turns into forgotten at the caller, and
 * nothing fails. So the call sites are read instead (2 Dec 2026).
 *
 * The editors are FOUND, not listed: any component that calls useLocalDraft
 * is one, so the next editor wired to it is guarded without anybody
 * remembering to add it here.
 */

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) tsxFiles(full, out);
    else if (entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/**
 * One JSX opening tag, from `<Name` to the `>` that closes it — counting
 * braces, so a `>` inside a prop's expression (an arrow, a comparison) is
 * not taken for the end of the tag.
 */
function openingTag(src: string, start: number): string {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    else if (ch === ">" && depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

const files = ["app", "components"].flatMap((d) => tsxFiles(d));
const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));

/** Where each editor is typed into while its kept draft is looked for. */
const LOOKUP_TEST = "tests/local-draft-lookup.test.tsx";
const heldLookup = readFileSync(LOOKUP_TEST, "utf8");

/** Components that call useLocalDraft, by their default export's name. */
const editors = [...sources].flatMap(([file, src]) => {
  if (!/useLocalDraft\(/.test(src)) return [];
  const name = /export default function (\w+)/.exec(src)?.[1];
  return name ? [{ name, file }] : [];
});

describe("pages that render a draft-keeping editor", () => {
  it("finds the editors that keep drafts", () => {
    // A scan that finds nothing proves nothing.
    expect(editors.map((e) => e.name).sort()).toEqual(expect.arrayContaining(["Composer", "Thread"]));
  });

  for (const { name, file: home } of editors) {
    it(`<${name}> is always told whose drafts to keep`, () => {
      const renders = [...sources].flatMap(([file, src]) =>
        file === home
          ? []
          : [...src.matchAll(new RegExp(`<${name}\\s`, "g"))].map((m) => ({
              file,
              tag: openingTag(src, m.index),
            })),
      );
      expect(renders.length, `nothing under app/ or components/ renders <${name}>`).toBeGreaterThan(0);
      for (const { file, tag } of renders) {
        expect(tag, `${file} renders <${name}> without draftScope`).toMatch(/\sdraftScope=\{(?!null\})/);
      }
    });

    // The hook cannot stop typing itself: an editor that does not use
    // `checking` takes keystrokes a restore then replaces (3 Dec 2026).
    // Whether it does is behaviour, so it is tested by typing into the editor
    // while the lookup is held, in tests/local-draft-lookup.test.tsx; this
    // makes sure every editor found here is one that file renders. It used to
    // look for `.checking` in the source, which an editor could read and
    // still take the typing (CodeRabbit on #56).
    it(`<${name}> is typed into while a kept draft is being looked for`, () => {
      const from = `../${home.split(sep).join("/").replace(/\.tsx$/, "")}`;
      expect(heldLookup, `${LOOKUP_TEST} does not import ${name} from ${from}`).toContain(
        `import ${name} from "${from}";`,
      );
      expect(heldLookup, `${LOOKUP_TEST} never renders <${name}>`).toMatch(new RegExp(`<${name}\\s`));
    });
  }
});
