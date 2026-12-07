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
        if (decline || !change.products) return false;
        setProducts(change.products);
        return true;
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
       onChange: () => true,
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

  /*
    ── EACH OF THESE MUST REACH THE CHECK (5 Dec 2026) ──
    The editor looks at a change only when the parent draws DIFFERENT rows
    from the ones it was asked of. A test whose parent declines and then
    draws the same array again never gets that far, so it stayed green with
    the check replaced by `() => true` (second review of #77). So each one
    below ends with new rows that are not the change, and the rows keep an
    id the change would have sent focus to, so the focus half can fail too.
  */
  it("says nothing and moves nothing when the parent declines the removal, whatever it draws next", () => {
    const start = [row(1, "Sourdough loaf"), row(2, "Rye")];
    const { rerender } = render(<Parent start={start} decline />);
    const remove = screen.getByRole("button", { name: "Remove product 1" });
    remove.focus();
    fireEvent.click(remove);
    // Declined. Then the parent takes edits again, and the next is a price
    // typed into the Rye: new rows, both still there, and not the removal.
    rerender(<Parent start={start} decline={false} />);
    fireEvent.change(screen.getAllByLabelText("Price")[1]!, { target: { value: "£3.80" } });
    expect((screen.getAllByLabelText("Price")[1] as HTMLInputElement).value, "the parent took the edit").toBe("£3.80");
    expect(said().textContent).toBe("");
    // The removal would have sent focus to the Rye's Name, which is there.
    expect(document.getElementById("nl-p-name-2")).not.toBeNull();
    expect(document.activeElement).toBe(remove);
    expect(screen.getAllByRole("group").length).toBe(2);
  });

  it("says nothing and moves nothing when the parent declines an Add, whatever it draws next", () => {
    // Eleven, so an Add that landed would say the limit had been reached.
    // Its focus would go to the new row, which never existed, so here the
    // words are what would give a bypassed check away.
    const start = Array.from({ length: MAX_PRODUCTS - 1 }, (_, i) => row(i + 1, `Loaf ${i + 1}`));
    const { rerender } = render(<Parent start={start} decline />);
    const add = screen.getByRole("button", { name: "Add a product" });
    add.focus();
    fireEvent.click(add);
    rerender(<Parent start={start} decline={false} />);
    fireEvent.change(screen.getAllByLabelText("Price")[0]!, { target: { value: "£3.80" } });
    expect((screen.getAllByLabelText("Price")[0] as HTMLInputElement).value, "the parent took the edit").toBe("£3.80");
    expect(said().textContent).toBe("");
    expect(document.activeElement).toBe(add);
  });

  it("does not announce an empty draft restored after the parent declines the last removal", () => {
    const props = {
      heroImageUrl: "",
      heroImageAlt: "",
      disabled: false,
      showHero: false,
      onChange: () => false,
      newProduct: () => blankDraftProduct(99),
    };
    const { rerender } = render(<ProductsHeroEditor {...props} products={[row(1, "Loaf")]} />);
    const remove = screen.getByRole("button", { name: "Remove product 1" });
    remove.focus();
    fireEvent.click(remove);

    // The parent declined, then restored an empty kept draft. The component
    // must not mistake that state for an accepted removal.
    rerender(<ProductsHeroEditor {...props} products={[]} />);
    expect(said().textContent).toBe("");
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Add a product" }));
  });

  const unheld = {
    heroImageUrl: "",
    heroImageAlt: "",
    disabled: false,
    showHero: false,
    onChange: () => true,
    newProduct: () => blankDraftProduct(99),
  };

  it("says nothing when a kept draft one product shorter is put back instead of a removal", () => {
    // The composer's path (review of #77): Remove is pressed while kept
    // changes are still being looked for, the composer declines it, and the
    // kept draft it then puts back has one product fewer, every row under
    // a new id. One fewer, and the removed id gone: the check that counted
    // that as the removal said "Removed Loaf." for a click that did nothing.
    const { rerender } = render(<ProductsHeroEditor {...unheld} products={[row(1, "Loaf"), row(2, "Rye"), row(3, "Bun")]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove product 1" }));
    rerender(<ProductsHeroEditor {...unheld} products={[row(7, "Rye"), row(8, "Bun")]} />);
    expect(said().textContent).toBe("");
  });

  it("moves nothing when rows one shorter arrive that share an id with the removal's, but are not it", () => {
    // As above, with the Rye keeping id 2, so the Name the removal would
    // focus is on the page: focus that went there would be seen.
    const { rerender } = render(<ProductsHeroEditor {...unheld} products={[row(1, "Loaf"), row(2, "Rye"), row(3, "Bun")]} />);
    const remove = screen.getByRole("button", { name: "Remove product 1" });
    remove.focus();
    fireEvent.click(remove);
    rerender(<ProductsHeroEditor {...unheld} products={[row(2, "Rye"), row(9, "Bun")]} />);
    const target = document.getElementById("nl-p-name-2");
    expect(target, "the field a removal would focus").not.toBeNull();
    expect(document.activeElement).not.toBe(target);
    expect(said().textContent).toBe("");
  });
});
