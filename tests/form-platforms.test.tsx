// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import InstallView from "../components/InstallView";
import { FORM_PLATFORMS } from "../lib/form-platforms";
import type { SiteBuilder } from "../db/schema";

/**
 * Connecting a website builder's form (28 Nov 2026).
 *
 * The setup page offered an AI prompt and the form's HTML action, neither of
 * which works on a Wix or Squarespace form. Each builder now has short steps
 * built on its notification email, and each list ends with how to check it
 * worked — a form that is not connected looks exactly like a quiet week.
 */

afterEach(cleanup);

function show(siteBuilder: SiteBuilder | null = null) {
  render(
    <InstallView
      apiKey="cli_testkey"
      inboundEmail="open-door-bakery-k3f9@inbound.postbox.help"
      replyFrom={'"Open Door Bakery" <replies@postbox.help>'}
      workspaceName="Open Door Bakery"
      appUrl="https://postbox.help"
      subscribeEndpoint="https://postbox.help/api/subscribe/cli_testkey"
      hostedSignupUrl="https://postbox.help/s/cli_testkey"
      honeypotFields={["website", "company"]}
      requireSignupConfirmation={false}
      siteBuilder={siteBuilder}
    />,
  );
}

describe("the builders", () => {
  it("cover Shopify, Wix, Squarespace, WordPress, Webflow and everything else", () => {
    expect(FORM_PLATFORMS.map((p) => p.id)).toEqual([
      "shopify",
      "wix",
      "squarespace",
      "wordpress",
      "webflow",
      "other",
    ]);
  });

  for (const p of FORM_PLATFORMS) {
    it(`${p.label}: sends to the Postbox address and ends with a check`, () => {
      expect(p.steps.length).toBeGreaterThan(0);
      expect(p.steps.join(" ")).toMatch(/Postbox address/);
      expect(p.check).toMatch(/^Check it worked: /);
    });
  }

  it("every builder that has a reply-to setting is told to set it to the visitor", () => {
    // The inbound rule files a notification under the visitor only when its
    // Reply-To names them (lib/inbound-sender.ts). Shopify sets it itself.
    for (const id of ["wix", "squarespace", "wordpress", "webflow"]) {
      const p = FORM_PLATFORMS.find((x) => x.id === id)!;
      expect(p.steps.join(" "), `${p.label} never mentions the reply address`).toMatch(
        /reply/i,
      );
    }
  });
});

describe("the setup page", () => {
  it("starts with the Postbox address, before any of the setup", () => {
    show();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings[0]).toBe("1 · Your Postbox address");
    expect(headings[1]).toBe("2 · Connect your contact form");
    expect(
      screen.getByRole("button", { name: "Copy address — your Postbox address" }),
    ).toBeTruthy();
  });

  it("opens on 'Other or not sure', which still offers the AI prompt", () => {
    show();
    expect(
      screen.getByRole("button", { name: /^Other or not sure/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: /^AI prompt \(recommended\) — for your contact form/ })).toBeTruthy();
  });

  it("opens on the builder named in the setup questions", () => {
    show("wix");
    expect(screen.getByRole("button", { name: /^Wix — / }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/Dynamic reply-to email/)).toBeTruthy();
  });

  it("shows a builder's own steps when it is chosen", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Wix — / }));
    expect(screen.getByText(/Dynamic reply-to email/)).toBeTruthy();
    expect(screen.getByText(/^Check it worked/)).toBeTruthy();
    // The two modes belong to "Other" only.
    expect(screen.queryByRole("button", { name: /^AI prompt \(recommended\) — for your contact form/ })).toBeNull();
  });

  it("says where a forwarding confirmation code will arrive", () => {
    show();
    expect(screen.getByText(/confirmation code first \(Gmail\s+does\), it arrives in your Postbox inbox/)).toBeTruthy();
  });
});
