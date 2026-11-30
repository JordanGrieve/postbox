import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The navigation is the burger and the drawer up to 1024px, so on tablets
 * too (Jordan, 30 Nov 2026: "go to burger menu on tablet"). On an iPad the
 * 262px column beside the message list left the conversation about 280px
 * wide, and the setup checklist wrapped one word to a line.
 *
 * Three places must agree on the width, and nothing but this test ties
 * them together:
 *  - DRAWER_QUERY in MailNavShell.tsx, which decides in script whether the
 *    <nav> is a drawer (inert while closed) or the always-visible column;
 *  - the drawer block in globals.css, which moves it off-canvas;
 *  - the block in mail.css that shows the top bar and its burger.
 * If the script said "column" while the CSS drew a drawer, the closed drawer
 * would stay in the tab order; the other way round, the visible column would
 * be inert and nothing in it could be clicked.
 */
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/** The max-width of the @media block that contains `needle`. */
function widthOfBlockWith(css: string, needle: string): number {
  const at = css.indexOf(needle);
  expect(at, `${needle} not found`).toBeGreaterThan(-1);
  const head = css.lastIndexOf("@media", at);
  const m = /max-width:\s*(\d+)px/.exec(css.slice(head, css.indexOf("{", head)));
  expect(m, `no max-width on the block holding ${needle}`).not.toBeNull();
  return Number(m![1]);
}

describe("the drawer's breakpoint", () => {
  const shell = read("components/mail/MailNavShell.tsx");
  const query = /DRAWER_QUERY = "\(max-width: (\d+)px\)"/.exec(shell);

  it("is 1024px in the component, and the component uses it", () => {
    expect(query).not.toBeNull();
    expect(Number(query![1])).toBe(1024);
    expect(shell).toContain("useMediaQuery(DRAWER_QUERY)");
  });

  it("matches the drawer in globals.css", () => {
    expect(widthOfBlockWith(read("app/globals.css"), '.pb-sidebar[data-open="true"]')).toBe(
      Number(query![1]),
    );
  });

  it("matches the top bar and burger in mail.css", () => {
    expect(widthOfBlockWith(read("app/mail.css"), ".pbm-burger {")).toBe(Number(query![1]));
  });

  it("is always rendered, and only a phone hides it on a conversation", () => {
    // A tablet on /tickets/[id] has the list beside the thread and no other
    // way to the navigation, so the bar may not be left out of the markup.
    expect(shell).not.toContain('!pathname.startsWith("/tickets/") && (');
    expect(shell).toContain("data-thread=");
    expect(widthOfBlockWith(read("app/mail.css"), ".pbm-topbar[data-thread]")).toBe(768);
  });
});
