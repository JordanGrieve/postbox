"use client";

import { useEffect, useRef, useState } from "react";
import type { CampaignProduct } from "@/db/schema";
import { MAX_PRODUCTS, safeImageUrl } from "@/lib/newsletter";
import LiveRegion from "@/components/LiveRegion";
import "../../app/newsletter.css";

/**
 * The image and the product grid, as authored — shared by the campaign
 * composer and the welcome newsletter, which carry the same pieces and are
 * validated by the same functions (safeImageUrl, parseProducts).
 *
 * There used to be two copies. The welcome's keyed its removable rows by
 * array index and named its inputs only by placeholder; this one is the
 * composer's, which did neither.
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

/** A link typed in but not usable: the field says so and is marked invalid. */
function unusableLink(value: string): boolean {
  return Boolean(value.trim()) && !safeImageUrl(value);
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
}: HeroAndProducts & {
  disabled: boolean;
  /** False where the screen draws its own picture box (the welcome email). */
  showHero?: boolean;
  /** The add button's look; the welcome email uses the quiet one. */
  addClassName?: string;
  onChange: (next: Partial<HeroAndProducts>) => void;
  /** Mints the next row. Its id must be unique for the life of the form. */
  newProduct: () => DraftProduct;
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
  const focusNext = useRef<string | null>(null);
  const [removed, setRemoved] = useState("");
  const addRef = useRef<HTMLButtonElement>(null);
  // After every render: the rows arrive as props, so the render that draws
  // the target is the parent's, not one this component asked for.
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    (target === "add" ? addRef.current : document.getElementById(target))?.focus();
  });

  function addProduct() {
    const row = newProduct();
    onChange({ products: [...products, row] });
    setRemoved("");
    focusNext.current = `nl-p-name-${row.id}`;
  }

  function removeProduct(index: number) {
    const gone = products[index];
    const rest = products.filter((_, i) => i !== index);
    onChange({ products: rest });
    // Said, because the focus lands on a different row's field and nothing
    // else would tell a screen reader that one went. By name where it has
    // one, which also keeps two removals in a row from reading the same
    // words, which a live region would not repeat.
    setRemoved(`Removed ${gone?.name.trim() || `product ${index + 1}`}.`);
    const next = rest[index] ?? rest[index - 1];
    focusNext.current = next ? `nl-p-name-${next.id}` : "add";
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
          <input
            id="nl-hero-url"
            className="nl-input"
            type="url"
            inputMode="url"
            placeholder="https://yourshop.com/photo.jpg"
            value={heroImageUrl}
            maxLength={2000}
            disabled={disabled}
            aria-invalid={unusableLink(heroImageUrl) || undefined}
            aria-describedby={unusableLink(heroImageUrl) ? "nl-hero-url-error" : undefined}
            onChange={(e) => onChange({ heroImageUrl: e.target.value })}
          />
          {/* Always in the page, so the warning arriving is heard; polite,
              because it appears on the first letter typed. */}
          <LiveRegion id="nl-hero-url-error" className="nl-warn">
            {unusableLink(heroImageUrl) && (
              <>
                That link can&rsquo;t be used. It needs to start with{" "}
                <b>https://</b>
              </>
            )}
          </LiveRegion>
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
                <div className="nl-product-head">
                  <span className="nl-product-n" id={`nl-p-n-${p.id}`}>
                    <span className="stg-sr-only">Product </span>
                    {i + 1}
                  </span>
                  <button
                    type="button"
                    className="nl-product-x"
                    disabled={disabled}
                    onClick={() => removeProduct(i)}
                  >
                    Remove<span className="stg-sr-only"> product {i + 1}</span>
                  </button>
                </div>

                <label className="nl-sublabel" htmlFor={`nl-p-name-${p.id}`}>
                  Name
                </label>
                <input
                  id={`nl-p-name-${p.id}`}
                  className="nl-input"
                  type="text"
                  placeholder="Sourdough loaf"
                  value={p.name}
                  maxLength={120}
                  disabled={disabled}
                  onChange={(e) => setField(p.id, "name", e.target.value)}
                />

                <label className="nl-sublabel" htmlFor={`nl-p-price-${p.id}`}>
                  Price
                </label>
                {/*
                  Free text, not a number input. "from £2" and "2 for £5"
                  are prices a bakery actually charges, and a number field
                  would make them untypable.
                */}
                <input
                  id={`nl-p-price-${p.id}`}
                  className="nl-input"
                  type="text"
                  placeholder="£3.50"
                  value={p.price}
                  maxLength={40}
                  disabled={disabled}
                  onChange={(e) => setField(p.id, "price", e.target.value)}
                />

                <label className="nl-sublabel" htmlFor={`nl-p-img-${p.id}`}>
                  Photo link
                </label>
                <input
                  id={`nl-p-img-${p.id}`}
                  className="nl-input"
                  type="url"
                  inputMode="url"
                  placeholder="https://yourshop.com/loaf.jpg"
                  value={p.imageUrl}
                  maxLength={2000}
                  disabled={disabled}
                  aria-invalid={unusableLink(p.imageUrl) || undefined}
                  aria-describedby={
                    unusableLink(p.imageUrl) ? `nl-p-img-error-${p.id}` : undefined
                  }
                  onChange={(e) => setField(p.id, "imageUrl", e.target.value)}
                />
                <LiveRegion id={`nl-p-img-error-${p.id}`} className="nl-warn">
                  {unusableLink(p.imageUrl) && (
                    <>
                      That photo link can&rsquo;t be used. It needs to start with{" "}
                      <b>https://</b>
                    </>
                  )}
                </LiveRegion>

                <label className="nl-sublabel" htmlFor={`nl-p-url-${p.id}`}>
                  Buy link
                </label>
                <input
                  id={`nl-p-url-${p.id}`}
                  className="nl-input"
                  type="url"
                  inputMode="url"
                  placeholder="https://yourshop.com/loaf"
                  value={p.url}
                  maxLength={2000}
                  disabled={disabled}
                  aria-invalid={unusableLink(p.url) || undefined}
                  aria-describedby={unusableLink(p.url) ? `nl-p-url-error-${p.id}` : undefined}
                  onChange={(e) => setField(p.id, "url", e.target.value)}
                />
                <LiveRegion id={`nl-p-url-error-${p.id}`} className="nl-warn">
                  {unusableLink(p.url) && (
                    <>
                      That link can&rsquo;t be used. It needs to start with{" "}
                      <b>https://</b>
                    </>
                  )}
                </LiveRegion>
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
        <LiveRegion className="nl-help">
          {products.length >= MAX_PRODUCTS &&
            `That’s ${MAX_PRODUCTS}, the most one newsletter can carry.`}
        </LiveRegion>
        <LiveRegion as="span" className="stg-sr-only">
          {removed}
        </LiveRegion>
      </div>
    </>
  );
}
