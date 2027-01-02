// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, act, screen } from "@testing-library/react";
import type { LogoFileResult } from "../lib/logo-file";

/**
 * Settings → Your business, read-then-Change (20 Nov 2026 design).
 *
 * Executed, not just rendered: each line opens its editor in place, saves only
 * its own field through PATCH /api/workspace (a logo through its own route),
 * and hands focus back to the button that opened it. The static harness in settings-views-render can only
 * see read mode.
 */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams(""),
}));

// The real one needs a canvas: tests/logo-file-browser.test.ts has it in Chrome.
const readLogoFile = vi.hoisted(() => vi.fn<typeof import("../lib/logo-file").readLogoFile>());
vi.mock("../lib/logo-file", () => ({ LOGO_ACCEPT: "image/png", readLogoFile }));

import BusinessDetails, {
  type BusinessDetailsProps,
} from "../app/(dashboard)/settings/BusinessDetails";

const EMPTY = {
  name: "Open Door Bakery",
  legalName: null,
  postalAddress: null,
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: null,
  theme: "light",
} satisfies BusinessDetailsProps;

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The JSON body of the n-th PATCH. */
function patchBody(n = 0): unknown {
  const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit];
  expect(url).toBe("/api/workspace");
  expect(init.method).toBe("PATCH");
  return JSON.parse(String(init.body));
}

describe("BusinessDetails — read mode", () => {
  it("reads every value, with Add on the empty optional lines", () => {
    render(<BusinessDetails {...EMPTY} />);
    expect(screen.getByText("Open Door Bakery")).toBeTruthy();
    expect(screen.getByText("Not added yet")).toBeTruthy();
    expect(screen.getByText("You’ll need this before you send a newsletter.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change business name" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add postal address" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add sign-off on newsletters" })).toBeTruthy();
    expect(screen.getByText(/Postbox default/)).toBeTruthy();
    expect(screen.getByText("Light")).toBeTruthy();
  });

  it("names the theme the app actually shows, for a stored legacy value", () => {
    // 22 Nov 2026 journey test: a new workspace stores the column default
    // "terracotta", which themeAttr paints DARK — and this line said "Light",
    // with neither option ticked in the picker.
    render(<BusinessDetails {...EMPTY} theme="terracotta" />);
    expect(screen.getByText("Dark")).toBeTruthy();
    expect(screen.queryByText("Light")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change postbox appearance" }));
    const dark = screen.getByRole("radio", { name: /Dark/ }) as HTMLInputElement;
    expect(dark.checked).toBe(true);
  });

  it("says Change, not Add, once a value exists, and drops the warning", () => {
    render(
      <BusinessDetails
        {...EMPTY}
        postalAddress={"12 Mill Lane\nStroud"}
        brandSignOff="— Emma"
        brandAccentHex="#1f5c3d"
      />,
    );
    expect(screen.getByRole("button", { name: "Change postal address" })).toBeTruthy();
    expect(screen.queryByText("You’ll need this before you send a newsletter.")).toBeNull();
    expect(screen.getByText("#1f5c3d")).toBeTruthy();
  });
});

