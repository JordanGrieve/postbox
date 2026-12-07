"use client";

import { useEffect, useRef, useState } from "react";
import type { CampaignProduct } from "@/db/schema";
import { MAX_PRODUCTS } from "@/lib/newsletter";
import LiveRegion from "@/components/LiveRegion";
import LinkInput from "@/components/newsletter/LinkInput";
import "./products-hero-editor.css";

/**
 * The image and the product grid, as authored — shared by the campaign
 * composer and the welcome newsletter, which carry the same pieces and are
 * validated by the same functions (safeImageUrl, parseProducts).
 *
 * There used to be two copies. The welcome's keyed its removable rows by
 * array index and named its inputs only by placeholder; this one is the
 * composer's, which did neither.
 *
 * ── ITS STYLESHEET (5 Dec 2026) ──
 * The product rows' rules are in ./products-hero-editor.css, beside it. It
 * used to import app/newsletter.css whole, against the one direction
 * imports go (app/ → components/ → lib/). The field rules it shares with
 * the rest of the composer (.nl-field, .nl-label, .nl-input, .nl-warn,
 * .nl-help) stay in app/newsletter.css, which both routes that draw it,
 * /newsletters/write and /newsletters/welcome, import themselves.
 */

/**
 * One product row while it is being typed.
 *
 * Strings rather than CampaignProduct, because a half-typed URL is a normal
 * state of a form and null is not a thing a text input can hold. Each caller
 * converts on save.
 *
 * The id is a client-side key and never leaves the browser. React needs a
 * stable key per row, and the array index is not one: deleting the second of
 * four rows would have React reuse the third row's DOM for the fourth, so the
 * text in a focused input would jump to the row above it.
 */
export type DraftProduct = {
  id: number;
  name: string;
  imageUrl: string;
  price: string;
  url: string;
};

export function blankDraftProduct(id: number): DraftProduct {
  return { id, name: "", imageUrl: "", price: "", url: "" };
}

export function draftProductFrom(p: CampaignProduct, id: number): DraftProduct {
  return {
    id,
    name: p.name,
    imageUrl: p.imageUrl ?? "",
    price: p.price ?? "",
    url: p.url ?? "",
  };
}

export type HeroAndProducts = {
  /** As authored. Validated server-side; empty string means none. */
  heroImageUrl: string;
  heroImageAlt: string;
  products: DraftProduct[];
};

type ProductField = "name" | "price" | "imageUrl" | "url";

const FIELD_ID: Record<ProductField, string> = { name: "name", price: "price", imageUrl: "img", url: "url" };

/**
 * The id of one field in one product row. Every id the editor draws comes
 * from here, and a caller that has to focus a field (the welcome form, on
 * a refused save) asks here too, so the two cannot drift apart.
 */
export function productFieldId(rowId: number, field: ProductField): string {
  return `nl-p-${FIELD_ID[field]}-${rowId}`;
}

/** Whether `rows` are, row for row, the rows a change produced. */
function sameRows(rows: DraftProduct[], produced: DraftProduct[]): boolean {
  return rows.length === produced.length && rows.every((p, i) => p.id === produced[i]!.id);
}

