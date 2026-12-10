import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/*
  What sits on top of what, held to the list in app/globals.css.

  Jordan, 10 Dec 2026: "top right when spectating should be behind modals".
  The impersonation pill was z-index 200 in one file and the menu drawer 60
  in another, and nobody reading either could see the two disagreed.
*/

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

const files = ["app", "components"].flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" }).map((f) => join(dir, f)),
);
const sheets = files.filter((f) => f.endsWith(".css"));
const components = files.filter((f) => f.endsWith(".tsx"));

const tokens = new Map(
  [...noComments(read("app/globals.css")).matchAll(/(--z-[\w-]+):\s*(\d+);/g)].map((m) => [m[1]!, Number(m[2])]),
);

describe("z-index", () => {
  it("is always a token from globals.css, in every stylesheet", () => {
    const uses = sheets.flatMap((f) =>
      [...noComments(read(f)).matchAll(/z-index:\s*([^;}]+)/g)].map((m) => ({ f, value: m[1]!.trim() })),
    );
    // Discovered, so a broken search is a failure and not a clean result.
    expect(uses.length).toBeGreaterThan(15);
    const wrong = uses.filter(({ value }) => {
      const name = value.match(/^var\((--z-[\w-]+)\)$/)?.[1];
      return !name || !tokens.has(name);
    });
    expect(wrong, "write a --z-* token from app/globals.css").toEqual([]);
  });

  it("is never an inline style", () => {
    expect(components.length).toBeGreaterThan(50);
    expect(components.filter((f) => /zIndex/.test(read(f)))).toEqual([]);
  });

  it("puts the pill over the trial banner, and under the drawer, every sheet and the skip link", () => {
    const order = [
      "--z-raised",
      "--z-sticky",
      "--z-site-menu",
      "--z-header",
      "--z-menu",
      "--z-menu-point",
      "--z-topbar",
      "--z-trial",
      "--z-pill",
      "--z-drawer-scrim",
      "--z-drawer",
      "--z-sheet-scrim",
      "--z-sheet",
      "--z-skip-link",
    ];
    expect([...tokens.keys()].sort()).toEqual([...order].sort());
    const values = order.map((name) => tokens.get(name)!);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(new Set(values).size).toBe(values.length);
  });

  it("each of them reads its own token", () => {
    const layer = (file: string, selector: string) => {
      const css = noComments(read(file));
      const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, sel]) => sel!.trim() === selector)
        .map(([, , body]) => body!.match(/z-index:\s*([^;]+);/)?.[1])
        .filter(Boolean);
      return found[0];
    };
    expect(layer("app/(admin)/impersonation-banner.css", ".pbi-banner")).toBe("var(--z-pill)");
    expect(layer("components/trial-banner.css", ".pbt-slot")).toBe("var(--z-trial)");
    expect(layer("app/globals.css", ".pb-sidebar")).toBe("var(--z-drawer)");
    expect(layer("app/globals.css", ".pb-scrim")).toBe("var(--z-drawer-scrim)");
    expect(layer("app/mail.css", ".pbm-rail")).toBe("var(--z-sheet)");
    expect(layer("app/mail.css", ".pbm-rail-scrim")).toBe("var(--z-sheet-scrim)");
    expect(layer("app/globals.css", ".pb-skip")).toBe("var(--z-skip-link)");
  });

  it("nothing traps the drawer or the contact sheet under the pill", () => {
    // Inside an ancestor that makes its own stacking context, no z-index of
    // theirs could reach above the pill.
    const trap = /(^|[;\s])(z-index|transform|filter|backdrop-filter|will-change|isolation|opacity|perspective|contain|container-type|mix-blend-mode)\s*:/;
    const ancestors = [".pb-shell", ".pb-main", ".pbm-main", ".pbm-page", ".pbm-thread", ".pbm .pb-main"];
    let seen = 0;
    for (const f of sheets) {
      for (const [, sel, body] of noComments(read(f)).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!sel!.split(",").some((s) => ancestors.includes(s.trim()))) continue;
        seen++;
        expect(body, `${f}: ${sel!.trim()} makes a stacking context`).not.toMatch(trap);
      }
    }
    expect(seen).toBeGreaterThan(4);
  });
});
