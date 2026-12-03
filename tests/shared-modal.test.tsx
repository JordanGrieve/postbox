// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import Modal from "../components/Modal";
import InviteMember from "../app/(dashboard)/settings/team/InviteMember";
import ModalButton from "../components/ModalButton";

/*
  Jordan, 17 Nov 2026: "we want every modal, modals on phone, all the same,
  buttons etc." One modal (components/Modal.tsx); the account details, the
  team invite and ModalButton (the access log's explainer) use it. The label
  manager did until labels went, 18 Nov 2026.
*/

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function sourceFiles(): string[] {
  return [
    ...readdirSync(join(ROOT, "app"), { recursive: true, encoding: "utf8" }).map((f) => join("app", f)),
    ...readdirSync(join(ROOT, "components"), { recursive: true, encoding: "utf8" }).map((f) =>
      join("components", f),
    ),
  ].filter((f) => f.endsWith(".tsx"));
}

describe("one modal", () => {
  it("no component builds its own dialog", () => {
    // Discovered, not listed: a guard is only as wide as its input.
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(50);
    const own = files.filter((f) => {
      if (f.replace(/\\/g, "/") === "components/Modal.tsx") return false;
      /*
        The contact panel, named and justified (28 Nov 2026). It is ONE
        element that is a column beside the thread above 1180px and a sheet
        over it below, so it cannot be a <dialog>: showModal() would make
        the column modal on a desktop. Below 1180px it takes the dialog role
        and the drawer's focus handling (lib/modal-focus.ts) instead; it is
        not a modal anyone opens with a button and content, which is what
        this guard is keeping on the shared component.
      */
      if (f.replace(/\\/g, "/") === "components/mail/ContactRail.tsx") return false;
      // Code only: the shared modal's history is told in comments.
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      return /<dialog\b/.test(src) || /role=\{?["'`]dialog/.test(src) || /aria-modal/.test(src);
    });
    expect(own, "these build a dialog instead of using components/Modal.tsx").toEqual([]);
  });

  it("every modal uses it", () => {
    for (const f of [
      "app/(admin)/admin/AccountsBrowser.tsx",
      "app/(dashboard)/settings/team/InviteMember.tsx",
      "components/ModalButton.tsx",
    ]) {
      expect(read(f), `${f} does not use the shared Modal`).toMatch(/import Modal from "@\/components\/Modal"/);
    }
  });
});

describe("Modal", () => {
  it("is empty while closed, and named by its heading when open", () => {
    const { rerender, container } = render(
      <Modal open={false} onClose={vi.fn()} title="Hello" closeLabel="Close hello">
        <p>body</p>
      </Modal>,
    );
    const dialog = container.querySelector("dialog")!;
    expect(dialog.open).toBe(false);
    expect(dialog.querySelector("h2")).toBeNull();

    rerender(
      <Modal open onClose={vi.fn()} title="Hello" closeLabel="Close hello">
        <p>body</p>
      </Modal>,
    );
    expect(dialog.open).toBe(true);
    const h2 = dialog.querySelector("h2")!;
    expect(h2.textContent).toBe("Hello");
    expect(dialog.getAttribute("aria-labelledby")).toBe(h2.id);
  });

  it("the cross and the backdrop both close it, through onClose", () => {
    const onClose = vi.fn();
    const { container } = render(
      <Modal open onClose={onClose} title="Hello" closeLabel="Close hello">
        <p>body</p>
      </Modal>,
    );
    const dialog = container.querySelector("dialog")!;
    fireEvent.click(screen.getByRole("button", { name: "Close hello" }));
    expect(dialog.open).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /*
    NVDA, 2 Dec 2026: "clickable" before the cross in every modal. The
    backdrop gesture was an onClick on the <dialog>; React gives such an
    element a no-op `onclick`, and Chrome announces anything with a click
    listener as clickable. It is heard at the document now.
  */
  describe("the backdrop closes it, with no click handler on the dialog", () => {
    const shown = (props: { closeOnLinkClick?: boolean } = {}) => {
      const onClose = vi.fn();
      const { container } = render(
        <Modal open onClose={onClose} title="Hello" closeLabel="Close hello" {...props}>
          <p className="body">body</p>
          <a href="#where">Somewhere</a>
        </Modal>,
      );
      const link = screen.getByRole("link", { name: "Somewhere" });
      link.addEventListener("click", (e) => e.preventDefault());
      return { dialog: container.querySelector("dialog")!, onClose, link };
    };

    it("carries none, so Chrome does not call it clickable", () => {
      const { dialog } = shown();
      expect(dialog.onclick, "the dialog has a click handler").toBeNull();
    });

    it("is still a click target on iOS, which needs a listener or cursor: pointer on what was tapped", () => {
      /*
        React's no-op onclick was what made iOS Safari turn a backdrop tap
        into a click. Without it, the dialog must say cursor: pointer, and
        hand auto back to its children so nothing inside changes.
      */
      const css = read("app/globals.css");
      expect(css).toMatch(/\n\.pb-modal\s*\{\s*cursor:\s*pointer;\s*\}/);
      expect(css).toMatch(/\n:where\(\.pb-modal\)\s*>\s*\*\s*\{\s*cursor:\s*auto;\s*\}/);
    });

    it("closes on a click on the backdrop, which lands on the dialog itself", () => {
      const { dialog, onClose } = shown();
      fireEvent.click(dialog);
      expect(dialog.open).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("stays open on a click inside, and on a link unless asked to close on one", () => {
      const { dialog, link } = shown();
      fireEvent.click(dialog.querySelector(".body")!);
      fireEvent.click(link);
      expect(dialog.open).toBe(true);
    });

    it("closes on a link inside when asked to", () => {
      const { dialog, link } = shown({ closeOnLinkClick: true });
      fireEvent.click(dialog.querySelector(".body")!);
      expect(dialog.open).toBe(true);
      fireEvent.click(link);
      expect(dialog.open).toBe(false);
    });
  });

  it("Escape can be held by the caller", () => {
    const { container } = render(
      <Modal open onClose={vi.fn()} title="Hello" closeLabel="Close hello" onEscape={() => true}>
        <p>body</p>
      </Modal>,
    );
    const dialog = container.querySelector("dialog")!;
    const cancel = new Event("cancel", { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented, "Escape was not held").toBe(true);
  });

  it("a closed modal is never drawn: no rule sets display on it unless it is open", () => {
    /*
      On 17 Nov 2026 the phone rule set display: flex on .pb-modal. An author
      display beats the browser's dialog:not([open]) { display: none }, so on
      a phone every closed modal was drawn on the page — the access log's
      explainer over its own button. Found by opening the live page at 375px.
    */
    const css = read("app/globals.css");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    // A selector whose TARGET is the dialog itself: its last compound is
    // .pb-modal plus attribute selectors. Not .pb-modal-inner, and not a
    // descendant like ".pb-modal .pbm-modal-body".
    const targetsModal = (s: string) => {
      const last = s.trim().split(/[\s>+~]+/).pop() ?? "";
      return /^\.pb-modal(\[[^\]]*\])*$/.test(last);
    };
    const offenders = rules
      .filter(([, , body]) => /(^|;|\s)display:\s*(?!none)/.test(body!))
      .map(([, sel]) => sel!.trim())
      .filter((sel) => sel.split(",").some((s) => targetsModal(s) && !s.includes("[open]")));
    expect(offenders, "these set display on a modal that may be closed").toEqual([]);
    expect(css).toMatch(/\.pb-modal:not\(\[open\]\)\s*\{\s*display:\s*none;/);
  });

  it("is the bottom sheet's shape on a phone, and centred otherwise", () => {
    const css = read("app/globals.css");
    const base = css.match(/\n\.pb-modal\s*\{([^}]*)\}/)![1]!;
    expect(base).toMatch(/margin:\s*auto;/);
    // No drop shadow: on the dark backdrop it drew a black halo round the
    // box ("remove the black circle", 17 Nov 2026).
    expect(base).toMatch(/box-shadow:\s*none;/);
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {", css.indexOf(".pb-modal {")));
    expect(phone).toMatch(/\.pb-modal,\s*\.pb-modal\[data-size="sm"\]\s*\{[^}]*margin: auto 0 0;/);
    expect(phone).toContain("animation: pb-sheet-up");
    expect(phone).toMatch(/\.pb-sheet-grip\s*\{[^}]*display: flex;/);
  });
});

describe("team: Add new member", () => {
  it("is a button at the top that opens the invite in a small modal", () => {
    const action = vi.fn(async () => {});
    const { container } = render(<InviteMember action={action} />);
    const dialog = container.querySelector("dialog.pb-modal") as HTMLDialogElement;
    expect(dialog.open).toBe(false);
    expect(dialog.getAttribute("data-size")).toBe("sm");

    fireEvent.click(screen.getByRole("button", { name: "Add new member" }));
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('input[type="email"][name="email"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Send invite" }).className).toContain("stg-button");
  });

  it("the page has no inline invite form any more, and the button sits in the header", () => {
    const page = read("app/(dashboard)/settings/team/page.tsx");
    expect(page).not.toContain('name="email"');
    expect(page).toMatch(/<header className="stg-head stg-head--action">[\s\S]*?<InviteMember[\s\S]*?<\/header>/);
  });
});

describe("ModalButton, and the access log's explainer behind it", () => {
  it("opens its children in the shared modal", () => {
    const { container } = render(
      <ModalButton label="Open it" title="Inside" closeLabel="Close inside">
        <p>the words</p>
      </ModalButton>,
    );
    const dialog = container.querySelector("dialog.pb-modal") as HTMLDialogElement;
    expect(dialog.open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain("the words");
    expect(dialog.querySelector("h2")?.textContent).toBe("Inside");
  });

  it("the access log's explainer is in the header's modal, not a section of the page", () => {
    // "put this message inside a modal, so put a button there that opens
    // this" (17 Nov 2026). All five paragraphs move, none is lost.
    const page = read("app/(dashboard)/settings/access-log/page.tsx");
    const header = page.slice(page.indexOf("<header"), page.indexOf("</header>"));
    expect(header).toContain("<ModalButton");
    expect(header).toContain('title="What this log does and does not say"');
    for (const phrase of [
      "entry into your workspace",
      "floor, not an inventory",
      "Still not covered",
      "never observed to end",
      "an audit trail we keep about",
    ]) {
      expect(header, `"${phrase}" is missing from the modal`).toContain(phrase);
    }
    const rest = page.slice(page.indexOf("</header>"));
    expect(rest, "the explainer is still a section of the page").not.toContain(
      "What this log does and does not say",
    );
  });
});

describe("no drop shadow on anything that floats over the page", () => {
  /*
    Jordan, 17 Nov 2026: "remove it from everywhere, if it's behind modals.
    it's not good." On the dark theme a big blur under an overlay draws a
    black halo. Every rule for an overlay surface must say box-shadow: none,
    and none of them may set a real shadow anywhere else in its file.
  */
  const overlays: [file: string, selector: string][] = [
    ["app/globals.css", ".pb-modal"],
    ["app/globals.css", ".pb-sidebar"],
    ["app/mail.css", ".pbm-menu"],
    ["app/mail.css", ".pbm-rail"],
    ["app/(admin)/impersonation-banner.css", ".pbi-panel"],
  ];
  for (const [file, selector] of overlays) {
    it(`${selector} (${file})`, () => {
      const css = read(file);
      const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rules = [...css.matchAll(new RegExp(`\\n\\s*${esc}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]!);
      expect(rules.length, `no rule for ${selector}`).toBeGreaterThan(0);
      for (const body of rules) {
        const shadow = body.match(/box-shadow:\s*([^;]+);/)?.[1];
        if (shadow === undefined) continue;
        expect(shadow.trim(), `${selector} has a drop shadow`).toBe("none");
      }
    });
  }
});