describe("BusinessDetails — Change", () => {
  it("opens one line's editor in place, focused, with the stored value", () => {
    render(<BusinessDetails {...EMPTY} />);
    fireEvent.click(screen.getByRole("button", { name: "Change business name" }));

    const input = screen.getByRole("textbox", { name: "Business name" }) as HTMLInputElement;
    expect(input.value).toBe("Open Door Bakery");
    expect(document.activeElement).toBe(input);
    // Only that line is open.
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  it("saves only its own field, closes, says so, and gives focus back", async () => {
    render(<BusinessDetails {...EMPTY} />);
    fireEvent.click(screen.getByRole("button", { name: "Add sign-off on newsletters" }));
    const input = screen.getByRole("textbox", { name: "Sign-off on newsletters" });
    fireEvent.change(input, { target: { value: "Best wishes, Sam" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(patchBody()).toEqual({ brandSignOff: "Best wishes, Sam" });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Saved.")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add sign-off on newsletters" }),
    );
  });

  it("Escape cancels without saving and returns focus", () => {
    render(<BusinessDetails {...EMPTY} />);
    const change = screen.getByRole("button", { name: "Change business name" });
    fireEvent.click(change);
    const input = screen.getByRole("textbox", { name: "Business name" });
    fireEvent.change(input, { target: { value: "Something else" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Change business name" }),
    );
  });

  it("will not save a blank business name, and says why", () => {
    render(<BusinessDetails {...EMPTY} />);
    fireEvent.click(screen.getByRole("button", { name: "Change business name" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Business name" }), {
      target: { value: "   " },
    });

    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByText("Your business needs a name.")).toBeTruthy();
  });

  it("keeps the editor open and shows the server's reason when a save fails", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "That is not a colour." }), { status: 400 }),
    );
    render(<BusinessDetails {...EMPTY} />);
    fireEvent.click(screen.getByRole("button", { name: "Change business name" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Business name" }), {
      target: { value: "Open Door" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("That is not a colour.");
    const field = screen.getByRole("textbox", { name: "Business name" });
    // Attached to the field, and focus back on it (28 Nov 2026): Save had
    // disabled itself and left the keyboard on <body>.
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(document.activeElement).toBe(field);
  });

  it("sends an empty string to clear an optional field", async () => {
    render(<BusinessDetails {...EMPTY} legalName="Open Door Bakery Ltd" />);
    fireEvent.click(screen.getByRole("button", { name: "Change name in newsletter footers" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name in newsletter footers" }), {
      target: { value: "" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(patchBody()).toEqual({ legalName: "" });
  });
});

describe("BusinessDetails — the two logos", () => {
  const LIGHT = { url: "https://postbox.test/logo/a.png", width: 200, height: 50 };
  const read = (width: number): LogoFileResult => ({
    ok: true,
    png: new Blob(["png " + width], { type: "image/png" }),
    preview: "data:image/png;base64," + width,
    width,
    height: 150,
  });
  const file = (name: string) => new File([name], name, { type: "image/png" });

  const open = (button: string) => fireEvent.click(screen.getByRole("button", { name: button }));
  const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  const choose = (name: string, chosen: File) =>
    act(async () => {
      fireEvent.change(field(name), { target: { files: [chosen] } });
    });
  const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  const press = (button: string) =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: button }));
    });

  beforeEach(() => {
    readLogoFile.mockReset();
  });

  it("says what a newsletter starts with when there is no logo, or only one", () => {
    const { rerender } = render(<BusinessDetails {...EMPTY} />);
    expect(screen.getAllByText("None, so newsletters show your business name")).toHaveLength(2);

    rerender(<BusinessDetails {...EMPTY} brandLogo={{ light: LIGHT }} />);
    expect(screen.getByRole("img", { name: "Open Door Bakery logo" }).getAttribute("src")).toBe(LIGHT.url);
    expect(screen.getByText("None, so newsletters use your other logo")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change logo on light backgrounds" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add logo on dark backgrounds" })).toBeTruthy();
  });

  it.each(["light", "dark"])("previews the %s one, then uploads exactly that", async (ground) => {
    const label = `Logo on ${ground} backgrounds`;
    const made = read(648);
    readLogoFile.mockResolvedValue(made);
    render(<BusinessDetails {...EMPTY} />);
    open(`Add logo on ${ground} backgrounds`);
    expect(document.activeElement).toBe(field(label));
    expect(save().disabled).toBe(true);

    const chosen = file("logo.png");
    await choose(label, chosen);
    expect(readLogoFile).toHaveBeenCalledExactlyOnceWith(chosen, ground);
    const shown = screen.getByRole("img", { name: "Open Door Bakery logo" });
    expect(shown.getAttribute("src")).toBe("data:image/png;base64,648");
    expect([shown.getAttribute("width"), shown.getAttribute("height")]).toEqual(["216", "50"]);
    // A see-through one is shown on the background it is for, not the page's.
    expect(shown.parentElement!.style.background).toBe(ground === "light" ? "#ffffff" : "#0b0b0b");

    await press("Save");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, init.method]).toEqual([`/api/workspace/logo?ground=${ground}`, "PUT"]);
    expect(init.headers).toEqual({ "Content-Type": "image/png" });
    expect(init.body).toBe(made.ok && made.png);
    expect(refresh).toHaveBeenCalled();
    expect(screen.getByText("Saved.")).toBeTruthy();
  });

  it("says so at the field when a file cannot be read, and drops the last one", async () => {
    const label = "Logo on light backgrounds";
    render(<BusinessDetails {...EMPTY} />);
    open("Add logo on light backgrounds");
    readLogoFile.mockResolvedValueOnce(read(600));
    await choose(label, file("good.png"));
    readLogoFile.mockResolvedValueOnce({ ok: false, error: "Not a picture." });
    await choose(label, file("bad.png"));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Not a picture.");
    expect(field(label).getAttribute("aria-invalid")).toBe("true");
    expect(field(label).getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(screen.queryByRole("img")).toBeNull();
    expect(save().disabled).toBe(true);
  });

  it("forgets a refusal once another file is chosen", async () => {
    const label = "Logo on light backgrounds";
    readLogoFile.mockResolvedValue(read(600));
    fetchMock.mockResolvedValueOnce(Response.json({ error: "No more." }, { status: 409 }));
    render(<BusinessDetails {...EMPTY} />);
    open("Add logo on light backgrounds");
    await choose(label, file("first.png"));
    await press("Save");
    expect(screen.getByRole("alert").textContent).toBe("No more.");

    await choose(label, file("second.png"));
    expect(screen.getByRole("alert").textContent).toBe("");
    expect(field(label).getAttribute("aria-invalid")).toBeNull();
  });

  it("keeps the newest file when an older, bigger one finishes reading last", async () => {
    let finishOld: (read: LogoFileResult) => void = () => {};
    readLogoFile.mockReturnValueOnce(new Promise((done) => (finishOld = done)));
    readLogoFile.mockResolvedValueOnce(read(300));
    render(<BusinessDetails {...EMPTY} />);
    open("Add logo on light backgrounds");
    await choose("Logo on light backgrounds", file("big.png"));
    await choose("Logo on light backgrounds", file("small.png"));
    await act(async () => finishOld(read(600)));
    expect(screen.getByRole("img").getAttribute("src")).toBe("data:image/png;base64,300");
  });

  it("removes only the one that is open", async () => {
    render(<BusinessDetails {...EMPTY} brandLogo={{ light: LIGHT, dark: LIGHT }} />);
    open("Change logo on dark backgrounds");
    let answer: (res: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const remove = screen.getByRole("button", { name: "Remove logo" });
    remove.focus();
    await press("Remove logo");
    // Busy, and still where the keyboard is. A second press does nothing.
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(remove);
    await press("Remove logo");
    await act(async () => answer(Response.json({ ok: true })));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, init.method]).toEqual(["/api/workspace/logo?ground=dark", "DELETE"]);
    expect(screen.getByText("Saved.")).toBeTruthy();
  });
});
