import Link from "next/link";
import type { ComponentProps } from "react";

/**
 * Every text button in Postbox, and every link drawn as one.
 *
 * ── THREE, AND THAT'S IT ──
 * Jordan, 10 Dec 2026: "we need a primary, secondary and a tertiary button
 * and that's it." There were more than twenty by then, one per stylesheet.
 *
 *   primary    the one thing this part of the screen is for
 *   secondary  the other half of a pair, or an action that isn't the point
 *   tertiary   text only: a way back, a row's Edit, a quiet aside
 *
 * All three are one size (44px, radius 10, 0.8125rem bold). The drawing is
 * the `.stg-button` family in app/globals.css, and only this file may put
 * those classes on a control (tests/button-component.test.tsx).
 *
 * ── tone="danger" IS NOT A FOURTH ──
 * A destructive verb takes the red ink on whichever of the three it is, so it
 * never looks like the safe answer next to it. The confirming button in a
 * modal is primary; the trigger that opens it is secondary or tertiary.
 *
 * `className` is for layout (a margin, a flex basis), never for looks.
 *
 * Not for icon-only buttons, tabs and segments, chips, nav rows, menu items,
 * rows you click, switches, or a link inside a sentence.
 */

export type ButtonVariant = "primary" | "secondary" | "tertiary";
export type ButtonTone = "danger";

/** How it is drawn. Components that wrap a Button take these and pass them on. */
export type ButtonLook = {
  variant?: ButtonVariant;
  tone?: ButtonTone;
  /** Fills its container. */
  wide?: boolean;
  className?: string;
};

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "stg-button",
  secondary: "stg-button stg-button--secondary",
  tertiary: "stg-button stg-button--tertiary",
};

function buttonClass({ variant = "primary", tone, wide, className }: ButtonLook): string {
  let classes = VARIANT_CLASS[variant];
  if (tone === "danger") classes += " stg-button--danger";
  if (wide) classes += " stg-button--wide";
  return className ? `${classes} ${className}` : classes;
}

/** A button. `type="button"` unless told otherwise, so it never submits a form by accident. */
export function Button({
  variant,
  tone,
  wide,
  className,
  type = "button",
  ...rest
}: ButtonLook & ComponentProps<"button">) {
  return <button type={type} className={buttonClass({ variant, tone, wide, className })} {...rest} />;
}

/**
 * A link drawn as a button. It goes somewhere; a thing that does something is
 * a `Button`.
 *
 * A download, an API route, a mailto or another site is a plain `<a>`: the
 * router must not try to render those as pages.
 *
 * `reload` makes a page one too. For a signed-in page linked from a public
 * one: nothing there renews Clerk's short session token, and Clerk only does
 * it on a real page load, so the router's own request could be answered with
 * the sign-in page (2 Jan 2027).
 */
export function ButtonLink({
  variant,
  tone,
  wide,
  className,
  href,
  reload = false,
  ...rest
}: ButtonLook & Omit<ComponentProps<"a">, "href"> & { href: string; reload?: boolean }) {
  const classes = buttonClass({ variant, tone, wide, className });
  const isPage =
    !reload && /^[/#?]/.test(href) && !href.startsWith("/api/") && rest.download === undefined;
  return isPage ? (
    <Link prefetch={false} href={href} className={classes} {...rest} />
  ) : (
    <a href={href} className={classes} {...rest} />
  );
}
