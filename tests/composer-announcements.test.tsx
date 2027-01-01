// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import Composer from "../app/(dashboard)/newsletters/Composer";
import type { CampaignRowDTO } from "../app/(dashboard)/newsletters/Composer";

/**
 * The composer's "Saved" and its refusals (28 Nov 2026 review).
 *
 * "Saved" mounted together with its role="status", which screen readers
 * often do not announce. A refused save left focus wherever the disabled
 * Save button dropped it. Now the region is there from the start, and a
 * refusal takes focus to the message.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/newsletters",
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const campaign = {
  id: 7,
  name: "Christmas orders are open",
  subject: "Order by the 12th",
  status: "draft",
  listId: null,
  listName: null,
  recipientCount: 118,
  updatedAtIso: "2026-09-06T10:00:00.000Z",
  sentAtIso: null,
} satisfies CampaignRowDTO;

function show() {
  return render(
    <Composer
      initialCampaigns={[campaign]}
      workspaceName="Open Door Bakery"
      legalName={null}
      postalAddress={null}
      brandAccentHex={null}
      brandSignOff={null}
      brandLogo={null}
      appUrl="https://postbox.help"
      viewerEmail="hello@opendoorbakery.co.uk"
      recipientsPerSweep={250}
      welcomeEnabled
    />,
  );
}

function fillDraft() {
  fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Spring menu" } });
  fireEvent.change(screen.getByLabelText("Subject line"), { target: { value: "New loaves" } });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Hello all." } });
}

describe("the composer says what saving did", () => {
  it("the name, subject and message are programmatically required", () => {
    show();
    for (const label of ["Campaign name", "Subject line", "Message"]) {
      expect((screen.getByLabelText(label) as HTMLInputElement).required, label).toBe(true);
    }
  });

  it("a refused save is announced and focus goes to the message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "That subject is too long." }), { status: 400 })),
    );
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    show();
    const alertsBefore = screen.getAllByRole("alert");
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    const spoken = screen.getAllByRole("alert").find((a) => /too long/.test(a.textContent ?? ""));
    expect(spoken, "the refusal was not said").toBeTruthy();
    expect(alertsBefore, "the alert region mounted with its text").toContain(spoken);
    expect(document.activeElement).toBe(spoken);
  });
});
