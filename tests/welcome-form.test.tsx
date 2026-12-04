// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import WelcomeEmailForm from "../app/(dashboard)/newsletters/welcome/WelcomeEmailForm";
import { DEFAULT_WELCOME } from "../lib/welcome-store";
import { PREVIEW_SAMPLE_HERO, PREVIEW_SAMPLE_PRODUCTS } from "../lib/campaign-templates";

/**
 * The welcome email screen, ACTUALLY CLICKED (19 Nov 2026 redesign).
 *
 * The render harness draws it but cannot run it. These are the parts that
 * only exist when it runs: the token chips write into the message, the
 * preview switches between a subscriber with a name and one without, Save is
 * only live with something to save, and what is saved is the stored token
 * form, not the words the box shows.
 */

vi.mock("server-only", () => ({}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(initial = DEFAULT_WELCOME) {
  render(
    <WelcomeEmailForm
      initial={initial}
      hasPostalAddress
      workspaceName="Open Door Bakery"
      legalName="Open Door Bakery Ltd"
      postalAddress={"12 Mill Lane\nStroud\nGL5 1AB"}
      brandAccentHex={null}
      brandSignOff={null}
      viewerEmail="hello@opendoorbakery.co.uk"
      fromAddress="replies@postbox.help"
    />,
  );
}

const message = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
const saveButton = () => screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
const preview = () => screen.getByTitle("Welcome email preview") as HTMLIFrameElement;
/** Unavailable, said with aria-disabled so the button keeps its focus. */
const blocked = (b: HTMLElement) => b.getAttribute("aria-disabled") === "true";
/** The bar's alert, for refusals about no one field (the fields have their own). */
const barAlert = () => {
  const found = document.querySelector<HTMLElement>(".nw-bar [role='alert']");
  expect(found, "the bar's alert region").not.toBeNull();
  return found!;
};
const look = (name: string) => screen.getByRole("radio", { name }) as HTMLInputElement;
const lookCards = () =>
  within(screen.getByRole("group", { name: "Look" }))
    .getAllByRole("radio")
    .map((r) => r.closest(".nw-look") as HTMLElement);

describe("the welcome email screen", () => {
  it("shows the tokens in words", () => {
    show();
    expect(message().value).toContain("Hi [First name],");
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe(
      "Thanks for subscribing to [Business name]",
    );
  });

  it("puts a token where the cursor is", () => {
    show({ ...DEFAULT_WELCOME, body: "Hello and welcome" });
    const box = message();
    box.setSelectionRange(5, 5);
    fireEvent.click(screen.getByRole("button", { name: "+ Your business name" }));
    expect(box.value).toBe("Hello[Business name] and welcome");
  });

  it("previews a subscriber with a name, and one without", () => {
    show();
    expect(preview().getAttribute("srcdoc")).toContain("Hi Lesley,");
    fireEvent.click(screen.getByRole("radio", { name: "Without" }));
    expect(preview().getAttribute("srcdoc")).toContain("Hi there,");
    expect((screen.getByRole("radio", { name: "Without" }) as HTMLInputElement).checked).toBe(true);
    expect(
      screen.getByRole("radiogroup", { name: "Preview the subscriber" }),
      "the two are one choice, named",
    ).toBeTruthy();
  });

  it("only offers Save when something changed, and says so", () => {
    show();
    expect(blocked(saveButton())).toBe(true);
    expect(screen.getByText("Everything is saved.")).toBeTruthy();
    fireEvent.change(message(), { target: { value: "Hi [First name]! Welcome." } });
    expect(blocked(saveButton())).toBe(false);
    expect(screen.getByText("You have changes that aren’t saved.")).toBeTruthy();
    // Undone by hand is saved again.
    fireEvent.change(message(), {
      target: { value: DEFAULT_WELCOME.body.replace("{first_name}", "[First name]").replace("{company}", "[Business name]") },
    });
    expect(blocked(saveButton())).toBe(true);
  });

  it("does nothing when Save is pressed with nothing to save", () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    show();
    fireEvent.click(saveButton());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps focus on Save while it saves and after, rather than dropping it", async () => {
    // A disabled button gives up the focus that pressed it, and a keyboard
    // user landed at the top of the page after every save.
    // The answer is held, so the button is looked at WHILE it is busy: after
    // the save it is unavailable anyway, because nothing is left to save.
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    show();
    fireEvent.change(message(), { target: { value: "Hi [First name]! Welcome." } });
    const save = saveButton();
    save.focus();
    act(() => {
      fireEvent.click(save);
    });
    expect(screen.getAllByText("Saving…").length).toBeGreaterThan(0);
    expect(save.disabled).toBe(false);
    expect(blocked(save)).toBe(true);
    expect(document.activeElement).toBe(save);

    await act(async () => {
      answer(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    expect(screen.getAllByText("Everything is saved.").length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(save);
  });

  it("says a refused save as an alert that was already in the page, and moves focus to it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Subject is too long." }), { status: 400 })),
    );
    show();
    const alertRegion = barAlert();
    expect(alertRegion.textContent, "the alert region is there before it has anything to say").toBe("");
    fireEvent.change(message(), { target: { value: "Hi [First name]! Welcome." } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(barAlert()).toBe(alertRegion);
    expect(alertRegion.textContent).toBe("Subject is too long.");
    expect(document.activeElement).toBe(alertRegion);
  });

  it("stops a save over an empty subject, without asking: the field says why and takes focus", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    show();
    const subject = screen.getByLabelText("Subject") as HTMLInputElement;
    fireEvent.change(subject, { target: { value: "  " } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(subject);
    expect(subject.getAttribute("aria-invalid")).toBe("true");
    const reason = document.getElementById(subject.getAttribute("aria-describedby") ?? "");
    expect(reason?.textContent).toBe("Give the email a subject line.");
    expect(reason?.getAttribute("role")).toBe("alert");
    expect(barAlert().textContent, "not said again in the bar").toBe("");

    fireEvent.change(subject, { target: { value: "Welcome to {company}" } });
    expect(subject.getAttribute("aria-invalid")).toBeNull();
    expect(reason?.textContent).toBe("");

    // Emptied again while typing: no alert over the keystrokes. The next
    // Save is what says it again.
    fireEvent.change(subject, { target: { value: "" } });
    expect(reason?.textContent).toBe("");
  });

  it("stops a save over a named product's unusable link, and focuses that link", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    // Typed, not loaded: a saved welcome never holds an unusable link
    // (welcomeConfigFrom runs parseProducts, which refuses one).
    show({
      ...DEFAULT_WELCOME,
      products: [{ name: "Sourdough loaf", price: "£4.20", imageUrl: null, url: null }],
    });
    fireEvent.change(screen.getByLabelText("Buy link"), { target: { value: "http://shop.example/loaf" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText("Buy link"));
  });

  it("saves the stored tokens, not the words in the box", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    show();
    fireEvent.change(message(), { target: { value: "Hi [First name], from [Business name]." } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/welcome");
    const sent = JSON.parse(String(init.body)) as { body: string; subject: string; enabled: boolean };
    expect(sent.body).toBe("Hi {first_name}, from {company}.");
    expect(sent.subject).toBe("Thanks for subscribing to {company}");
    expect(sent.enabled).toBe(true);
    expect(blocked(saveButton())).toBe(true);
    expect(screen.getByText("Everything is saved.")).toBeTruthy();
  });

  it("offers the five looks as one choice, and none of the retired two", () => {
    // Jordan, 2 Dec 2026: Feature "is the only good newsletter example here".
    show();
    const radios = within(screen.getByRole("group", { name: "Look" })).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).name)).toEqual(Array(5).fill("nw-look"));
    // Named by the look alone, with its line of description read after it
    // rather than run into the name.
    expect(radios.map((r) => r.getAttribute("aria-labelledby") && document.getElementById(r.getAttribute("aria-labelledby")!)?.textContent)).toEqual([
      "Feature",
      "Journal",
      "Spotlight",
      "Poster",
      "Postcard",
    ]);
    expect(look("Feature").getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(look("Feature").getAttribute("aria-describedby")!)?.textContent).toBe(
      "Big picture and headline",
    );
    expect(screen.queryByRole("radio", { name: /^Plain/ })).toBeNull();
    expect(screen.queryByRole("radio", { name: /^Branded/ })).toBeNull();
  });

  it("starts on the default look and switches the preview when another is picked", () => {
    show();
    expect(DEFAULT_WELCOME.templateKey).toBe("journal");
    expect(look("Journal").checked).toBe(true);
    const before = preview().getAttribute("srcdoc");
    fireEvent.click(look("Poster"));
    expect(look("Poster").checked).toBe(true);
    expect(look("Journal").checked).toBe(false);
    expect(preview().getAttribute("srcdoc")).not.toBe(before);
  });

  it("draws every look card with the sample photograph", () => {
    show();
    for (const card of lookCards()) {
      expect(card.querySelector(".nw-look-pic .nw-look-photo"), card.textContent ?? "").not.toBeNull();
    }
  });

  it("draws two sample products in every look card", () => {
    // Jordan, 3 Dec 2026: "add fake products to them as well". Every look can
    // carry products, so every card shows the pair, after the words.
    show();
    const cards = lookCards();
    expect(cards).toHaveLength(5);
    for (const card of cards) {
      const label = card.querySelector(".nw-look-name")?.textContent ?? "";
      const photos = [...card.querySelectorAll(".nw-look-pic .nw-look-products .nw-look-product-photo")];
      expect(photos.map((p) => p.className), label).toEqual([
        "nw-look-product-photo nw-look-product-photo--1",
        "nw-look-product-photo nw-look-product-photo--2",
      ]);
      // After the message, as the email sends them: nothing drawn below the
      // products inside the same column.
      const products = card.querySelector(".nw-look-products")!;
      expect(products.nextElementSibling, label).toBeNull();
    }
  });

  it("previews a sample photograph until one is added, and says it is a sample", () => {
    show();
    expect(preview().getAttribute("srcdoc")).toContain(PREVIEW_SAMPLE_HERO.url.replace(/&/g, "&amp;"));
    expect(screen.getByText(/the email goes without a picture/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Picture · optional"), {
      target: { value: "https://opendoorbakery.co.uk/loaves.jpg" },
    });
    const html = preview().getAttribute("srcdoc") ?? "";
    expect(html).toContain("https://opendoorbakery.co.uk/loaves.jpg");
    expect(html).not.toContain(PREVIEW_SAMPLE_HERO.url.replace(/&/g, "&amp;"));
    expect(screen.queryByText(/the email goes without a picture/)).toBeNull();
  });

  it("never saves the sample photograph", async () => {
    // It is the preview's. A welcome that sent a stranger's shop counter to a
    // client's customers would be worse than one with no picture at all.
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    show();
    fireEvent.click(look("Spotlight"));
    await act(async () => {
      fireEvent.click(saveButton());
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(String(init.body)) as { templateKey: string; heroImageUrl: string };
    expect(sent.templateKey).toBe("spotlight");
    expect(sent.heroImageUrl).toBe("");
  });

  it("previews sample products until one is added, and says they are samples", () => {
    expect(DEFAULT_WELCOME.products).toEqual([]);
    show();
    const samples = PREVIEW_SAMPLE_PRODUCTS.map((p) => p.imageUrl!.replace(/&/g, "&amp;"));
    const before = preview().getAttribute("srcdoc") ?? "";
    for (const [i, url] of samples.entries()) {
      expect(before).toContain(url);
      expect(before).toContain(PREVIEW_SAMPLE_PRODUCTS[i]!.name);
    }
    expect(screen.getByText(/Sample photo and products\./)).toBeTruthy();

    // With a photo of their own, the line is about the products alone.
    fireEvent.change(screen.getByLabelText("Picture · optional"), {
      target: { value: "https://opendoorbakery.co.uk/loaves.jpg" },
    });
    expect(screen.getByText(/the email goes without products/)).toBeTruthy();

    // A row with no name is skipped on save, so the email still goes
    // without products: the samples, and the line saying so, stay.
    fireEvent.click(screen.getByRole("button", { name: "Add a product" }));
    fireEvent.change(screen.getByLabelText("Price"), { target: { value: "£4.20" } });
    const nameless = preview().getAttribute("srcdoc") ?? "";
    for (const url of samples) expect(nameless).toContain(url);
    expect(screen.getByText(/the email goes without products/)).toBeTruthy();

    // Named, it is a product the email will carry, and replaces them.
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Sourdough loaf" } });
    const after = preview().getAttribute("srcdoc") ?? "";
    expect(after).toContain("Sourdough loaf");
    for (const url of samples) expect(after).not.toContain(url);
    expect(screen.queryByText(/the email goes without products/)).toBeNull();

    // A nameless row beside a named one is not drawn either: it would not
    // be sent, and an empty card is not what the email looks like.
    fireEvent.click(screen.getByRole("button", { name: "Add a product" }));
    fireEvent.change(screen.getAllByLabelText("Price")[1]!, { target: { value: "£9.99" } });
    const mixed = preview().getAttribute("srcdoc") ?? "";
    expect(mixed).toContain("£4.20");
    expect(mixed).not.toContain("£9.99");
  });

  it("says only the photo is a sample when the products are their own", () => {
    show({
      ...DEFAULT_WELCOME,
      products: [{ name: "Sourdough loaf", price: "£4.20", imageUrl: null, url: null }],
    });
    const note = screen.getByText(/^It shows where yours goes/);
    expect(note.textContent).toContain("Sample photo.");
    expect(note.textContent).toContain("the email goes without a picture.");
    expect(note.textContent).not.toMatch(/products/i);
    const html = preview().getAttribute("srcdoc") ?? "";
    expect(html).toContain(PREVIEW_SAMPLE_HERO.url.replace(/&/g, "&amp;"));
    expect(html).not.toContain(PREVIEW_SAMPLE_PRODUCTS[0]!.imageUrl!.replace(/&/g, "&amp;"));
  });

  it("never saves the sample products", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    show();
    fireEvent.click(look("Poster"));
    await act(async () => {
      fireEvent.click(saveButton());
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(String(init.body)) as { templateKey: string; products: unknown[] };
    expect(sent.templateKey).toBe("poster");
    expect(sent.products).toEqual([]);
  });

  it("puts focus in a new product's Name, and names each product's fields by its number", async () => {
    show();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add a product" }));
    });
    const first = screen.getByRole("group", { name: "Product 1" });
    expect(document.activeElement).toBe(within(first).getByLabelText("Name"));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add a product" }));
    });
    const second = screen.getByRole("group", { name: "Product 2" });
    expect(document.activeElement).toBe(within(second).getByLabelText("Name"));
  });

  it("moves focus to a neighbour when a product is removed, and says which went", async () => {
    show({
      ...DEFAULT_WELCOME,
      products: [
        { name: "Sourdough loaf", price: null, imageUrl: null, url: null },
        { name: "Cinnamon bun", price: null, imageUrl: null, url: null },
      ],
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove product 1" }));
    });
    // The bun is product 1 now, and its Name has the focus.
    const left = screen.getByRole("group", { name: "Product 1" });
    expect(document.activeElement).toBe(within(left).getByLabelText("Name"));
    expect((document.activeElement as HTMLInputElement).value).toBe("Cinnamon bun");
    expect(screen.getByText("Removed Sourdough loaf.")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove product 1" }));
    });
    // None left: Add a product.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a product" }));
    expect(screen.getByText("Removed Cinnamon bun.")).toBeTruthy();
  });

  it("marks an unusable picture link invalid and ties the reason to it", () => {
    show();
    const field = screen.getByLabelText("Picture · optional");
    const region = document.getElementById("nw-hero-error")!;
    expect(region.getAttribute("role"), "the reason's region is there before it has anything to say").toBe("status");
    expect(field.getAttribute("aria-invalid")).toBeNull();
    fireEvent.change(field, { target: { value: "http://opendoorbakery.co.uk/a.jpg" } });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain("nw-hero-error");
    expect(document.getElementById("nw-hero-error")).toBe(region);
    expect(region.textContent).toContain("It needs to start with https://");
  });

  it("does not show a refused switch as on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "No postal address" }), { status: 400 })),
    );
    show({ ...DEFAULT_WELCOME, enabled: false });
    const sw = screen.getByRole("switch");
    await act(async () => {
      fireEvent.click(sw);
    });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(barAlert().textContent).toBe("No postal address");
  });
});
