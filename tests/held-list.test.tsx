// @vitest-environment happy-dom
import { Suspense, use } from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, cleanup, fireEvent, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import MessageList from "../components/mail/MessageList";
import HeldMessageList from "../components/mail/HeldMessageList";
import InboxLoading from "../app/(dashboard)/inbox/loading";
import {
  heldList,
  noteSearch,
  noteTabMove,
  resetHeldList,
  tabMoveInto,
} from "../components/mail/held-list";
import type { MailRow } from "../components/mail/types";

/*
  The list that stays on screen while the next one loads (14 Dec 2026).

  Jordan: "sometimes the skeleton that pre loads is the wrong one". With link
  prefetching off, the first click from /inbox into a conversation fell
  through to (dashboard)/loading.tsx, the whole three-pane skeleton,
  replacing the list just clicked in. Reproduced in a scratch Next 16.4.6
  app with the same route shape before this was written. The tabs' thumb
  slides with useTabNav's `shown`, and a list that replaces another
  mid-slide finishes it.
*/

const nav = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  search: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/inbox",
  useParams: () => nav.params,
  useSearchParams: () => nav.search,
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));
// The app router's Link only loads inside Next's bundler; as in
// tests/tab-nav.test.tsx, a plain click is offered to onNavigate.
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
        e.preventDefault();
        onNavigate?.({ preventDefault: () => undefined });
      }}
    />
  ),
}));

/** The window's width, for what asks with matchMedia. */
function atWidth(px: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: px <= Number(/max-width: (\d+)px/.exec(query)![1]),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => {
  atWidth(1280);
  resetHeldList();
  nav.params = {};
  nav.search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = {
  id: 7,
  name: "Lesley Calder",
  email: "lesley@example.com",
  subject: "Website contact form",
  preview: "Hope you are well.",
  time: "2h",
  source: "contact_form",
  status: "open",
  orderId: null,
} satisfies MailRow;

const list = { rows: [row], counts: { toReply: 1, done: 4 }, page: 1, pageCount: 1, total: 1 };

describe("what is held", () => {
  it("nothing until a real list has mounted", () => {
    expect(heldList()).toBeNull();
    render(<MessageList {...list} view="inbox" />);
    expect(heldList()?.rows).toEqual([row]);
  });

  it("for a second after the list goes, then nothing", () => {
    const { unmount } = render(<MessageList {...list} view="inbox" />);
    unmount();
    expect(heldList(Date.now() + 500)).not.toBeNull();
    expect(heldList(Date.now() + 1500)).toBeNull();
  });

  it("for as long as the stand-in is up, however slow the server (23 Dec 2026)", () => {
    // Clicking a second conversation more than a second after the first,
    // before either had loaded, swapped the list for a skeleton.
    const real = render(<MessageList {...list} view="inbox" />);
    nav.params = { id: "7" };
    const standIn = render(<HeldMessageList />);
    real.unmount();
    expect(heldList(Date.now() + 1500)?.rows).toEqual([row]);
    standIn.unmount();
    expect(heldList(Date.now() + 1500)).toBeNull();
  });

  it("a held stand-in does not hold itself", () => {
    render(<MessageList {...list} view="closed" held />);
    expect(heldList()).toBeNull();
  });
});

/*
  "Done" tapped beside an open conversation leaves /tickets/[id] for /inbox,
  a new route, whose loading.tsx drew bars over everything. Jordan, 2 Jan 2027:
  "when change to done, there is a skeleton for stuff that is the same".
*/
describe("/inbox while it loads", () => {
  it("coming from a conversation, only the cards are a skeleton", () => {
    render(<MessageList {...list} view="inbox" selectedId={7} hideOnMobile />).unmount();
    nav.search = new URLSearchParams("folder=closed");
    const { container } = render(<InboxLoading />);
    expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /To reply/ }).textContent).toContain("1");
    const done = screen.getByRole("link", { name: /Done/ });
    expect(done.textContent).toContain("4");
    expect(done.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("searchbox", { name: "Search messages" })).toBeTruthy();
    expect(container.querySelector(".pbm-list")!.hasAttribute("data-hide-mobile")).toBe(false);
    expect(container.querySelector(".pbm-list-head .pbk-fill, .pbm-list-head .pbk-text")).toBeNull();
    expect(container.querySelector(".pbm-list-scroll .pbm-card .pbk-text")).not.toBeNull();
    expect(screen.queryByRole("link", { name: /Lesley/ })).toBeNull();
  });

  it("with nothing held, it names the tabs and the search, and marks the tab being opened", () => {
    nav.search = new URLSearchParams("folder=closed");
    const { container } = render(<InboxLoading />);
    const head = container.querySelector(".pbm-list-head")!;
    expect(head.querySelector(".pbk-fill, .pbk-text")).toBeNull();
    // Room for the counts, which nobody knows yet.
    const counts = [...head.querySelectorAll<HTMLElement>(".pbm-tab-count")];
    expect(counts.map((el) => el.style.visibility)).toEqual(["hidden", "hidden"]);
    for (const count of counts) count.remove();
    expect([...head.querySelectorAll(".pbm-tab")].map((t) => [t.textContent, t.hasAttribute("data-on")])).toEqual([
      ["To reply", false],
      ["Done", true],
    ]);
    expect(head.querySelector(".pbm-search")!.textContent).toBe("Search messages…");
  });
});

