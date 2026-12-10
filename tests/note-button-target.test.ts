import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
  22 Nov 2026 gap run: "Save note" was 31px tall, under the product's 44px
  (2.5.5, STYLE-GUIDE §4). It only appears once a note is typed, so no page
  sweep had ever seen it — which is why this reads the stylesheet instead.
*/
describe("the Save note button", () => {
  it("is at least --tap-min tall", () => {
    // It is the shared button since 10 Dec 2026, so the height is there.
    const notes = readFileSync(join(process.cwd(), "components/mail/ContactNotes.tsx"), "utf8");
    expect(notes).toContain('<Button className="pbn-save" type="submit"');
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    const rule = /\n\.stg-button\s*\{([^}]*)\}/.exec(css);
    expect(rule, "no .stg-button rule in app/globals.css").not.toBeNull();
    expect(rule?.[1]).toMatch(/min-height:\s*var\(--tap-min,\s*44px\)/);
  });
});
