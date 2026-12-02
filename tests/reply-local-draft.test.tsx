// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import Thread from "../components/mail/Thread";
import type { ContactCard } from "../components/mail/types";
import type { MessageDTO, TicketDTO } from "../lib/serialize";
import { localDraftKey, type DraftScope } from "../lib/use-local-draft";

/*
  The reply composer's unsent reply, kept on the device (2 Dec 2026). What
  happens to it on a sent reply, a refused one, a dropped connection, and on
  coming back to a conversation that has or has not moved on.
*/

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/inbox",
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));

const scope = { workspaceId: 5, userId: "user_lesleys_agent" } satisfies DraftScope;
const KEY = localDraftKey(scope, "reply:7");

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

const message = (id: number, body: string) =>
  ({
    id,
    direction: "inbound",
    body,
    sentAtIso: "2026-12-02T09:12:00.000Z",
    deliveryStatus: null,
  }) satisfies MessageDTO;

const FIRST = message(41, "Do you deliver on Saturdays?");
const SECOND = message(42, "Actually, Sunday works too.");

let online = true;

function show(messages: MessageDTO[] = [FIRST]) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  render(
    <Thread
      ticket={ticket}
      messages={messages}
      fromAddress="Open Door Bakery <replies@postbox.help>"
      contact={contact}
      notes={[]}
      addNote={vi.fn()}
      deleteNote={vi.fn()}
      backHref="/inbox"
      draftScope={scope}
    />,
  );
}

function keepReply(text: string, base: string) {
  window.localStorage.setItem(
    KEY,
    JSON.stringify({ v: 1, user: scope.userId, base, savedAt: Date.now() - 60_000, value: text }),
  );
}

const kept = (): { value: string; base: string | null } | null => {
  const raw = window.localStorage.getItem(KEY);
  return raw === null ? null : JSON.parse(raw);
};
const box = () => screen.getByLabelText("Reply to Lesley") as HTMLTextAreaElement;
const send = () => screen.getByRole("button", { name: /Send/ });
const said = (role: "status" | "alert", pattern: RegExp) =>
  screen.getAllByRole(role).find((r) => pattern.test(r.textContent ?? ""));

beforeEach(() => {
  online = true;
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("an unsent reply", () => {
  it("is kept on this device as it is written, against the newest message", () => {
    show();
    fireEvent.change(box(), { target: { value: "Yes, we deliver on Saturdays." } });
    expect(kept()).toMatchObject({ value: "Yes, we deliver on Saturdays.", base: "41" });
  });

  it("comes back after a reload, and says so", () => {
    keepReply("Yes, we deliver on Saturdays.", "41");
    show();
    expect(box().value).toBe("Yes, we deliver on Saturdays.");
    expect(said("status", /unsent reply .* is back in the box/)).toBeTruthy();
    expect(send().getAttribute("aria-disabled")).toBeNull();
  });

  it("is removed once the reply has been sent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ emailSent: true }), { status: 201 })));
    show();
    fireEvent.change(box(), { target: { value: "Yes, we deliver on Saturdays." } });
    fireEvent.click(send());
    await vi.waitFor(() => expect(said("status", /Reply sent/)).toBeTruthy());
    expect(kept()).toBeNull();
  });

  it("is kept when the server refuses or fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Bad gateway", { status: 502 })));
    show();
    fireEvent.change(box(), { target: { value: "Yes, we deliver on Saturdays." } });
    fireEvent.click(send());
    await vi.waitFor(() => expect(said("alert", /Couldn't send your reply/)).toBeTruthy());
    expect(kept()?.value).toBe("Yes, we deliver on Saturdays.");
  });
});

describe("a conversation that moved on while the reply sat here", () => {
  it("is not put back unasked, and the box waits for the answer", () => {
    keepReply("Yes, Saturdays.", "41");
    show([FIRST, SECOND]);
    expect(box().value).toBe("");
    expect(box().readOnly).toBe(true);
    expect(send().getAttribute("aria-disabled")).toBe("true");
    const question = screen.getByRole("group", { name: /written before the newest message/ });
    expect(question.textContent).toContain("Yes, Saturdays.");
  });

  it("Put my reply back puts it back", () => {
    keepReply("Yes, Saturdays.", "41");
    show([FIRST, SECOND]);
    fireEvent.click(screen.getByRole("button", { name: "Put my reply back" }));
    expect(box().value).toBe("Yes, Saturdays.");
    expect(box().readOnly).toBe(false);
    expect(screen.queryByRole("group", { name: /newest message/ })).toBeNull();
    // Now kept against what the person has seen.
    expect(kept()).toMatchObject({ value: "Yes, Saturdays.", base: "42" });
  });

  it("Discard my unsent reply throws it away", () => {
    keepReply("Yes, Saturdays.", "41");
    show([FIRST, SECOND]);
    fireEvent.click(screen.getByRole("button", { name: "Discard my unsent reply" }));
    expect(box().value).toBe("");
    expect(box().readOnly).toBe(false);
    expect(kept()).toBeNull();
  });
});

describe("offline, then online", () => {
  it("says it is offline, refuses in words that fit, and clears that when it is back", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    show();
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(said("status", /You’re offline\. What you write here is kept on this device/)).toBeTruthy();

    fireEvent.click(send());
    await vi.waitFor(() => expect(said("alert", /You’re offline, so your reply hasn’t been sent/)).toBeTruthy());
    expect(box().value).toBe("Yes, Saturdays.");
    expect(kept()?.value).toBe("Yes, Saturdays.");

    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(said("alert", /offline/)).toBeUndefined();
    expect(said("status", /back online\. Your reply is ready to send/)).toBeTruthy();
    // Nothing went out by itself: one attempt, the one that was pressed.
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("a refusal that was not about the connection is still there when it comes back", async () => {
    const paused = "Postbox has paused sending from this workspace.";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: paused }), { status: 403 })));
    show();
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    fireEvent.click(send());
    await vi.waitFor(() => expect(said("alert", /paused sending/)).toBeTruthy());
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(said("alert", /paused sending/)).toBeTruthy();
  });
});
