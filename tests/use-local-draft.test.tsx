// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import LiveRegion from "../components/LiveRegion";
import {
  LOCAL_DRAFT_TTL_DAYS,
  clearLocalDrafts,
  formatKeptTime,
  localDraftKey,
  useLocalDraft,
  type DraftScope,
} from "../lib/use-local-draft";

/*
  lib/use-local-draft.ts, driven through the smallest editor that uses it:
  a box, a status region, and the three choices. Jordan, 2 Dec 2026: "how do
  we keep their progress? Do we hold it locally first and then check it
  against what's live when they come back?" These are the answers to that,
  each one executed.
*/

const scope = { workspaceId: 3, userId: "user_a" } satisfies DraftScope;
const KEY = "pb:draft:3:user_a:reply:9";
const DAY = 24 * 60 * 60 * 1000;

/** What each committed render's status region said, in order. */
let commits: (string | null)[] = [];
const reconnects = vi.fn();

function parseText(stored: unknown): string | null {
  return typeof stored === "string" ? stored : null;
}

function Editor({
  draftScope = scope,
  serverVersion = "41",
}: {
  draftScope?: DraftScope | null;
  serverVersion?: string | null;
}) {
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const local = useLocalDraft({
    scope: draftScope,
    entity: "reply:9",
    serverVersion,
    value: text,
    unsaved: text.trim() !== "",
    parse: parseText,
    onRestore: (value) => {
      setText(value);
      setNotice("Restored.");
    },
    onReconnect: reconnects,
  });
  useEffect(() => {
    commits.push(notice);
  });
  return (
    <>
      <label htmlFor="box">Box</label>
      <textarea
        id="box"
        value={text}
        readOnly={local.conflict !== null}
        onChange={(e) => setText(e.target.value)}
      />
      <LiveRegion>{notice}</LiveRegion>
      <span data-testid="online">{String(local.online)}</span>
      <span data-testid="keeping">{String(local.keeping)}</span>
      <span data-testid="conflict">{local.conflict ? local.conflict.value : ""}</span>
      <button type="button" onClick={local.keepLocal}>Mine</button>
      <button type="button" onClick={local.keepServer}>Theirs</button>
      <button
        type="button"
        onClick={() => {
          local.clear();
          setText("");
        }}
      >
        Saved
      </button>
      <button type="button" onClick={() => local.clear("Thanks")}>
        Release Thanks
      </button>
    </>
  );
}

function keep(key: string, kept: { user?: string; base?: string | null; savedAt?: number; value?: unknown }) {
  window.localStorage.setItem(
    key,
    JSON.stringify({
      v: 1,
      user: kept.user ?? "user_a",
      base: kept.base === undefined ? "41" : kept.base,
      savedAt: kept.savedAt ?? Date.now() - 60_000,
      value: kept.value === undefined ? "Thanks for waiting, Lesley." : kept.value,
    }),
  );
}

function stored(key = KEY): { base: string | null; user: string; value: unknown } | null {
  const raw = window.localStorage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
}

const box = () => screen.getByLabelText("Box") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });

let online = true;

beforeEach(() => {
  commits = [];
  reconnects.mockClear();
  online = true;
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("keeping what is typed", () => {
  it("writes unsaved text under workspace, user and entity, against the server's version", () => {
    render(<Editor />);
    type("Thanks for waiting");
    expect(stored()).toMatchObject({ user: "user_a", base: "41", value: "Thanks for waiting" });
    expect(screen.getByTestId("keeping").textContent).toBe("true");
  });

  it("keeps nothing without somebody to keep it for", () => {
    render(<Editor draftScope={null} />);
    type("Thanks for waiting");
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith("pb:draft:"))).toEqual([]);
    expect(screen.getByTestId("keeping").textContent).toBe("false");
  });

  it("removes it once the save is confirmed, and not before", () => {
    render(<Editor />);
    type("Thanks for waiting");
    expect(stored()?.value).toBe("Thanks for waiting");
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    expect(stored()).toBeNull();
  });

  it("clear(value) leaves a copy another tab has written since", () => {
    render(<Editor />);
    type("Thanks");
    // Another tab on the same record writes something newer.
    keep(KEY, { value: "Thanks, from the other tab" });
    fireEvent.click(screen.getByRole("button", { name: "Release Thanks" }));
    expect(stored()?.value).toBe("Thanks, from the other tab");
    // While it is still ours, it goes.
    keep(KEY, { value: "Thanks" });
    fireEvent.click(screen.getByRole("button", { name: "Release Thanks" }));
    expect(stored()).toBeNull();
  });

  it("removes it when the person empties the box themselves", () => {
    render(<Editor />);
    type("Thanks");
    type("   ");
    expect(stored()).toBeNull();
  });

  /*
    3 Dec 2026 review: clear(expected) left another tab's newer copy, and
    then `unsaved` going false deleted it anyway. The removal that follows a
    save, or an emptied box, takes only what this editor wrote.
  */
  it("a confirmed save leaves another tab's newer copy, after the box empties too", () => {
    render(<Editor />);
    type("Thanks");
    keep(KEY, { value: "Thanks, from the other tab" });
    fireEvent.click(screen.getByRole("button", { name: "Release Thanks" }));
    type("");
    expect(stored()?.value).toBe("Thanks, from the other tab");
  });

  it("emptying the box leaves another tab's newer copy", () => {
    render(<Editor />);
    type("Thanks");
    keep(KEY, { value: "Thanks, from the other tab" });
    type("   ");
    expect(stored()?.value).toBe("Thanks, from the other tab");
  });
});

