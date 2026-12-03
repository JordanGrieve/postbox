// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import Thread from "../components/mail/Thread";
import Composer from "../app/(dashboard)/newsletters/Composer";
import { authoredFields, emptyDraft, type AuthoredFields } from "../app/(dashboard)/newsletters/composer-model";
import type { ContactCard } from "../components/mail/types";
import type { MessageDTO, TicketDTO } from "../lib/serialize";
import { localDraftKey, type DraftScope, type Kept } from "../lib/use-local-draft";

/*
  Typing before the kept draft has been looked at (CodeRabbit on #56).

  lib/use-local-draft.ts reads the stored draft one render after mount, on
  purpose ("DECIDED ONE RENDER AFTER MOUNT"). Until 3 Dec 2026 the editor took
  typing in that render, and when the lookup then found a draft it put it
  back over what had been typed, without asking. Now an editor takes no
  typing while a kept draft for it is still to be looked at, and takes it at
  once when there is none.

  That window is one render long in the browser. Here the render that ends it
  is held, so what an editor does inside it can be seen. Every editor that
  calls useLocalDraft must be typed into here: tests/local-draft-callers.test.ts
  finds them and fails for one this file does not render.
*/
const lookup = vi.hoisted(() => ({ held: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useDeferredValue: <T,>(value: T, initialValue?: T): T => {
      const deferred = actual.useDeferredValue(value, initialValue);
      return lookup.held && initialValue !== undefined ? initialValue : deferred;
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () =>
    ({ refresh: () => {}, push: () => {}, replace: () => {} }) satisfies Pick<
      ReturnType<typeof import("next/navigation").useRouter>,
      "refresh" | "push" | "replace"
    >,
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));

const scope = { workspaceId: 5, userId: "user_lesleys_agent" } satisfies DraftScope;

function keep(entity: string, value: unknown, base: string | null) {
  window.localStorage.setItem(
    localDraftKey(scope, entity),
    JSON.stringify({ v: 1, user: scope.userId, base, savedAt: Date.now() - 60_000, value } satisfies Kept),
  );
}

const said = (pattern: RegExp) =>
  screen.getAllByRole("status").find((r) => pattern.test(r.textContent ?? ""));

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

beforeEach(() => {
  lookup.held = false;
  window.matchMedia = () => narrow;
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  lookup.held = false;
  window.matchMedia = realMatchMedia;
  window.localStorage.clear();
});

describe("a reply", () => {
  const ticket = {
    id: 7,
    ref: "TKT-7",
    customerName: "Lesley Calder",
    customerEmail: "lesley@example.com",
    subject: "Website contact form",
    status: "open",
    source: "contact_form",
    orderId: null,
    timeShort: "12m",
  } satisfies TicketDTO;
  const contact = {
    name: "Lesley Calder",
    email: "lesley@example.com",
    firstSeenIso: null,
    ticketCount: 3,
  } satisfies ContactCard;
  const first = {
    id: 41,
    direction: "inbound",
    body: "Do you deliver on Saturdays?",
    sentAtIso: "2026-12-02T09:12:00.000Z",
    deliveryStatus: null,
  } satisfies MessageDTO;
  const thread = () => (
    <Thread
      ticket={ticket}
      messages={[first]}
      fromAddress="Open Door Bakery <replies@postbox.help>"
      contact={contact}
      notes={[]}
      addNote={vi.fn()}
      deleteNote={vi.fn()}
      backHref="/inbox"
      draftScope={scope}
    />
  );
  const box = () => screen.getByLabelText("Reply to Lesley") as HTMLTextAreaElement;

  it("takes no typing until its kept reply is back, then takes it", () => {
    keep("reply:7", "Yes, we deliver on Saturdays.", "41");
    lookup.held = true;
    const { rerender } = render(thread());
    expect(box().value).toBe("");
    expect(box().readOnly, "the box took typing the restore would replace").toBe(true);

    lookup.held = false;
    rerender(thread());
    expect(box().value).toBe("Yes, we deliver on Saturdays.");
    expect(box().readOnly).toBe(false);
    expect(said(/unsent reply from .* is back in the box/)).toBeTruthy();
  });

  it("takes typing at once when nothing is kept", () => {
    lookup.held = true;
    render(thread());
    expect(box().readOnly).toBe(false);
  });

  it("is not read-only in the server's page, which cannot know what is kept", () => {
    // The branch's review: counting "unknown" as kept made every reply box
    // read-only until the page hydrated, so a tap on a slow phone brought
    // no keyboard. The check starts once the browser can look.
    keep("reply:7", "Yes, we deliver on Saturdays.", "41");
    const html = renderToString(thread());
    expect(html).toContain("pbm-composer-input");
    expect(html).not.toMatch(/readonly/i);
  });
});

describe("a campaign", () => {
  const mine = {
    ...authoredFields(emptyDraft()),
    name: "Spring menu",
    subject: "New loaves",
    body: "Hello all.",
  } satisfies AuthoredFields;
  const composer = () => (
    <Composer
      initialCampaigns={[]}
      initialOpenId={null}
      showRail={false}
      workspaceName="Open Door Bakery"
      legalName={null}
      postalAddress={null}
      brandAccentHex={null}
      brandSignOff={null}
      appUrl="https://postbox.help"
      viewerEmail="hello@opendoorbakery.co.uk"
      recipientsPerSweep={250}
      welcomeEnabled
      draftScope={scope}
    />
  );
  const name = () => screen.getByLabelText("Campaign name") as HTMLInputElement;

  it("takes no typing until its kept changes are back, and never takes the field away", () => {
    keep("campaign:new", mine, null);
    lookup.held = true;
    const { rerender } = render(composer());
    // Not disabled: that would drop the keyboard focus of whoever is in it.
    expect(name().disabled).toBe(false);
    fireEvent.change(name(), { target: { value: "Typed before the lookup" } });
    expect(name().value, "the field took typing the restore would replace").toBe("");

    lookup.held = false;
    rerender(composer());
    expect(name().value).toBe("Spring menu");
    expect(said(/Your unsaved changes from .* are back/)).toBeTruthy();
    fireEvent.change(name(), { target: { value: "Spring menu, edited" } });
    expect(name().value).toBe("Spring menu, edited");
  });

  it("takes typing at once when nothing is kept", () => {
    lookup.held = true;
    render(composer());
    fireEvent.change(name(), { target: { value: "Spring menu" } });
    expect(name().value).toBe("Spring menu");
  });
});
