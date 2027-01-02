// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import {
  LOCAL_DRAFT_PREFIX,
  localDraftKey,
  useLocalDraft,
  type DraftScope,
} from "../lib/use-local-draft";
import Thread from "../components/mail/Thread";
import type { ContactCard } from "../components/mail/types";
import type { MessageDTO, TicketDTO } from "../lib/serialize";

/**
 * Signing out clears the unsent text kept on this device (3 Dec 2026).
 *
 * lib/use-local-draft.ts keeps an unsent reply or newsletter in localStorage
 * so a reload or a dropped connection cannot lose it. That text is customer
 * data. On a shared computer the next person to sign in is not entitled to
 * it, so AuditedSignOutButton, the only way to sign out, clears it first.
 */

const signOut = vi.fn<(opts: { redirectUrl: string }) => Promise<void>>();
vi.mock("@clerk/nextjs", () => ({ useClerk: () => ({ signOut }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/inbox",
}));
vi.mock("@/lib/use-inbox-live", () => ({ useInboxLive: () => undefined }));

const { default: AuditedSignOutButton } = await import("../components/AuditedSignOutButton");

const DRAFT = `${LOCAL_DRAFT_PREFIX}ws1:user1:reply:42`;
const OTHER = "pb:onboarding-dismissed";

/*
  A stand-in store with one method that throws, put on window and taken off
  again. Not vi.spyOn on happy-dom's localStorage: a restored spy stays put
  (tests/use-local-draft.test.tsx says why), and every later test in this
  file then ran against a store whose removeItem threw.
*/
const ownStorage = Object.getOwnPropertyDescriptor(window, "localStorage");
function refuse(method: "removeItem" | "key"): { calls: number } {
  const real = window.localStorage;
  const seen = { calls: 0 };
  const stand: Storage = {
    get length() {
      return real.length;
    },
    key: (i) => real.key(i),
    getItem: (k) => real.getItem(k),
    setItem: (k, v) => real.setItem(k, v),
    removeItem: (k) => real.removeItem(k),
    clear: () => real.clear(),
    [method]: () => {
      seen.calls++;
      throw new Error("storage disabled");
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: stand });
  return seen;
}
function restoreStorage() {
  if (ownStorage) Object.defineProperty(window, "localStorage", ownStorage);
  else Reflect.deleteProperty(window, "localStorage");
}

beforeEach(() => {
  window.localStorage.clear();
  signOut.mockReset();
  signOut.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
});

afterEach(() => {
  cleanup();
  restoreStorage();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signing out", () => {
  it("is the only sign-out there is", () => {
    // Clerk's own runs in the browser alone: it keeps the drafts, and leaves an
    // operator's visit to a client's workspace open in the access log.
    const files = ["app", "components"].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f))
        .map((f) => join(dir, f)),
    );
    const signsOut = (source: string) =>
      [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@clerk\/[^"']*["']/g)].some((m) =>
        /\b(useClerk|useAuth|SignOutButton|UserButton)\b/.test(m[1]!),
      );
    expect(signsOut(`import { SignOutButton } from "@clerk/nextjs";`)).toBe(true);
    expect(signsOut(`import { SignOutButton } from '@clerk/nextjs';`)).toBe(true);
    expect(files.filter((f) => signsOut(readFileSync(f, "utf8")))).toEqual([
      join("components", "AuditedSignOutButton.tsx"),
    ]);
  });

  it("clears kept drafts before Clerk signs out, and nothing else", async () => {
    window.localStorage.setItem(DRAFT, JSON.stringify({ text: "Dear Margarethe" }));
    window.localStorage.setItem(OTHER, "1");
    let draftAtSignOut: string | null = "unset";
    signOut.mockImplementation(async () => {
      draftAtSignOut = window.localStorage.getItem(DRAFT);
    });

    render(<AuditedSignOutButton>Log out</AuditedSignOutButton>);
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    // Gone by the time Clerk navigates away, not after.
    expect(draftAtSignOut).toBeNull();
    expect(window.localStorage.getItem(DRAFT)).toBeNull();
    // A preference that is not a draft stays.
    expect(window.localStorage.getItem(OTHER)).toBe("1");
  });

  /*
    A draft is stored first in both cases, so the throwing call is really
    reached. The first version of this test began with storage empty, so the
    stubs were never called and it passed with every try/catch removed
    (release review, 3 Dec 2026).
  */
  it("still signs out when removing a draft throws", async () => {
    window.localStorage.setItem(DRAFT, JSON.stringify({ text: "Dear Margarethe" }));
    const remove = refuse("removeItem");

    render(<AuditedSignOutButton>Log out</AuditedSignOutButton>);
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    expect(remove.calls, "the throwing path was never reached").toBeGreaterThan(0);
  });

  it("still signs out when listing the drafts throws", async () => {
    window.localStorage.setItem(DRAFT, JSON.stringify({ text: "Dear Margarethe" }));
    const key = refuse("key");

    render(<AuditedSignOutButton>Log out</AuditedSignOutButton>);
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    expect(key.calls, "the throwing path was never reached").toBeGreaterThan(0);
  });
});