describe("coming back", () => {
  it("puts the draft back when the server still holds the version it was written against", () => {
    keep(KEY, {});
    render(<Editor />);
    expect(box().value).toBe("Thanks for waiting, Lesley.");
    expect(screen.getByRole("status").textContent).toBe("Restored.");
  });

  it("says so in a region that was in the page before the words arrived", () => {
    keep(KEY, {});
    render(<Editor />);
    // The first COMMITTED render had nothing to say; the restore came after.
    // A region that mounts holding its text is often announced by nobody.
    expect(commits[0]).toBeNull();
    expect(commits).toContain("Restored.");
  });

  it("never puts back a draft written against a version the server no longer holds", () => {
    keep(KEY, { base: "40" });
    render(<Editor serverVersion="41" />);
    expect(box().value).toBe("");
    expect(box().readOnly).toBe(true);
    expect(screen.getByTestId("conflict").textContent).toBe("Thanks for waiting, Lesley.");
    // Nor is the kept copy overwritten by whatever happens in the meantime.
    type("Something else");
    expect(stored()?.value).toBe("Thanks for waiting, Lesley.");
  });

  it("keepLocal puts it in the editor and re-keeps it against what the server holds now", () => {
    keep(KEY, { base: "40" });
    render(<Editor serverVersion="41" />);
    fireEvent.click(screen.getByRole("button", { name: "Mine" }));
    expect(box().value).toBe("Thanks for waiting, Lesley.");
    expect(screen.getByTestId("conflict").textContent).toBe("");
    expect(stored()).toMatchObject({ base: "41", value: "Thanks for waiting, Lesley." });
  });

  it("keepServer throws the kept copy away", () => {
    keep(KEY, { base: "40" });
    render(<Editor serverVersion="41" />);
    fireEvent.click(screen.getByRole("button", { name: "Theirs" }));
    expect(box().value).toBe("");
    expect(screen.getByTestId("conflict").textContent).toBe("");
    expect(stored()).toBeNull();
  });

  it("ignores, and deletes, a draft past its TTL", () => {
    keep(KEY, { savedAt: Date.now() - (LOCAL_DRAFT_TTL_DAYS + 1) * DAY });
    render(<Editor />);
    expect(box().value).toBe("");
    expect(stored()).toBeNull();
  });

  it("ignores a stored value of a shape this editor does not write", () => {
    keep(KEY, { value: 42 });
    render(<Editor />);
    expect(box().value).toBe("");
    expect(screen.getByTestId("conflict").textContent).toBe("");
  });
});