/*
  The setup strip is some 330px tall at the top of a phone's list. Without it
  the stand-in's cards moved down as the page arrived, and a tap meant for a
  conversation landed on a setup step (found in review, 2 Jan 2027).
*/
describe("the setup strip on a phone, while /inbox loads", () => {
  const strip = <p>Get set up</p>;
  const back = () => render(<InboxLoading />).container.querySelector(".pbm-list-scroll")!;
  const openOne = () => render(<MessageList {...list} view="inbox" selectedId={7} hideOnMobile />).unmount();

  beforeEach(() => atWidth(375));

  it("is there from the start, coming back to an inbox that had it", () => {
    render(<MessageList {...list} view="inbox" intro={strip} />).unmount();
    openOne();
    const column = back();
    expect(column.firstElementChild!.textContent).toBe("Get set up");
    expect(screen.getByRole("link", { name: /Lesley/ })).toBeTruthy();
  });

  it("is not drawn for an inbox that had none, and the conversations are", () => {
    render(<MessageList {...list} view="inbox" intro={null} />).unmount();
    openOne();
    expect(back().textContent).not.toContain("Get set up");
    expect(screen.getByRole("link", { name: /Lesley/ })).toBeTruthy();
  });

  it("holds the cards back when a conversation was opened first, so there's nothing to mis-tap", () => {
    openOne();
    back();
    expect(screen.queryByRole("link", { name: /Lesley/ })).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search messages" })).toBeTruthy();
  });

  it("does not hold them back on a wide screen, which has no strip", () => {
    atWidth(1280);
    openOne();
    back();
    expect(screen.getByRole("link", { name: /Lesley/ })).toBeTruthy();
  });
});

