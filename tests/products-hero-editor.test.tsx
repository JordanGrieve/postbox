// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import ProductsHeroEditor, { blankDraftProduct, type DraftProduct } from "../components/newsletter/ProductsHeroEditor";
import { MAX_PRODUCTS } from "../lib/newsletter";

/**
 * What the shared product editor SAYS (4 Dec 2026). The composer and the
 * welcome email both carry it, so the welcome form's tests reach only the
 * parts the welcome form uses; these are the announcer's rules, held on
 * their own. tests/welcome-email-keyboard.test.ts hears the same in Chrome.
 */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const row = (id: number, name = ""): DraftProduct => ({ ...blankDraftProduct(id), name });

/** The editor as a parent holds it: the parent keeps the rows, or declines. */
function Parent({ start, decline = false }: { start: DraftProduct[]; decline?: boolean }) {
  const [products, setProducts] = useState(start);
  const next = useRef(1000);
  return (
    <ProductsHeroEditor
      heroImageUrl=""
      heroImageAlt=""
      products={products}
      disabled={false}
      showHero={false}
      onChange={(change) => {
        if (!decline && change.products) setProducts(change.products);
      }}
      newProduct={() => blankDraftProduct(next.current++)}
    />
  );
}

const said = () => document.getElementById("nl-products-said")!;

describe("what the product editor says", () => {
  it("does not read out the limit when a campaign arrives already full", () => {
    const full = Array.from({ length: MAX_PRODUCTS }, (_, i) => row(i + 1, `Loaf ${i + 1}`));
    const props = {
      heroImageUrl: "",
      heroImageAlt: "",
      disabled: false,
      showHero: false,
      onChange: () => {},
      newProduct: () => blankDraftProduct(99),
    };
    // The composer draws an empty draft, then the saved one after a fetch.
    const { rerender } = render(<ProductsHeroEditor {...props} products={[]} />);
    rerender(<ProductsHeroEditor {...props} products={full} />);

    // Shown, so the missing Add button is explained…
    expect(screen.getByText(`That’s ${MAX_PRODUCTS}, the most one newsletter can carry.`)).toBeTruthy();
    // …and not in any live region, where arriving would be read out.
    const live = [...document.querySelectorAll('[role="status"], [role="alert"]')].map((r) => r.textContent);
    expect(live.length).toBeGreaterThan(0);
    expect(live.filter(Boolean)).toEqual([]);
  });

  it("says the limit when adding reaches it", () => {
    render(<Parent start={Array.from({ length: MAX_PRODUCTS - 1 }, (_, i) => row(i + 1, `Loaf ${i + 1}`))} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a product" }));
    expect(said().textContent).toBe(`That’s ${MAX_PRODUCTS}, the most one newsletter can carry.`);
  });

  it("says a second removal that reads the same as the first, as a new message", () => {
    render(<Parent start={[row(1), row(2)]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove product 1" }));
    const first = said().firstElementChild;
    expect(first?.textContent).toBe("Removed product 1.");

    fireEvent.click(screen.getByRole("button", { name: "Remove product 1" }));
    const second = said().firstElementChild;
    expect(second?.textContent).toBe("Removed product 1.");
    // The same words in the same node change nothing on the page, and a
    // screen reader says nothing. A new node is a new message.
    expect(second).not.toBe(first);
  });

  it("empties the message two seconds after saying it", () => {
    vi.useFakeTimers();
    render(<Parent start={[row(1, "Sourdough loaf")]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove product 1" }));
    expect(said().textContent).toBe("Removed Sourdough loaf.");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(said().textContent).toBe("");
  });

  it("says nothing and moves nothing when the parent declines the removal", () => {
    const start = [row(1, "Sourdough loaf"), row(2, "Rye")];
    const { rerender } = render(<Parent start={start} decline />);
    const remove = screen.getByRole("button", { name: "Remove product 1" });
    remove.focus();
    fireEvent.click(remove);
    // The next render for any reason (a letter typed elsewhere) is when the
    // editor looks again, with the row that was meant to go still there.
    rerender(<Parent start={start} decline />);
    expect(said().textContent).toBe("");
    expect(document.activeElement).toBe(remove);
    expect(screen.getAllByRole("group").length).toBe(2);
  });

  it("says nothing and moves nothing when the parent declines an Add", () => {
    // Eleven, so an Add that landed would say the limit had been reached.
    const start = Array.from({ length: MAX_PRODUCTS - 1 }, (_, i) => row(i + 1, `Loaf ${i + 1}`));
    const { rerender } = render(<Parent start={start} decline />);
    const add = screen.getByRole("button", { name: "Add a product" });
    add.focus();
    fireEvent.click(add);
    rerender(<Parent start={start} decline />);
    expect(said().textContent).toBe("");
    expect(document.activeElement).toBe(add);
  });

  it("says nothing when different rows arrive instead of the change, as when a kept draft is put back", () => {
    const props = {
      heroImageUrl: "",
      heroImageAlt: "",
      disabled: false,
      showHero: false,
      onChange: () => {},
      newProduct: () => blankDraftProduct(99),
    };
    const { rerender } = render(<ProductsHeroEditor {...props} products={[row(1, "Loaf"), row(2, "Rye")]} />);
    const remove = screen.getByRole("button", { name: "Remove product 1" });
    remove.focus();
    fireEvent.click(remove);
    // The same two products, put back with new ids: not a removal.
    rerender(<ProductsHeroEditor {...props} products={[row(7, "Loaf"), row(8, "Rye")]} />);
    expect(said().textContent).toBe("");
    // The rows were redrawn under new keys, so the button itself is gone;
    // what matters is that focus was not sent into a row as if one went.
    expect(document.activeElement?.id ?? "").not.toMatch(/^nl-p-name-/);
  });
});
