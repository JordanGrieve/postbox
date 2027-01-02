// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import MessageFiles from "../components/mail/MessageFiles";
import Thread from "../components/mail/Thread";
import type { ContactCard } from "../components/mail/types";
import type { FileDTO } from "../lib/attachments";
import type { TicketDTO } from "../lib/serialize";
import { shrinkPhoto } from "../lib/shrink-photo";

/** Files in a conversation as somebody uses them: choosing them for a reply,
 *  sending it, and opening the ones a customer sent. */

vi.mock("next/navigation", () => ({
  useRouter: () =>
    ({ refresh: vi.fn(), push: vi.fn() }) satisfies Pick<
      ReturnType<typeof import("next/navigation").useRouter>,
      "refresh" | "push"
    >,
  usePathname: () => "/inbox",
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));

const ticket = {
  id: 7,
  customerName: "Lesley Calder",
  customerEmail: "lesley@example.com",
  subject: "Hello",
  status: "open",
  source: "email",
  orderId: null,
} satisfies Partial<TicketDTO> as TicketDTO;
const contact = {
  name: "Lesley Calder",
  email: "lesley@example.com",
  firstSeenIso: null,
  ticketCount: 1,
} satisfies ContactCard;

const show = ({ canAttach = true, kept = false } = {}) =>
  render(
    <Thread
      ticket={ticket}
      messages={[]}
      fromAddress="Open Door Bakery <replies@postbox.test>"
      contact={contact}
      notes={[]}
      addNote={vi.fn()}
      deleteNote={vi.fn()}
      backHref="/inbox"
      canAttach={canAttach}
      draftScope={kept ? { workspaceId: 3, userId: "u1" } : null}
    />,
  );

const answer = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const pdf = (name: string, size = 20) => new File([new Uint8Array(size)], name, { type: "application/pdf" });

const attach = () => screen.getByRole("button", { name: "Attach files" });
const send = () => screen.getByRole("button", { name: /^Send/ });
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Reply to Lesley");
const chosen = () => screen.queryByRole("list", { name: "Files on this reply" });
const names = () => [...(chosen()?.querySelectorAll("b") ?? [])].map((b) => b.textContent);
const spoken = (role: "alert" | "status") =>
  screen.getAllByRole(role).map((r) => r.textContent).filter(Boolean).join(" ");

async function choose(...files: File[]) {
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(picker, { target: { files } });
  await waitFor(() => expect(`${spoken("alert")}${spoken("status")}`).not.toBe(""));
}

beforeEach(() => {
  answer.mockReset().mockResolvedValue(Response.json({ ok: true, emailSent: true }, { status: 201 }));
  vi.stubGlobal("fetch", answer);
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("choosing files", () => {
  it("opens the picker from the button, which takes the kinds a reply can carry", () => {
    show();
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const opened = vi.spyOn(picker, "click");
    fireEvent.click(attach());
    expect(opened).toHaveBeenCalledOnce();
    expect(picker.multiple).toBe(true);
    expect(picker.accept).toContain(".pdf");
  });

  it("lists them, says how many, and takes more", async () => {
    show();
    await choose(pdf("a.pdf"), pdf("b.pdf"));
    expect(names()).toEqual(["a.pdf", "b.pdf"]);
    expect(spoken("status")).toBe("2 files attached. Write a message before sending.");
    fireEvent.change(box(), { target: { value: "Here you are" } });
    await choose(pdf("c.pdf"));
    await waitFor(() => expect(spoken("status")).toBe("3 files attached."));
    await waitFor(() => expect(names()).toEqual(["a.pdf", "b.pdf", "c.pdf"]));
  });

  it("keeps the ones that fit and says why the others do not", async () => {
    show();
    await choose(pdf("a.pdf"), pdf("run.exe"), pdf("b.pdf"), pdf("page.html"));
    expect(names()).toEqual(["a.pdf", "b.pdf"]);
    expect(spoken("alert")).toContain("run.exe can’t be attached");
    expect(spoken("alert")).toContain("2 files weren’t attached.");
  });

  it("takes the same file twice as one", async () => {
    show();
    const same = pdf("a.pdf");
    await choose(same);
    await choose(same);
    await waitFor(() => expect(names()).toEqual(["a.pdf"]));
  });

  it("offers nothing when there is nowhere to keep them", () => {
    show({ canAttach: false });
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

describe("removing one", () => {
  it("moves the keyboard to the next, and back to the button after the last", async () => {
    show();
    await choose(pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf"));
    const remove = (name: string) => {
      const button = screen.getByRole("button", { name: `Remove ${name}` });
      button.focus();
      fireEvent.click(button);
    };
    remove("b.pdf");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove c.pdf" })));
    expect(spoken("status")).toBe("b.pdf removed. 2 files attached.");
    remove("c.pdf");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove a.pdf" })));
    remove("a.pdf");
    await waitFor(() => expect(document.activeElement).toBe(attach()));
    expect(chosen()).toBeNull();
  });
});

describe("sending", () => {
  async function sendWith(...files: File[]) {
    await choose(...files);
    fireEvent.change(box(), { target: { value: "Here you are" } });
    fireEvent.click(send());
  }

  it("sends the words and the files together, and empties the box", async () => {
    show();
    const a = pdf("a.pdf");
    await sendWith(a);
    await waitFor(() => expect(spoken("status")).toContain("Reply sent."));
    const [url, init] = answer.mock.calls[0]!;
    expect(url).toBe("/api/tickets/7/reply");
    // The browser writes this header, because only it knows the boundary.
    expect(init.headers).toBeUndefined();
    const form = init.body as FormData;
    expect(form.get("message")).toBe("Here you are");
    expect(form.getAll("files").map((f) => (f as File).name)).toEqual(["a.pdf"]);
    expect(chosen()).toBeNull();
    expect(box().value).toBe("");
  });

  it("is still plain words when there are none", async () => {
    show();
    fireEvent.change(box(), { target: { value: "Hello" } });
    fireEvent.click(send());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0]![1].body).toBe(JSON.stringify({ message: "Hello" }));
  });

  it("needs a message", async () => {
    show();
    await choose(pdf("a.pdf"));
    fireEvent.click(send());
    expect(answer).not.toHaveBeenCalled();
  });

  it("keeps the files when it is refused, and says they are only here", async () => {
    show({ kept: true });
    answer.mockResolvedValue(Response.json({ error: "Postbox has paused sending." }, { status: 403 }));
    await sendWith(pdf("a.pdf"));
    await waitFor(() => expect(spoken("alert")).toBe("Postbox has paused sending. Keep this page open."));
    expect(names()).toEqual(["a.pdf"]);
    expect(box().value).toBe("Here you are");
  });

  it("says they are too big when the host turns the whole request away", async () => {
    show();
    answer.mockResolvedValue(new Response("Request Entity Too Large", { status: 413 }));
    await sendWith(pdf("a.pdf"));
    await waitFor(() => expect(spoken("alert")).toContain("too big to send together"));
  });

  it("lets nobody change the files while they go", async () => {
    show();
    const { promise, resolve } = Promise.withResolvers<Response>();
    answer.mockReturnValue(promise);
    await sendWith(pdf("a.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Remove a.pdf" }));
    expect(names()).toEqual(["a.pdf"]);
    expect(attach().getAttribute("aria-disabled")).toBe("true");
    resolve(Response.json({ ok: true, emailSent: true }, { status: 201 }));
    await waitFor(() => expect(chosen()).toBeNull());
  });
});

describe("a photo", () => {
  const photo = (size: number, type = "image/jpeg") => new File([new Uint8Array(size)], "IMG_1.HEIC", { type });
  const drawnAt: [number, number][] = [];

  /** A browser that can read a photo this big, and saves it as this many bytes. */
  function canRead(width: number, height: number, saves: number) {
    drawnAt.length = 0;
    vi.stubGlobal("createImageBitmap", async () => ({ width, height, close: () => {} }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      drawnAt.push([this.width, this.height]);
      const drawing: Partial<CanvasRenderingContext2D> = { fillRect: () => {}, drawImage: () => {} };
      return drawing as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) =>
      done(new Blob([new Uint8Array(saves)], { type })),
    );
  }
  afterEach(() => vi.restoreAllMocks());

  it("is made smaller, and its name says what it is now", async () => {
    canRead(4000, 3000, 400_000);
    const small = await shrinkPhoto(photo(6_000_000));
    expect([small.name, small.type, small.size]).toEqual(["IMG_1.jpg", "image/jpeg", 400_000]);
    expect(drawnAt).toEqual([[2000, 1500]]);
  });

  it("is left alone when it is small, when smaller is bigger, and when it cannot be read", async () => {
    canRead(4000, 3000, 900_000);
    const small = photo(300_000);
    expect(await shrinkPhoto(small)).toBe(small);
    const tight = photo(800_000);
    expect(await shrinkPhoto(tight)).toBe(tight);
    vi.stubGlobal("createImageBitmap", async () => {
      throw new Error("cannot decode");
    });
    const odd = photo(6_000_000);
    expect(await shrinkPhoto(odd)).toBe(odd);
  });

  it("from an iPhone is always made into one anybody can open", async () => {
    canRead(1000, 800, 350_000);
    expect((await shrinkPhoto(photo(300_000, "image/heic"))).type).toBe("image/jpeg");
    expect(drawnAt).toEqual([[1000, 800]]);
  });

  it("is the only thing touched", async () => {
    canRead(4000, 3000, 10);
    for (const type of ["application/pdf", "image/gif", "image/svg+xml", ""]) {
      const file = photo(6_000_000, type);
      expect(await shrinkPhoto(file), type).toBe(file);
    }
  });
});

describe("the files on a message", () => {
  const file = (over: Partial<FileDTO>): FileDTO => ({
    id: 4,
    name: "Invoice.pdf",
    byteSize: 240_000,
    picture: false,
    status: "ready",
    ...over,
  });

  it("open in their own tab, so a half-written reply is not lost", () => {
    render(<MessageFiles files={[file({}), file({ id: 5, name: "cup.jpg", picture: true })]} />);
    const [doc, picture] = within(screen.getByRole("list")).getAllByRole("link");
    expect(doc!.getAttribute("href")).toBe("/api/attachments/4");
    expect(doc!.textContent).toContain("Invoice.pdf 240 KB");
    expect(picture!.querySelector("img")!.getAttribute("src")).toBe("/api/attachments/5");
    expect(picture!.querySelector("img")!.alt).toContain("cup.jpg");
    for (const link of [doc!, picture!]) expect(link.getAttribute("target")).toBe("_blank");
  });

  it("say what happened to one that was not kept, and do not link to it", () => {
    render(
      <MessageFiles
        files={[file({ name: "film.mov", status: "too_large" }), file({ id: 5, status: "lost", byteSize: 0 })]}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    const [big, lost] = screen.getAllByRole("listitem");
    expect(big!.textContent).toContain("film.mov was too big to keep.");
    expect(lost!.textContent).toContain("couldn’t be saved");
  });

  it("are nothing at all when there are none", () => {
    const { container } = render(<MessageFiles files={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
