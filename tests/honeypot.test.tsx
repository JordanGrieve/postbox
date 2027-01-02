import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import InstallView from "../components/InstallView";
import { HONEYPOT_FIELDS, isHoneypotTripped } from "../lib/subscribe";

/**
 * The spam trap must never use a name a real form would ask for.
 *
 * ── THE BUG THIS PINS, TWICE ──
 *
 * The trap names were "website" and "company". Both are ordinary fields;
 * "Company" is on most B2B forms. Somebody who filled one in was treated as a
 * bot: discarded before the database, and shown a cheerful success page. It
 * looks from every angle like a quiet week.
 *
 * Fixed for the contact form on 14 Sep 2026. The signup kept the bare names
 * because "that form is ours", which had stopped being true: the install
 * prompt connects the signup form a client already has. Fixed there, with one
 * list for both, on 29 Dec 2026.
 *
 * What each endpoint does with a real row is in tests/db/public-forms.test.ts.
 */

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("the trap", () => {
  it("does NOT trip on a field a human would be asked for", () => {
    // The assertion the whole file exists for.
    expect(
      isHoneypotTripped({
        name: "Marcus Bell",
        email: "marcus@example.com",
        message: "Do you do corporate orders?",
        company: "Bell & Sons Ltd",
        website: "https://bellandsons.example",
      }),
      "somebody who filled in Company was silently discarded",
    ).toBe(false);
  });

  it("uses names no form designer would reach for", () => {
    expect(HONEYPOT_FIELDS.length).toBeGreaterThan(0);
    for (const field of HONEYPOT_FIELDS) expect(field).toMatch(/^pb_hp_/);
  });

  it("holds no word a browser's autofill looks for", () => {
    // Autofill matches words inside a name, so "pb_hp_company" could be filled
    // for a genuine visitor, who would then be discarded.
    for (const field of HONEYPOT_FIELDS) {
      expect(field).not.toMatch(
        /name|company|business|organi[sz]ation|address|street|city|town|state|county|country|region|zip|post|phone|tel|mobile|mail|card/i,
      );
    }
  });
});

describe("everything that checks or hands out the trap uses the one list", () => {
  it("both public endpoints check it", () => {
    for (const route of ["app/api/tickets/[id]/route.ts", "app/api/subscribe/[key]/route.ts"]) {
      expect(read(route), route).toContain("isHoneypotTripped(fields)");
    }
  });

  it("the hosted signup page emits it, and the install page passes it on", () => {
    // A trap nothing emits is inert, and nothing fails to say so: the contact
    // endpoint spent months in that state.
    expect(read("app/s/[key]/page.tsx")).toContain("HONEYPOT_FIELDS.map(");
    expect(read("app/(dashboard)/settings/install/page.tsx")).toContain(
      "honeypotFields={HONEYPOT_FIELDS}",
    );
  });
});

describe("the install prompt", () => {
  // As a client copies it: the tags are only the colouring.
  const page = renderToStaticMarkup(
    <InstallView
      apiKey="cli_testkey"
      inboundEmail="bakery@inbound.postbox.help"
      replyFrom={'"Bakery" <replies@postbox.help>'}
      workspaceName="Bakery"
      appUrl="https://postbox.help"
      subscribeEndpoint="https://postbox.help/api/subscribe/cli_testkey"
      hostedSignupUrl="https://postbox.help/s/cli_testkey"
      honeypotFields={HONEYPOT_FIELDS}
      requireSignupConfirmation={false}
    />,
  )
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"');

  it("hands out every trap as an input", () => {
    for (const field of HONEYPOT_FIELDS) expect(page).toContain(`input name="${field}"`);
  });

  it("tells the assistant a visible Company field is a real question", () => {
    expect(page.replace(/\s+/g, " ")).toContain(
      'A field visitors can see, such as "Company" or "Website", is a real question',
    );
  });
});
