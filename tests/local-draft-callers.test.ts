import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Every page that renders an editor which keeps unsaved work on the device
 * (lib/use-local-draft.ts) says whose work it is keeping.
 *
 * `draftScope` is optional on Thread and Composer, so the component tests and
 * render harnesses can leave it out — and leaving it out means keeping
 * nothing, silently. That is the same shape tests/render-campaign-callers
 * guards: optional at the component turns into forgotten at the caller, and
 * nothing fails. So the call sites are read instead (2 Dec 2026).
 */

const EDITORS = ["Thread", "Composer"] as const;

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) tsxFiles(full, out);
    else if (entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** Each `<Editor …/>` element in the source, from its name to its close. */
function elements(src: string, name: string): string[] {
  const found: string[] = [];
  // Whitespace after the name: an element with props. "<Thread>" in prose
  // inside a comment has none, and is not a render.
  const open = new RegExp(`<${name}\\s`, "g");
  for (const m of src.matchAll(open)) {
    const end = src.indexOf("/>", m.index);
    found.push(src.slice(m.index, end === -1 ? undefined : end));
  }
  return found;
}

describe("pages that render a draft-keeping editor", () => {
  const files = ["app", "components"].flatMap((d) => tsxFiles(d));

  for (const name of EDITORS) {
    it(`<${name}> is always told whose drafts to keep`, () => {
      const renders = files.flatMap((file) =>
        elements(readFileSync(file, "utf8"), name).map((el) => ({ file, el })),
      );
      // A scan that finds nothing proves nothing.
      expect(renders.length, `no <${name}> found under app/ or components/`).toBeGreaterThan(0);
      for (const { file, el } of renders) {
        expect(el, `${file} renders <${name}> without draftScope`).toContain("draftScope=");
      }
    });
  }
});
