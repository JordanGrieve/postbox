// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, screen, act, within } from "@testing-library/react";
import Thread from "../components/mail/Thread";
import ContactRail from "../components/mail/ContactRail";
import type { ContactCard } from "../components/mail/types";
import { formatDateTime, type MessageDTO, type TicketDTO } from "../lib/serialize";

/**
 * The conversation, for somebody who cannot see it (28 Nov 2026 review).
 *
 *  - A sent reply is said, from a region that was there before it.
 *  - Send keeps the keyboard focus that pressed it, and a dropped connection
 *    ends "Sending…" with the reply still in the box.
 *  - A live refresh never scrolls a reader who has scrolled up; it says who
 *    wrote instead.
 *  - Escape leaves the details COLUMN alone on a desktop.
 *  - Below 1180px the details sheet is a dialog: focus in, page inert,
 *    focus back to the opener.
 *
 * happy-dom evaluates no media queries, so matchMedia is stubbed per case.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/tickets/7",
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));

let wide = false;
function stubMatchMedia() {
  window.matchMedia = ((query: string) => ({
    // Thread asks min-width 1181px for "is the panel a column"; ContactRail
    // asks max-width 1180px for "is it an overlay". One viewport answers both.
    matches: query === "(min-width: 1181px)" ? wide : query === "(max-width: 1180px)" ? !wide : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const scrolls = vi.fn();
beforeEach(() => {
  wide = false;
  stubMatchMedia();
  scrolls.mockClear();
  Element.prototype.scrollIntoView = scrolls;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ticket = {
  id: 7,
  customerName: "Lesley Calder",
  customerEmail: "lesley@example.com",
  subject: "Two loaves for Saturday",
  status: "open",
  source: "contact_form",
  orderId: null,
} satisfies Partial<TicketDTO> as TicketDTO;

const contact = {
  name: "Lesley Calder",
  email: "lesley@example.com",
  firstSeenIso: "2026-11-01T09:00:00.000Z",
  ticketCount: 2,
} satisfies ContactCard;

const first = {
  id: 1,
  direction: "inbound",
  body: "Could I reserve two loaves?",
  sentAtIso: "2026-11-19T09:12:00.000Z",
  deliveryStatus: null,
  files: [],
} satisfies Partial<MessageDTO> as MessageDTO;

const props = {
  ticket,
  messages: [first],
  fromAddress: "Open Door Bakery <replies@postbox.help>",
  contact,
  notes: [],
  addNote: vi.fn(),
  deleteNote: vi.fn(),
  backHref: "/inbox",
  canAttach: true,
};

function statusRegions() {
  return [...document.querySelectorAll('[role="status"]')];
}

describe("sending a reply", () => {
  it("is announced from a status region that was already in the page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ emailSent: true }), { status: 201 })));
    render(<Thread {...props} />);
    const before = statusRegions();
    expect(before.length, "no status region before sending").toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Reply to Lesley"), { target: { value: "Of course." } });
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));

    await vi.waitFor(() => {
      const spoken = statusRegions().find((r) => /Reply sent/.test(r.textContent ?? ""));
      expect(spoken, "nothing said the reply was sent").toBeTruthy();
      // The same node: a region that mounts with its text is often not read.
      expect(before).toContain(spoken);
    });
  });

  it("keeps focus on Send while it goes, instead of disabling it out from under the keyboard", async () => {
    let release!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (release = r))));
    render(<Thread {...props} />);
    fireEvent.change(screen.getByLabelText("Reply to Lesley"), { target: { value: "Of course." } });
    const send = screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement;
    send.focus();
    fireEvent.click(send);
    await vi.waitFor(() => expect(send.textContent).toContain("Sending…"));
    expect(send.disabled, "a disabled button gives its focus to <body>").toBe(false);
    expect(document.activeElement).toBe(send);
    release(new Response(JSON.stringify({ emailSent: true }), { status: 201 }));
    await vi.waitFor(() => expect(send.textContent).not.toContain("Sending…"));
  });

  it("a dropped connection ends Sending…, says so, and keeps what was written", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    render(<Thread {...props} />);
    const box = screen.getByLabelText("Reply to Lesley") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Of course." } });
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    // No answer is not "not sent": it may have gone with only the answer lost
    // (release review, 3 Dec 2026), so it says it cannot tell.
    const spoke = () =>
      screen.getAllByRole("alert").find((a) => /couldn’t tell whether your reply was sent/.test(a.textContent ?? ""));
    await vi.waitFor(() => expect(spoke(), "the failure was not said").toBeTruthy());
    expect(spoke()!.textContent).not.toMatch(/Couldn't send your reply|hasn’t been sent/);
    expect(screen.getByRole("button", { name: /Send/ }).textContent).not.toContain("Sending…");
    expect(box.value).toBe("Of course.");
    // The box is described by the error, so returning to it reads it.
    expect(box.getAttribute("aria-describedby")).toBe(spoke()!.id);
  });
});

describe("the transcript, message by message (NVDA 2026.3 run, 2 Dec 2026)", () => {
  const sent = {
    id: 2,
    direction: "outbound",
    body: "Of course, they're yours.",
    sentAtIso: "2026-11-19T09:40:00.000Z",
    deliveryStatus: "delivered",
    files: [],
  } satisfies MessageDTO;

  it("is a named region, so a Tab onto the scroller says what it is instead of reading every message", () => {
    const { container } = render(<Thread {...props} messages={[first, sent]} />);
    const region = screen.getByRole("region", { name: "Messages with Lesley" });
    // The scroller itself: it is the element Chrome makes a Tab stop.
    expect(region).toBe(container.querySelector(".pbm-transcript"));
  });

  it("is a list with one item per message, each starting with a heading that says who and when", () => {
    render(<Thread {...props} messages={[first, sent]} />);
    const region = screen.getByRole("region", { name: "Messages with Lesley" });
    const items = within(within(region).getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(2);

    const heads = items.map((li) => within(li).getByRole("heading", { level: 2 }));
    expect(heads[0]!.textContent).toBe(`Lesley · ${formatDateTime(first.sentAtIso)}`);
    expect(heads[1]!.textContent).toBe(`You · ${formatDateTime(sent.sentAtIso)} · Delivered`);
    // Each message's words belong to its own item, after its heading.
    expect(items[0]!.textContent).toContain(first.body);
    expect(items[1]!.textContent).toContain(sent.body);
    expect(items[0]!.textContent).not.toContain(sent.body);
  });

  it("keeps one h1, the customer's name", () => {
    render(<Thread {...props} messages={[first, sent]} />);
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s.map((h) => h.textContent)).toEqual(["Lesley Calder"]);
  });

  it("has no empty list when there are no messages", () => {
    render(<Thread {...props} messages={[]} />);
    const region = screen.getByRole("region", { name: "Messages with Lesley" });
    expect(within(region).queryByRole("list")).toBeNull();
    expect(region.textContent).toContain("This conversation has no messages yet.");
  });
});

describe("Mark as done / Reopen is one pattern, not two (NVDA, 2 Dec 2026)", () => {
  /*
    It changed its name AND carried aria-pressed, so a done conversation
    read "Reopen, toggle button, pressed". The name changes with the state,
    so per the APG it is a plain button: no aria-pressed in either state.
  */
  it("names the action it will take and claims no pressed state, open or done", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    render(<Thread {...props} />);
    const open = screen.getByRole("button", { name: "Mark as done" });
    expect(open.hasAttribute("aria-pressed"), "an open conversation's button claims a pressed state").toBe(false);

    fireEvent.click(open);
    const reopen = await screen.findByRole("button", { name: "Reopen" });
    expect(reopen.hasAttribute("aria-pressed"), "Reopen reads as a pressed toggle").toBe(false);
  });
});

