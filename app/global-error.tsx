"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
import ErrorShell, { ERROR_BUTTON } from "@/components/ErrorShell";

/**
 * Last-resort boundary for errors in the root layout itself. Must render its
 * own <html>/<body> because the layout that normally provides them crashed.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    // en-GB like the root layout it stands in for, and a title, since it
    // replaces the layout's <head> too (2.4.2, 3.1.1).
    <html lang="en-GB">
      <head>
        <title>Something went wrong · Postbox</title>
      </head>
      <body style={{ margin: 0 }}>
        <ErrorShell title="Something went wrong" body="Please try again.">
          <button type="button" onClick={() => reset()} style={ERROR_BUTTON}>
            Try again
          </button>
        </ErrorShell>
      </body>
    </html>
  );
}
