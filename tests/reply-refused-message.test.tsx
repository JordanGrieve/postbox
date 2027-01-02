// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Thread from "../components/mail/Thread";
import type { ContactCard } from "../components/mail/types";
import type { TicketDTO } from "../lib/serialize";
import type { ReplyRefused } from "../app/api/tickets/[id]/reply/route";

/*
  28 Nov 2026. The reply route refuses a send when Postbox has paused the
  workspace or a trial has used its day (lib/outbound-gate.ts), and says why
  in `error`. The composer used to replace any refusal with "Couldn't send
  your reply. Please try again." — wrong for both, since trying again changes
  nothing. It shows the route's words now, and keeps the text in the box.
*/

vi.mock("next/navigation", () => ({
  useRouter: () =>
    ({ refresh: vi.fn(), push: vi.fn() }) satisfies Pick<
      ReturnType<typeof import("next/navigation").useRouter>,
      "refresh" | "push"
    >,
  usePathname: () => "/inbox",
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.matchMedia = realMatchMedia;
});

const ticket = {
  id: 7,
  customerName: "Lesley Calder",
  customerEmail: "lesley@example.com",
  subject: "Website contact form",
  status: "open",
  source: "contact_form",
  orderId: null,
} satisfies Partial<TicketDTO> as TicketDTO;

const contact = {
  name: "Lesley Calder",
  email: "lesley@example.com",
  firstSeenIso: null,
  ticketCount: 3,
} satisfies ContactCard;

/*
  No draftScope here, so nothing is kept on the device and every failure ends
  by saying to keep the page open (tests/reply-local-draft.test.tsx has both
  arms).
*/
const KEEP_OPEN = " Keep this page open.";

/** A phone-width window, stood in for happy-dom's matchMedia and put back after each test. */
const realMatchMedia = window.matchMedia;
const narrow = {
  matches: false,
  media: "(min-width: 1181px)",
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
} satisfies MediaQueryList;

function showThread() {
  window.matchMedia = () => narrow;
  render(
    <Thread
      ticket={ticket}
      messages={[]}
      fromAddress="Open Door Bakery <replies@postbox.help>"
      contact={contact}
      notes={[]}
      addNote={vi.fn()}
      deleteNote={vi.fn()}
      backHref="/inbox"
      canAttach
    />,
  );
}

async function sendAndGetError(response: Response): Promise<string> {
  vi.stubGlobal("fetch", vi.fn(async () => response));
  showThread();
  fireEvent.change(screen.getByLabelText("Reply to Lesley"), { target: { value: "Thanks!" } });
  fireEvent.click(screen.getByRole("button", { name: /Send/ }));
  // The alert regions are always in the page (components/LiveRegion.tsx), so
  // a screen reader hears text arriving in them; find the one that spoke.
  const alert = await vi.waitFor(() => {
    const spoken = screen.getAllByRole("alert").filter((a) => (a.textContent ?? "").trim() !== "");
    expect(spoken).toHaveLength(1);
    return spoken[0]!;
  });
  return alert.textContent ?? "";
}

describe("a refused reply", () => {
  it("shows the route's reason, and keeps what was written", async () => {
    const message =
      "Postbox has paused sending from this workspace, so replies, newsletters and automatic emails are not going out.";
    const text = await sendAndGetError(
      new Response(JSON.stringify({ error: message } satisfies ReplyRefused), { status: 403 }),
    );
    expect(text).toBe(`${message}${KEEP_OPEN}`);
    expect((screen.getByLabelText("Reply to Lesley") as HTMLTextAreaElement).value).toBe("Thanks!");
  });

  it("shows the route's reason for a server error too", async () => {
    // Refused before anything was sent: an operator's reply that could not
    // be recorded in the client's access log (lib/operator-actions.ts).
    const message = "Could not record this in the client's access log, so it has not been done. Try again.";
    const text = await sendAndGetError(
      new Response(JSON.stringify({ error: message } satisfies ReplyRefused), { status: 503 }),
    );
    expect(text).toBe(`${message}${KEEP_OPEN}`);
  });

  it("falls back to the general message for a refusal that gave no reason", async () => {
    const text = await sendAndGetError(new Response("Payload too large", { status: 413 }));
    expect(text).toBe(`Couldn't send your reply. Please try again.${KEEP_OPEN}`);
  });

  /*
    Release review, 3 Dec 2026. The route sends the email BEFORE it saves the
    message, so a crash in between, or a gateway giving up on a slow answer,
    can follow a reply that went. "Try again" invited a second email to the
    customer.
  */
  it("says it cannot tell, and to look first, for a server error that gave no reason", async () => {
    for (const response of [
      new Response("Internal Server Error", { status: 500 }),
      new Response("<html>Bad gateway</html>", { status: 502 }),
      new Response("An error occurred with your deployment", { status: 504 }),
    ]) {
      const text = await sendAndGetError(response);
      expect(text, String(response.status)).toBe(
        `We couldn’t tell whether your reply was sent. Check the conversation for it before sending again.${KEEP_OPEN}`,
      );
      expect((screen.getByLabelText("Reply to Lesley") as HTMLTextAreaElement).value).toBe("Thanks!");
      cleanup();
    }
  });
});