/** The transcript with 2000px of messages in a 500px window, and the way a
 *  browser says that window has changed size. */
function inRoom() {
  let changed: (() => void) | null = null;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(hear: () => void) {
        changed = hear;
      }
      observe() {}
      disconnect() {}
    },
  );
  const room = { height: 500 };
  const { container, rerender } = render(<Thread {...props} />);
  const el = container.querySelector<HTMLElement>(".pbm-transcript");
  expect(el, "no transcript").not.toBeNull();
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 2000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => room.height });
  const resize = (height: number) => {
    room.height = height;
    expect(changed, "nobody is watching the room").not.toBeNull();
    changed!();
  };
  resize(500);
  return { el: el!, room, resize, rerender };
}

describe("a message arriving by live refresh", () => {
  const reply = { ...first, id: 2, body: "Also a cake?", sentAtIso: "2026-11-19T10:00:00.000Z" };

  it("does not scroll a reader who has scrolled up, and says who wrote", () => {
    const { el, rerender } = inRoom();
    el.scrollTop = 300;
    fireEvent.scroll(el);
    scrolls.mockClear();

    rerender(<Thread {...props} messages={[first, reply]} />);
    expect(scrolls, "the page moved under the reader").not.toHaveBeenCalled();
    const spoken = statusRegions().map((r) => r.textContent).join(" ");
    expect(spoken).toContain("New message from Lesley.");
  });

  it("follows the new message when the reader is already at the end", () => {
    const { rerender } = render(<Thread {...props} />);
    scrolls.mockClear();
    rerender(<Thread {...props} messages={[first, reply]} />);
    expect(scrolls).toHaveBeenCalled();
  });
});