/*
  3 Dec 2026 review: clearing was not enough. A reply still sending when
  Log out is pressed finishes after the clear, Thread keeps what was typed
  while it went, and the editor's next write put it back in storage for the
  next person at the machine. The exact sequence, then the two things the
  seal must NOT do: Clerk signs out without a reload, so whoever signs in
  next in the same page — the same person or another — keeps drafts again.
*/
describe("a reply that finishes sending after Log out", () => {
  const scope = { workspaceId: 5, userId: "user_lesleys_agent" } satisfies DraftScope;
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
  const first = {
    id: 41,
    direction: "inbound",
    body: "Do you deliver on Saturdays?",
    sentAtIso: "2026-12-02T09:12:00.000Z",
    deliveryStatus: null,
    files: [],
  } satisfies MessageDTO;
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
  const realMatchMedia = window.matchMedia;

  /** The smallest editor that keeps a draft, for whoever signs in next. */
  function Box({ who, entity }: { who: DraftScope; entity: string }) {
    const [text, setText] = useState("");
    useLocalDraft({
      scope: who,
      entity,
      serverVersion: null,
      value: text,
      unsaved: text !== "",
      parse: (s) => (typeof s === "string" ? s : null),
      onRestore: setText,
    });
    return <textarea aria-label={entity} value={text} onChange={(e) => setText(e.target.value)} />;
  }

  const drafts = () => Object.keys(window.localStorage).filter((k) => k.startsWith(LOCAL_DRAFT_PREFIX));
  const typeIn = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  beforeEach(() => {
    window.matchMedia = () => narrow;
  });
  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  it("does not write it back, nor keep anything until the sign-out is over — then keeps again", async () => {
    let answerReply!: (r: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url === "/api/tickets/7/reply"
          ? new Promise<Response>((r) => (answerReply = r))
          : Promise.resolve(new Response(null, { status: 204 })),
      ),
    );
    let finishSignOut!: () => void;
    signOut.mockImplementation(() => new Promise<void>((r) => (finishSignOut = r)));

    render(
      <>
        <Thread
          ticket={ticket}
          messages={[first]}
          fromAddress="Open Door Bakery <replies@postbox.help>"
          contact={contact}
          notes={[]}
          addNote={vi.fn()}
          deleteNote={vi.fn()}
          backHref="/inbox"
          canAttach
          draftScope={scope}
        />
        <AuditedSignOutButton>Log out</AuditedSignOutButton>
      </>,
    );
    typeIn("Reply to Lesley", "Yes, Saturdays.");
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Send/ }).textContent).toContain("Sending…"));
    typeIn("Reply to Lesley", "Yes, Saturdays. PS the van is blue.");
    expect(drafts()).toEqual([localDraftKey(scope, "reply:7")]);

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    expect(drafts()).toEqual([]);

    // The send succeeds after the clear. Thread keeps the unsent PS in the box…
    await act(async () => {
      answerReply(new Response(JSON.stringify({ emailSent: true }), { status: 201 }));
    });
    await waitFor(() =>
      expect((screen.getByLabelText("Reply to Lesley") as HTMLTextAreaElement).value).toBe("PS the van is blue."),
    );
    // …and nothing is written back for the person signing out.
    expect(drafts(), "the editor wrote its draft back after the clear").toEqual([]);

    // Nor by an editor opened while the sign-out is still under way.
    render(<Box who={scope} entity="reply:8" />);
    typeIn("reply:8", "Opened mid sign-out");
    expect(drafts(), "an editor opened during the sign-out kept a draft").toEqual([]);

    await act(async () => {
      finishSignOut();
    });
    // Still nothing from either of those, even now it is over.
    typeIn("Reply to Lesley", "PS the van is blue and green.");
    typeIn("reply:8", "Opened mid sign-out, still typing");
    expect(drafts()).toEqual([]);

    // The next sign-in in this page — the same person, then somebody else —
    // keeps drafts as usual.
    cleanup();
    render(<Box who={scope} entity="reply:9" />);
    typeIn("reply:9", "Back again");
    expect(drafts()).toEqual([localDraftKey(scope, "reply:9")]);
    cleanup();
    const nextUser = { workspaceId: 5, userId: "user_next_shift" } satisfies DraftScope;
    render(<Box who={nextUser} entity="reply:10" />);
    typeIn("reply:10", "Morning all");
    // (The previous user's draft goes when an editor opens for somebody else.)
    expect(drafts()).toEqual([localDraftKey(nextUser, "reply:10")]);
  });
});
