import type { CSSProperties, ReactNode } from "react";
import { PostboxLockup, LITERAL_COLORS } from "@/components/Logo";

/**
 * The page behind the error boundary, the global error boundary and the root
 * 404.
 *
 * Every colour is a literal, because global-error replaces the root layout and
 * renders with no stylesheet at all; the other two share it so the three look
 * the same. They are the dark palette's values, and each clears AAA on the
 * ground it is painted on: heading 18.97:1, body 10.54:1. `data-theme="dark"`
 * below gives the buttons (components/Button.tsx) that palette too, on a page
 * whose own theme is light.
 *
 * NO_STYLESHEET_BUTTON is the dark primary button written out, for
 * global-error alone.
 */
export const NO_STYLESHEET_BUTTON: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: 44,
  padding: "6px 18px",
  border: "1px solid transparent",
  borderRadius: 10,
  background: "#8fd4ac",
  color: "#0a0a0a",
  cursor: "pointer",
  font: "inherit",
  fontSize: "0.8125rem",
  fontWeight: 700,
};

export default function ErrorShell({
  title,
  body,
  children,
}: {
  title: string;
  body: ReactNode;
  children: ReactNode;
}) {
  // <main>: the page's one landmark, and what the skip link targets.
  return (
    <main
      id="main"
      data-theme="dark"
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#0a0a0a",
        color: "#fafafa",
        padding: 24,
        fontFamily: "var(--font-jakarta), system-ui, sans-serif",
      }}
    >
      <div style={{ textAlign: "center", maxWidth: 400 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            marginBottom: 24,
          }}
        >
          <PostboxLockup colors={LITERAL_COLORS} />
        </div>
        <h1 style={{ fontSize: "1.3125rem", fontWeight: 700, margin: "0 0 8px" }}>
          {title}
        </h1>
        <p style={{ fontSize: "0.90625rem", lineHeight: 1.65, color: "#bdbdbd", margin: "0 0 22px" }}>
          {body}
        </p>
        <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
          {children}
        </div>
      </div>
    </main>
  );
}
