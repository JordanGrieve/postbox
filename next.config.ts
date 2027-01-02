import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { buildCsp } from "./lib/csp";

/*
  Security headers on every response.

  There were none, so any site could load the operator console or a client's
  settings in an invisible frame and trick a signed-in user into clicking
  through it (clickjacking). Several actions there are one or two clicks: add
  an admin, invite a teammate, set opt-in, trash a ticket.

  SAMEORIGIN, not DENY: the product never frames itself (every preview is an
  srcdoc iframe, which these headers do not affect), but the accessibility
  runner in tests/audit-runner.html loads pages in same-origin iframes, and
  DENY would blank every pane of it.

  The full Content-Security-Policy (lib/csp.ts) is enforced from 21 Nov 2026.
  It ran report-only first and Sentry received no violations; it still
  reports to Sentry, so a blocked origin shows up there as well as in the
  browser console.
*/
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  {
    key: "Content-Security-Policy",
    value: buildCsp({
      clerkPublishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
      sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN,
      isDev: process.env.NODE_ENV === "development",
    }),
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

/*
  Files customers have sent us (app/api/attachments). Anybody can email one in,
  so whatever it is, it runs nothing and can reach nothing. Not frame-ancestors
  'none': see SAMEORIGIN above.
*/
const STRANGERS_FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox";

const nextConfig: NextConfig = {
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // After the rule above: for the same header, the last one wins.
      {
        source: "/api/attachments/:path*",
        headers: [{ key: "Content-Security-Policy", value: STRANGERS_FILE_CSP }],
      },
    ];
  },
  async redirects() {
    // Contacts and Install moved under /settings when the three configuration
    // surfaces became tabs. These are permanent because the pages genuinely
    // moved — and because the install page's URL is the one a client is most
    // likely to have bookmarked or pasted to whoever builds their website.
    return [
      { source: "/contacts", destination: "/settings/contacts", permanent: true },
      { source: "/install", destination: "/settings/install", permanent: true },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG ?? "jordangrievedevelopment",
  project: process.env.SENTRY_PROJECT ?? "postbox",

  // Source-map upload; skipped automatically when the token is absent.
  authToken: process.env.SENTRY_AUTH_TOKEN,
  widenClientFileUpload: true,

  // Routes browser events through our own domain so ad-blockers don't eat them.
  // NOTE: /monitoring must stay a public route in proxy.ts or Clerk will
  // redirect these POSTs to /sign-in.
  tunnelRoute: "/monitoring",

  silent: !process.env.CI,

  // No webpack.treeshake options: Next 16 builds with Turbopack by default and
  // those options are webpack-only.
});