/*
  The stand-in is replaced by the page when it arrives, and the focus in it
  went to the top of the page, so somebody typing lost the rest of the word.
*/
describe("the focus, as the page replaces the stand-in", () => {
  /** /inbox arriving: its loading.tsx, then its list. */
  async function arrive(during: () => HTMLElement) {
    render(<MessageList {...list} view="inbox" intro={null} />).unmount();
    let land = () => {};
    const waiting = new Promise<void>((done) => (land = done));
    function Page() {
      use(waiting);
      return <MessageList {...list} view="inbox" intro={null} />;
    }
    await act(async () => {
      render(
        <Suspense fallback={<InboxLoading />}>
          <Page />
        </Suspense>,
      );
    });
    const before = during();
    before.focus();
    await act(async () => land());
    return before;
  }

  it.each([
    ["the search box", () => screen.getByRole("searchbox", { name: "Search messages" })],
    ["a tab", () => screen.getByRole("link", { name: /Done/ })],
    ["a conversation", () => screen.getByRole("link", { name: /Lesley/ })],
  ])("stays on %s", async (_, find) => {
    const before = await arrive(find);
    expect(before.isConnected, "the stand-in was not replaced").toBe(false);
    expect(document.activeElement).toBe(find());
  });

  it("is left alone when it has gone somewhere else", async () => {
    const elsewhere = document.body.appendChild(document.createElement("button"));
    await arrive(() => elsewhere);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("is not given to a list opened later", () => {
    const { unmount } = render(<MessageList {...list} view="inbox" />);
    screen.getByRole("searchbox").focus();
    unmount();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 1500 });
    render(<MessageList {...list} view="inbox" />);
    vi.useRealTimers();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("HeldMessageList", () => {
  it("draws the list skeleton when nothing is held (a cold load)", () => {
    render(<HeldMessageList hideOnMobile />);
    const status = screen.getByRole("status", { name: "Loading messages" });
    expect(status.getAttribute("data-hide-mobile")).not.toBeNull();
    expect(screen.queryByRole("link", { name: /Lesley/ })).toBeNull();
  });

  it("a row click keeps the same rows, with the clicked one selected", () => {
    render(<MessageList {...list} view="inbox" />);
    nav.params = { id: "7" };
    render(<HeldMessageList />);
    const cards = screen.getAllByRole("link", { name: /Lesley Calder/ });
    // The original list and the stand-in: only the stand-in has it selected.
    expect(cards).toHaveLength(2);
    expect(cards[1].getAttribute("aria-current")).toBe("true");
    expect(cards[0].getAttribute("aria-current")).toBeNull();
  });

  it("a search stays put when one of its results is opened, and after it loads", () => {
    const other = { ...row, id: 8, name: "Marcus Bell", email: "marcus@example.com" } satisfies MailRow;
    const two = { ...list, rows: [row, other], total: 2 };
    const box = () => screen.getByRole<HTMLInputElement>("searchbox");
    const inbox = render(<MessageList {...two} view="inbox" />);
    fireEvent.change(box(), { target: { value: "lesley" } });
    inbox.unmount();

    nav.params = { id: "7" };
    const standIn = render(<HeldMessageList />);
    expect(box().value).toBe("lesley");
    expect(screen.queryByRole("link", { name: /Marcus/ })).toBeNull();
    standIn.unmount();

    render(<MessageList {...two} view="inbox" selectedId={7} hideOnMobile />);
    expect(box().value).toBe("lesley");
    expect(screen.queryByRole("link", { name: /Marcus/ })).toBeNull();
  });

  it("a list with nothing held starts with an empty search", () => {
    noteSearch("lesley");
    render(<MessageList {...list} view="inbox" />);
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("");
  });

  it("another tab keeps the tabs, marks the new one, and shows no old rows", () => {
    const { unmount } = render(<MessageList {...list} view="inbox" />);
    unmount();
    nav.search = new URLSearchParams("folder=closed");
    const { container } = render(<HeldMessageList />);
    expect(screen.queryByRole("link", { name: /Lesley/ })).toBeNull();
    const done = screen.getByRole("link", { name: /Done/ });
    expect(done.hasAttribute("data-on")).toBe(true);
    expect(container.querySelector(".pbm-tabs")?.getAttribute("data-view")).toBe("closed");
    expect(container.querySelector(".pbm-list-scroll")?.getAttribute("aria-busy")).toBe("true");
  });

  it("another page of the same tab is pending too", () => {
    render(<MessageList {...list} pageCount={3} view="inbox" />);
    nav.search = new URLSearchParams("page=2");
    render(<HeldMessageList />);
    // Only the original list's card: the stand-in shows skeleton cards.
    expect(screen.getAllByRole("link", { name: /Lesley/ })).toHaveLength(1);
  });
});

describe("the tab slide", () => {
  it("the thumb follows the tab drawn as selected", () => {
    const { container } = render(<MessageList {...list} view="closed" />);
    expect(container.querySelector(".pbm-tabs")?.getAttribute("data-view")).toBe("closed");
    expect(container.querySelector(".pbm-tab-thumb")).not.toBeNull();
  });

  it("a tap records the slide, so the list that replaces this one can finish it", () => {
    render(<MessageList {...list} view="inbox" />);
    expect(tabMoveInto("closed")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: /Done/ }));
    expect(tabMoveInto("closed")?.from).toBe("inbox");
  });

  it("a list mounted mid-slide finishes it from where it was", () => {
    noteTabMove("inbox", "closed", Date.now() - 80);
    const { container } = render(<MessageList {...list} view="closed" />);
    const tabs = container.querySelector(".pbm-tabs")!;
    expect(tabs.getAttribute("data-from")).toBe("inbox");
    const delay = (container.querySelector(".pbm-tab-thumb") as HTMLElement).style.animationDelay;
    expect(Number.parseFloat(delay)).toBeLessThanOrEqual(-80);
  });

  it("a slide already over is not replayed", () => {
    noteTabMove("inbox", "closed", Date.now() - 500);
    expect(tabMoveInto("closed")).toBeNull();
    const { container } = render(<MessageList {...list} view="closed" />);
    expect(container.querySelector(".pbm-tabs")?.hasAttribute("data-from")).toBe(false);
  });

  it("the stylesheet moves the thumb for Done and animates both carried slides", () => {
    const css = readFileSync(join(process.cwd(), "app/mail.css"), "utf8");
    expect(css).toMatch(/\.pbm-tabs--slide\[data-view="closed"\] \.pbm-tab-thumb \{\s*transform: translateX/);
    // The Newsletters tabs' second position (OverviewTabs.tsx).
    expect(css).toContain('.pbm-tabs--slide[data-view="people"] .pbm-tab-thumb,');
    expect(css).toContain('[data-from="inbox"][data-view="closed"] .pbm-tab-thumb');
    expect(css).toContain('[data-from="closed"][data-view="inbox"] .pbm-tab-thumb');
    expect(css).toMatch(/@keyframes pbm-thumb-to-done/);
    expect(css).toMatch(/@keyframes pbm-thumb-to-reply/);
  });
});

describe("the conversation route waits under the held list, not a whole-pane skeleton", () => {
  it("/tickets/[id] wraps its list in a Suspense whose fallback is the held list", () => {
    const src = readFileSync(join(process.cwd(), "app/(dashboard)/tickets/[id]/page.tsx"), "utf8");
    expect(src).toMatch(/<Suspense fallback=\{<HeldMessageList hideOnMobile \/>\}>\s*\{params\.then\(/);
    expect(src).not.toMatch(/export default async function/);
  });
});