describe("privacy", () => {
  it("does not offer, and deletes, another user's drafts on this browser", () => {
    const theirs = localDraftKey({ workspaceId: 3, userId: "user_b" }, "reply:9");
    keep(theirs, { user: "user_b" });
    // Their record under OUR key, too: the user inside the record is checked.
    keep(KEY, { user: "user_b" });
    render(<Editor />);
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(theirs)).toBeNull();
    expect(stored()).toBeNull();
  });

  it("leaves this user's drafts in a shape it does not know — a newer deploy's", () => {
    const newer = localDraftKey(scope, "campaign:12");
    const newerTheirs = localDraftKey({ workspaceId: 3, userId: "user_b" }, "campaign:12");
    for (const [key, user] of [[newer, "user_a"], [newerTheirs, "user_b"]] as const) {
      window.localStorage.setItem(
        key,
        JSON.stringify({ v: 2, user, base: null, savedAt: Date.now(), value: { blocks: [] } }),
      );
    }
    render(<Editor />);
    expect(window.localStorage.getItem(newer)).not.toBeNull();
    expect(window.localStorage.getItem(newerTheirs)).toBeNull();
  });

  it("clearLocalDrafts empties every draft and nothing else", async () => {
    keep(KEY, {});
    keep(localDraftKey({ workspaceId: 4, userId: "user_a" }, "campaign:new"), {});
    window.localStorage.setItem("pb:onboarding-dismissed", "1");
    await clearLocalDrafts();
    expect(Object.keys(window.localStorage)).toEqual(["pb:onboarding-dismissed"]);
  });

  it("an editor open at a clear never writes again, says so, and one opened after it does", async () => {
    render(<Editor />);
    await act(() => clearLocalDrafts());
    type("Typed after the clear");
    expect(stored()).toBeNull();
    // It promises no copy it will not make.
    expect(screen.getByTestId("keeping").textContent).toBe("false");
    cleanup();
    render(<Editor />);
    type("A new sign-in");
    expect(stored()?.value).toBe("A new sign-in");
    expect(screen.getByTestId("keeping").textContent).toBe("true");
  });

  it("another tab's clear seals the editors open in this one, and takes what they wrote", () => {
    render(<Editor />);
    // Written here after the other tab's clear, before its signal arrived.
    type("Thanks");
    expect(stored()?.value).toBe("Thanks");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "pb:drafts-cleared", newValue: String(Date.now()) }),
      );
    });
    expect(stored()).toBeNull();
    expect(screen.getByTestId("keeping").textContent).toBe("false");
    type("Thanks again");
    expect(stored()).toBeNull();
  });
});

describe("the connection", () => {
  it("follows the offline and online events, and says when it is back", () => {
    render(<Editor />);
    expect(screen.getByTestId("online").textContent).toBe("true");
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByTestId("online").textContent).toBe("false");
    expect(reconnects).not.toHaveBeenCalled();
    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.getByTestId("online").textContent).toBe("true");
    expect(reconnects).toHaveBeenCalledTimes(1);
  });
});

describe("storage that refuses", () => {
  /*
    A stand-in store, put on window and taken off again. Not vi.spyOn on
    happy-dom's localStorage: it is a Proxy whose delete trap refuses method
    names, so a restored spy stays put and every later test in a shuffled
    run read a store that threw (seen with --sequence.shuffle, 2 Dec 2026).
  */
  const own = Object.getOwnPropertyDescriptor(window, "localStorage");
  function refuse(method: "getItem" | "setItem") {
    const real = window.localStorage;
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
        throw new DOMException("refused", "QuotaExceededError");
      },
    };
    Object.defineProperty(window, "localStorage", { configurable: true, value: stand });
  }
  function restore() {
    if (own) Object.defineProperty(window, "localStorage", own);
    else Reflect.deleteProperty(window, "localStorage");
  }
  afterEach(restore);

  it("a full or disabled store breaks nothing, and stops promising a copy", () => {
    render(<Editor />);
    refuse("setItem");
    type("Thanks");
    expect(box().value).toBe("Thanks");
    expect(screen.getByTestId("keeping").textContent).toBe("false");
    // And when it works again, so does the promise.
    restore();
    type("Thanks again");
    expect(screen.getByTestId("keeping").textContent).toBe("true");
  });

  it("a refused write still lets the last copy it took be removed", () => {
    render(<Editor />);
    type("Thanks");
    // Full: the next keystroke is not kept, so "Thanks" is what is stored…
    refuse("setItem");
    type("Thanks again");
    restore();
    expect(stored()?.value).toBe("Thanks");
    // …and it is still this editor's, so emptying the box removes it.
    type("");
    expect(stored()).toBeNull();
  });

  it("a store that throws on read offers nothing and still renders", () => {
    keep(KEY, {});
    refuse("getItem");
    render(<Editor />);
    expect(box().value).toBe("");
  });
});

describe("formatKeptTime", () => {
  it("is the time alone today, and the day as well before that", () => {
    const now = new Date(2026, 11, 2, 15, 0).getTime();
    const today = formatKeptTime(new Date(2026, 11, 2, 10, 42).getTime(), now);
    const before = formatKeptTime(new Date(2026, 10, 30, 10, 42).getTime(), now);
    expect(today).toMatch(/10:42/);
    expect(today).not.toMatch(/at/);
    expect(before).toMatch(/30/);
    expect(before).toMatch(/at .*10:42/);
  });
});
