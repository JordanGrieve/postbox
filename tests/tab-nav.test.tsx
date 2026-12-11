// @vitest-environment happy-dom
import { startTransition, use, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
  A tab answers the tap at once (Jordan, 10 Dec 2026: "when changing tab it's
  very slow"). A query-string navigation never shows loading.tsx and the links
  are not prefetched, so until lib/use-tab-nav.ts nothing on screen moved
  before the server replied.

  The router here does what Next's does: push() puts a promise into state
  inside a transition, and the page suspends on it until the server answers.
*/

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/newsletters",
  useSearchParams: () => new URLSearchParams(),
}));
// The app router's Link only loads inside Next's bundler (here next/link is
// the pages router's). This is its linkClicked: a modified click is the
// browser's, anything else is offered to onNavigate and then pushed.
vi.mock("next/link", () => ({
  default: ({
    prefetch,
    onNavigate,
    href,
    ...rest
  }: React.ComponentProps<"a"> & {
    prefetch?: boolean;
    onNavigate?: (e: { preventDefault: () => void }) => void;
  }) => (
    <a
      {...rest}
      href={href}
      data-prefetch={String(prefetch)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        if (!prevented) router.push(href);
      }}
    />
  ),
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));

import MessageList from "../components/mail/MessageList";
import OverviewTabs from "../app/(dashboard)/newsletters/OverviewTabs";

let answer: (href: string | null) => void;

/** Mounts `page` for an href, and re-renders it when a push is answered. */
function App({ start, page }: { start: string; page: (href: string) => React.ReactNode }) {
  const [where, go] = useState<string | Promise<string>>(start);
  const href = typeof where === "string" ? where : use(where);
  router.push.mockImplementation((to: string) => {
    const reply = new Promise<string>((resolve) => {
      answer = (h) => resolve(h ?? start);
    });
    startTransition(() => go(reply));
    return to;
  });
  return page(href);
}

const overview = (href: string) => {
  const tab = href.includes("people") ? "people" : "newsletters";
  return (
    <OverviewTabs tab={tab} people={104}>
      <p>The {tab} rows</p>
    </OverviewTabs>
  );
};

const inbox = (href: string) => (
  <MessageList
    rows={[]}
    view={href.includes("closed") ? "closed" : "inbox"}
    counts={{ toReply: 0, done: 3 }}
    page={1}
    pageCount={1}
    total={0}
  />
);

const tab = (name: RegExp) => screen.getByRole("link", { name });

beforeEach(() => router.push.mockReset());
afterEach(cleanup);

describe("the newsletter tabs", () => {
  it("select the tapped tab and draw its skeleton before the server answers", async () => {
    const { container } = render(<App start="/newsletters" page={overview} />);
    tab(/People/).focus();
    await act(async () => void fireEvent.click(tab(/People/)));

    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/newsletters?tab=people");
    // Not answered yet.
    expect(tab(/People/).getAttribute("aria-current")).toBe("page");
    expect(tab(/People/).hasAttribute("data-on")).toBe(true);
    expect(tab(/Newsletters/).hasAttribute("aria-current")).toBe(false);
    expect(container.querySelector('.pbk[aria-busy="true"] .psb-list')).toBeTruthy();
    expect(screen.queryByText("The newsletters rows")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Loading people…");
    // The link that was pressed is still the link with focus.
    expect(document.activeElement).toBe(tab(/People/));

    await act(async () => answer("/newsletters?tab=people"));
    expect(screen.getByText("The people rows")).toBeTruthy();
    expect(container.querySelector(".pbk")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(document.activeElement).toBe(tab(/People/));
  });

  it("go back to the tab that is really showing if the navigation lands nowhere", async () => {
    render(<App start="/newsletters" page={overview} />);
    await act(async () => void fireEvent.click(tab(/People/)));
    expect(tab(/People/).getAttribute("aria-current")).toBe("page");
    await act(async () => answer(null));
    expect(tab(/Newsletters/).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("The newsletters rows")).toBeTruthy();
  });

  it("leave a cmd-click to the browser", async () => {
    render(<App start="/newsletters" page={overview} />);
    await act(async () => void fireEvent.click(tab(/People/), { metaKey: true }));
    expect(router.push).not.toHaveBeenCalled();
    expect(tab(/Newsletters/).getAttribute("aria-current")).toBe("page");
  });

  it("are links to each tab's own URL, the count read apart from the name", () => {
    render(<App start="/newsletters?tab=people" page={overview} />);
    expect(tab(/Newsletters/).getAttribute("href")).toBe("/newsletters");
    expect(tab(/People/).getAttribute("href")).toBe("/newsletters?tab=people");
    expect(tab(/People/).textContent).toBe("People, 104");
  });
});

describe("the inbox tabs", () => {
  it("do the same, with cards loading where the list was", async () => {
    const { container } = render(<App start="/inbox" page={inbox} />);
    expect(screen.getByText("All caught up")).toBeTruthy();
    await act(async () => void fireEvent.click(tab(/Done/)));

    expect(router.push).toHaveBeenCalledWith("/inbox?folder=closed");
    expect(tab(/Done/).getAttribute("aria-current")).toBe("page");
    expect(container.querySelectorAll(".pbm-list-scroll.pbk .pbm-card").length).toBeGreaterThan(0);
    expect(screen.queryByText("All caught up")).toBeNull();

    await act(async () => answer("/inbox?folder=closed"));
    expect(screen.getByText("Nothing done yet")).toBeTruthy();
    expect(container.querySelector(".pbk")).toBeNull();
  });

  it("draw the skeleton in a sheet the inbox and the conversation both load", () => {
    // components/ may not import it (tests/import-direction.test.ts).
    for (const page of ["inbox/page.tsx", "tickets/[id]/page.tsx"]) {
      const src = readFileSync(join(process.cwd(), "app/(dashboard)", page), "utf8");
      expect(src, page).toMatch(/import "[./]+skeleton\.css"/);
    }
  });
});