describe("the room the messages have changes (2 Jan 2027)", () => {
  it("keeps a reader at the newest message when the reply box grows", () => {
    const { el, resize } = inRoom();
    el.scrollTop = 1500;
    fireEvent.scroll(el);
    resize(340);
    expect(el.scrollTop, "the newest message went under the reply box").toBeGreaterThanOrEqual(1660);
  });

  it("does so when the scroll is only heard of after the room has changed", () => {
    const { el, room, resize } = inRoom();
    el.scrollTop = 1500;
    room.height = 340;
    fireEvent.scroll(el);
    resize(340);
    expect(el.scrollTop).toBeGreaterThanOrEqual(1660);
  });

  it("leaves a reader who has scrolled up where they are", () => {
    const { el, resize } = inRoom();
    el.scrollTop = 300;
    fireEvent.scroll(el);
    resize(340);
    expect(el.scrollTop).toBe(300);
  });
});

describe("Escape and the details panel", () => {
  it("leaves the column alone on a desktop, where it covers nothing", () => {
    wide = true;
    stubMatchMedia();
    const { container } = render(<Thread {...props} />);
    // The header's toggle (the rail's own cross shares its name).
    const toggle = container.querySelector<HTMLElement>(".pbm-thread-actions [aria-expanded]");
    expect(toggle, "no details toggle in the header").not.toBeNull();
    expect(toggle!.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(toggle!.getAttribute("aria-expanded"), "Escape closed a column").toBe("true");
  });
});

describe("the details sheet below 1180px is a dialog", () => {
  function shell(state: "open" | "closed", onClose = vi.fn()) {
    return render(
      <div>
        <section className="pbm-thread">
          <button type="button">Show details</button>
        </section>
        <ContactRail contact={contact} state={state} onClose={onClose} />
      </div>,
    );
  }

  it("is named by its heading and modal while open", () => {
    shell("open");
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const heading = document.getElementById(dialog.getAttribute("aria-labelledby") ?? "");
    expect(heading?.textContent).toBe("About Lesley");
  });

  it("moves focus in and makes the thread behind it unreachable", () => {
    shell("open");
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement), "focus stayed behind the sheet").toBe(true);
    expect(document.querySelector(".pbm-thread")!.hasAttribute("inert")).toBe(true);
    // The scrim is the way out and must stay clickable.
    expect(document.querySelector(".pbm-rail-scrim")!.hasAttribute("inert")).toBe(false);
  });

  it("gives focus back to what opened it, and the page back, on close", () => {
    const { rerender } = render(
      <div>
        <section className="pbm-thread">
          <button type="button">Show details</button>
        </section>
        <ContactRail contact={contact} state="closed" onClose={vi.fn()} />
      </div>,
    );
    const opener = screen.getByRole("button", { name: "Show details" });
    opener.focus();
    const tree = (state: "open" | "closed") => (
      <div>
        <section className="pbm-thread">
          <button type="button">Show details</button>
        </section>
        <ContactRail contact={contact} state={state} onClose={vi.fn()} />
      </div>
    );
    rerender(tree("open"));
    expect(document.activeElement).not.toBe(opener);
    rerender(tree("closed"));
    expect(document.querySelector(".pbm-thread")!.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it("gives its facts as a description list, each label a term and each value its definition", () => {
    // Paragraphs until 2 Dec 2026: NVDA read four unrelated lines.
    render(<ContactRail contact={{ ...contact, firstSeenIso: null }} state="open" onClose={vi.fn()} />);
    const terms = screen.getAllByRole("term");
    expect(terms.map((t) => t.textContent)).toEqual(["First got in touch", "Conversations with you"]);
    // Each term's value is the definition beside it, inside the same list.
    const values = terms.map((t) => t.nextElementSibling);
    expect(values.map((v) => v?.tagName)).toEqual(["DD", "DD"]);
    expect(values.map((v) => v?.textContent)).toEqual(["Not recorded", "2"]);
    expect(new Set(terms.map((t) => t.closest("dl")))).toHaveProperty("size", 1);
    expect(terms[0]!.closest("dl")).not.toBeNull();
  });

  it("is a labelled complementary column, not a dialog, on a desktop", () => {
    wide = true;
    stubMatchMedia();
    shell("open");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("complementary", { name: "Contact details" })).toBeTruthy();
    expect(document.querySelector(".pbm-thread")!.hasAttribute("inert")).toBe(false);
  });
});
