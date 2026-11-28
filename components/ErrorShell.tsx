import type { CSSProperties, ReactNode } from "react";
import { PostboxLockup, LITERAL_COLORS } from "@/components/Logo";

/**
 * The page behind the error boundary, the global error boundary and the root
 * 404.
 *
 * Every colour is a literal, because global-error replaces the root layout and
 * renders with no stylesheet at all; the other two share it so the three look
 * the same. They are the dark palette's values, and each clears AAA on the
 * ground it is painted on: heading 18.97:1, body 10.54:1, the button's ink
 * 18.97:1, the quiet button's ink 14.50:1.
 */
export const ERROR_BUTTON: CSSProperties = {
  minHeight: 44,
  padding: "0 20px",
  borderRadius: 10,
  background: "#fafafa",
  color: "#0a0a0a",
  fontSize: "0.84375rem",
  fontWeight: 600,
  border: "none",
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
};

export const ERROR_BUTTON_QUIET: CSSProperties = {
  ...ERROR_BUTTON,
  background: "#262626",
  color: "#fafafa",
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
