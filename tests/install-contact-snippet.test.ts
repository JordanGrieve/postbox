import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The paste-in contact form is accessible as pasted (28 Nov 2026 review).
 *
 * It ships to the client's own customers, on the client's site, so it is
 * the one piece of Postbox markup most of them will ever use. It had
 * placeholders and nothing else: no <label> (1.3.1, 3.3.2) and no
 * autocomplete (1.3.5). Read from the source, as
 * tests/install-contact-prompt.test.ts reads the prompt beside it.
 */

const SRC = readFileSync(join(process.cwd(), "components/InstallView.tsx"), "utf8");
const start = SRC.indexOf("const snippetA = `");
const snippet = SRC.slice(start, SRC.indexOf("`;", start));

describe("the contact form snippet", () => {
  it("was found", () => {
    expect(start, "snippetA is not in InstallView.tsx").toBeGreaterThan(0);
    expect(snippet).toContain("<form");
  });

  it("labels every field, tied by id", () => {
    const fields = [...snippet.matchAll(/<(input|textarea)\b[^>]*>/g)].map((m) => m[0]);
    expect(fields.length, "no fields found in the snippet").toBe(3);
    for (const field of fields) {
      const id = field.match(/\bid="([^"]+)"/)?.[1];
      expect(id, `${field} has no id`).toBeTruthy();
      expect(snippet, `no <label for="${id}">`).toContain(`<label for="${id}">`);
    }
  });

  it("says what the personal fields hold, so a phone can fill them", () => {
    expect(snippet).toMatch(/name="name"[^>]*autocomplete="name"/);
    expect(snippet).toMatch(/name="email"[^>]*type="email"[^>]*autocomplete="email"/);
  });

  it("relies on no placeholder for a name", () => {
    expect(snippet).not.toContain("placeholder=");
  });
});