export default function ProductsHeroEditor({
  heroImageUrl,
  heroImageAlt,
  products,
  disabled,
  onChange,
  newProduct,
  showHero = true,
  addClassName = "stg-button",
  refused = false,
}: HeroAndProducts & {
  disabled: boolean;
  /** False where the screen draws its own picture box (the welcome email). */
  showHero?: boolean;
  /** The add button's look; the welcome email uses the quiet one. */
  addClassName?: string;
  /** Returns false when the parent refused this change; no announcement/focus follows. */
  onChange: (next: Partial<HeroAndProducts>) => boolean;
  /** Mints the next row. Its id must be unique for the life of the form. */
  newProduct: () => DraftProduct;
  /**
   * A save was stopped over an unusable link, so each one says so as an
   * alert rather than politely (LinkInput). The welcome form stops a save
   * itself; the composer leaves it to the server and never sets this.
   */
  refused?: boolean;
}) {
  function setField(id: number, field: ProductField, value: string) {
    onChange({
      products: products.map((q) =>
        q.id === id ? { ...q, [field]: value } : q,
      ),
    });
  }

  /*
    ── WHERE FOCUS GOES ──
    Adding a row leaves focus in its Name field, not on the button, which
    has moved below the row: from there Shift+Tab reached the row's LAST
    field. Removing a row takes away the button that was pressed, which
    dropped focus to the top of the page; it goes to the Name of the row
    that took its place, or the one before, or Add a product when none are
    left. Set here, moved after the render that draws the target.
  */
  /** Where focus goes, and what is said, once the parent has drawn the change. */
  const pending = useRef<{
    /** The rows the change was asked of: nothing happens while they are still the ones drawn. */
    from: DraftProduct[];
    /** Whether the rows that replaced them are the change that was asked for. */
    landed: (rows: DraftProduct[]) => boolean;
    focus: string;
    say?: string;
  } | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);

  /*
    ── WHAT IS SAID, AND FOR HOW LONG (4 Dec 2026) ──
    Each message is a new node with its own key, put into the region in one
    step. The region used to hold a string, and two removals that read the
    same ("Removed product 1." twice, for two rows without names) left the
    page unchanged the second time, so nothing was said. Emptying it and
    refilling it a moment apart does not help: NVDA drops a region that is
    cleared and refilled in quick succession.

    And it is emptied two seconds later. Left there, "Removed Sourdough
    loaf." sat in the products section for anyone reading it line by line
    afterwards, long after it meant anything.
  */
  const [said, setSaid] = useState<{ n: number; text: string } | null>(null);
  function say(text: string) {
    setSaid((s) => ({ n: (s?.n ?? 0) + 1, text }));
  }
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 2000);
    return () => clearTimeout(timer);
  }, [said]);

  // After every render: the rows arrive as props, so the render that draws
  // the target is the parent's, not one this component asked for. Only the
  // render that REPLACES the rows the change was asked of counts, and only
  // if they are that change. A parent can decline one (the composer does
  // while it checks a kept draft), and the next render may then be for
  // anything; a kept draft put back gives every row a new id. Either way
  // nothing is said that did not happen, and focus stays where it is.
  //
  // "That change" means the rows the change produced, id for id and in
  // order (sameRows), not a resemblance to it. Until 5 Dec 2026 a removal
  // counted as done when there was one row fewer and the removed id was
  // gone, and a kept draft put back with one product fewer passes both:
  // "Removed Rye." was said for a click that removed nothing (review of #77).
  useEffect(() => {
    const next = pending.current;
    if (!next || products === next.from) return;
    pending.current = null;
    if (!next.landed(products)) return;
    if (next.say) say(next.say);
    (next.focus === "add" ? addRef.current : document.getElementById(next.focus))?.focus();
  });

  function addProduct() {
    const row = newProduct();
    const added = [...products, row];
    if (!onChange({ products: added })) return;
    pending.current = {
      from: products,
      landed: (rows) => sameRows(rows, added),
      focus: productFieldId(row.id, "name"),
      // The Add button has gone, under the focus that is now in the new row.
      say: products.length + 1 >= MAX_PRODUCTS ? `That’s ${MAX_PRODUCTS}, the most one newsletter can carry.` : undefined,
    };
  }

  function removeProduct(index: number) {
    const gone = products[index];
    const rest = products.filter((_, i) => i !== index);
    if (!onChange({ products: rest })) return;
    const next = rest[index] ?? rest[index - 1];
    pending.current = {
      from: products,
      landed: (rows) => sameRows(rows, rest),
      focus: next ? productFieldId(next.id, "name") : "add",
      // Said, because the focus lands on a different row's field and
      // nothing else would tell a screen reader that one went.
      say: `Removed ${gone?.name.trim() || `product ${index + 1}`}.`,
    };
  }

  return (
    <>
      {/*
        ── THE IMAGE ──
        A URL the client already has, from their own shop or site.
        Postbox hosts no files, so there is nothing to upload to.

        The description is not optional and the hint says why: Gmail
        and Outlook block remote images by default for a sender
        somebody has not corresponded with, which is most recipients
        of a first newsletter. For them the description IS the image.
      */}
      {showHero && (
        <div className="nl-field">
          <label className="nl-label" htmlFor="nl-hero-url">
            Image <span className="nl-optional">OPTIONAL</span>
          </label>
          <LinkInput
            id="nl-hero-url"
            className="nl-input"
            placeholder="https://yourshop.com/photo.jpg"
            value={heroImageUrl}
            disabled={disabled}
            refused={refused}
            onChange={(value) => onChange({ heroImageUrl: value })}
          />
        </div>
      )}

      {showHero && heroImageUrl.trim() && (
        <div className="nl-field">
          <label className="nl-label" htmlFor="nl-hero-alt">
            Describe the image
          </label>
          <input
            id="nl-hero-alt"
            className="nl-input"
            type="text"
            placeholder="A tray of sourdough, just out of the oven"
            value={heroImageAlt}
            maxLength={200}
            disabled={disabled}
            onChange={(e) => onChange({ heroImageAlt: e.target.value })}
          />
          <p className="nl-help">
            Most people have images turned off, and read this instead. Keep
            anything that matters — a price, a date — in the message as well as
            the picture.
          </p>
        </div>
      )}

      {/*
        ── PRODUCTS ──
        A short grid under the message: a photo, a name, a price, a
        link. The name IS the link when there is one, so a product is
        one target rather than a name and a "Buy" beside it.

        Rows are added one at a time rather than starting with three
        blanks. Three empty rows read as three things you are expected
        to fill in; an empty section with one button reads as optional,
        which it is.
      */}
      <div className="nl-field">
        <span className="nl-label" id="nl-products-label">
          Products <span className="nl-optional">OPTIONAL</span>
        </span>

        {/* role="list": WebKit drops a list with list-style none from the
            accessibility tree, and its "Products" name with it. */}
        <ul className="nl-products" role="list" aria-labelledby="nl-products-label">
          {products.map((p, i) => (
            /*
              Each row is a group named "Product 2", so moving into its
              fields says which product they belong to. Every row's fields
              are called Name, Price, Photo link and Buy link, and without
              the group a screen reader heard four of each and no way to
              tell them apart. The group is inside the list item rather than
              on it: a list's children must stay list items.
            */
            <li key={p.id}>
              <div className="nl-product" role="group" aria-labelledby={`nl-p-n-${p.id}`}>
                {/* The hidden words start or end with a no-break space. A
                    plain one at the edge of a hidden span collapses, and NVDA
                    read the button as "Removeproduct 1" (4 Dec 2026).
                    tests/spoken-separators.test.tsx. */}
                <div className="nl-product-head">
                  <span className="nl-product-n" id={`nl-p-n-${p.id}`}>
                    <span className="stg-sr-only">Product&nbsp;</span>
                    {i + 1}
                  </span>
                  <button
                    type="button"
                    className="nl-product-x"
                    disabled={disabled}
                    onClick={() => removeProduct(i)}
                  >
                    Remove<span className="stg-sr-only">&nbsp;product {i + 1}</span>
                  </button>
                </div>

                <label className="nl-sublabel" htmlFor={productFieldId(p.id, "name")}>
                  Name
                </label>
                <input
                  id={productFieldId(p.id, "name")}
                  className="nl-input"
                  type="text"
                  placeholder="Sourdough loaf"
                  value={p.name}
                  maxLength={120}
                  disabled={disabled}
                  onChange={(e) => setField(p.id, "name", e.target.value)}
                />

                <label className="nl-sublabel" htmlFor={productFieldId(p.id, "price")}>
                  Price
                </label>
                {/*
                  Free text, not a number input. "from £2" and "2 for £5"
                  are prices a bakery actually charges, and a number field
                  would make them untypable.
                */}
                <input
                  id={productFieldId(p.id, "price")}
                  className="nl-input"
                  type="text"
                  placeholder="£3.50"
                  value={p.price}
                  maxLength={40}
                  disabled={disabled}
                  onChange={(e) => setField(p.id, "price", e.target.value)}
                />

                <label className="nl-sublabel" htmlFor={productFieldId(p.id, "imageUrl")}>
                  Photo link
                </label>
                <LinkInput
                  id={productFieldId(p.id, "imageUrl")}
                  className="nl-input"
                  placeholder="https://yourshop.com/loaf.jpg"
                  value={p.imageUrl}
                  disabled={disabled}
                  what="photo link"
                  // Only a named row is sent, so only its links were refused.
                  refused={refused && Boolean(p.name.trim())}
                  onChange={(value) => setField(p.id, "imageUrl", value)}
                />

                <label className="nl-sublabel" htmlFor={productFieldId(p.id, "url")}>
                  Buy link
                </label>
                <LinkInput
                  id={productFieldId(p.id, "url")}
                  className="nl-input"
                  placeholder="https://yourshop.com/loaf"
                  value={p.url}
                  disabled={disabled}
                  refused={refused && Boolean(p.name.trim())}
                  onChange={(value) => setField(p.id, "url", value)}
                />
              </div>
            </li>
          ))}
        </ul>

        {products.length < MAX_PRODUCTS && (
          <button
            ref={addRef}
            type="button"
            className={addClassName}
            disabled={disabled}
            onClick={addProduct}
          >
            Add a product
          </button>
        )}
        {/* Shown, not live: a campaign that opens already full would have
            had this read out with nobody having done anything. Reaching
            the limit by adding is said through the region below. */}
        {products.length >= MAX_PRODUCTS && (
          <p className="nl-help">That&rsquo;s {MAX_PRODUCTS}, the most one newsletter can carry.</p>
        )}
        <LiveRegion as="span" id="nl-products-said" className="stg-sr-only">
          {said && <span key={said.n}>{said.text}</span>}
        </LiveRegion>
      </div>
    </>
  );
}
