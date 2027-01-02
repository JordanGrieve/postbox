// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import Thread from "../components/mail/Thread";
import type { ContactCard } from "../components/mail/types";
import type { MessageDTO, TicketDTO } from "../lib/serialize";
import { localDraftKey, type DraftScope, type Kept } from "../lib/use-local-draft";
import type { ReplyRefused, ReplySent } from "../app/api/tickets/[id]/reply/route";

/*
  The reply composer's unsent reply, kept on the device (2 Dec 2026). What
  happens to it on a sent reply, a refused one, a dropped connection, and on
  coming back to a conversation that has or has not moved on.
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

/** The reply route's answer to a sent reply, by the field Thread reads. */
const SENT = { emailSent: true } satisfies Pick<ReplySent, "emailSent">;

const message = (id: number, body: string) =>
  ({
    id,
    direction: "inbound",
    body,
    sentAtIso: "2026-12-02T09:12:00.000Z",
    deliveryStatus: null,
    files: [],
  }) satisfies MessageDTO;

const FIRST = message(41, "Do you deliver on Saturdays?");
const SECOND = message(42, "Actually, Sunday works too.");

let online = true;

/* The two browser APIs Thread and the shared Modal reach for, stood in and
   put back after each test: happy-dom's matchMedia and <dialog> fall short. */
const realMatchMedia = window.matchMedia;
const realShowModal = HTMLDialogElement.prototype.showModal;
const realClose = HTMLDialogElement.prototype.close;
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

function thread(messages: MessageDTO[]) {
  return (
    <Thread
      ticket={ticket}
      messages={messages}
      fromAddress="Open Door Bakery <replies@postbox.help>"
      contact={contact}
      notes={[]}
      addNote={vi.fn()}
      deleteNote={vi.fn()}
      backHref="/inbox"
      canAttach
      draftScope={scope}
    />
  );
}

function show(messages: MessageDTO[] = [FIRST]) {
  return render(thread(messages));
}

/** Press the Discard button, then answer the confirmation it opens. */
function discard(answer: "Discard" | "Cancel") {
  fireEvent.click(screen.getByRole("button", { name: "Discard my unsent reply" }));
  const dialog = screen.getByRole("dialog", { name: "Discard your unsent reply?" });
  fireEvent.click(within(dialog).getByRole("button", { name: answer }));
}

function keepReply(text: string, base: string) {
  window.localStorage.setItem(
    KEY,
    JSON.stringify({ v: 1, user: scope.userId, base, savedAt: Date.now() - 60_000, value: text } satisfies Kept),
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
  window.matchMedia = () => narrow;
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.matchMedia = realMatchMedia;
  HTMLDialogElement.prototype.showModal = realShowModal;
  HTMLDialogElement.prototype.close = realClose;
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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(SENT), { status: 201 })));
    show();
    fireEvent.change(box(), { target: { value: "Yes, we deliver on Saturdays." } });
    fireEvent.click(send());
    await vi.waitFor(() => expect(said("status", /Reply sent/)).toBeTruthy());
    // Waited for: the copy goes in an effect, which React runs just after the
    // words are on the page. A busy machine looked in between (2 Jan 2027).
    await vi.waitFor(() => expect(kept()).toBeNull());
  });

  it("is kept when the server refuses or fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Bad gateway", { status: 502 })));
    show();
    fireEvent.change(box(), { target: { value: "Yes, we deliver on Saturdays." } });
    fireEvent.click(send());
    // A server error with no reason may have followed a reply that went.
    await vi.waitFor(() => expect(said("alert", /couldn’t tell whether your reply was sent/)).toBeTruthy());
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

  it("Discard my unsent reply asks first, and Cancel keeps it", () => {
    keepReply("Yes, Saturdays.", "41");
    show([FIRST, SECOND]);
    discard("Cancel");
    expect(kept()?.value).toBe("Yes, Saturdays.");
    expect(screen.getByRole("button", { name: "Put my reply back" })).toBeTruthy();
  });

  it("Discard, confirmed, throws it away and puts the keyboard in the box", async () => {
    keepReply("Yes, Saturdays.", "41");
    show([FIRST, SECOND]);
    discard("Discard");
    expect(box().value).toBe("");
    expect(box().readOnly).toBe(false);
    expect(kept()).toBeNull();
    // The buttons are gone; focus is not left on <body>.
    await vi.waitFor(() => expect(document.activeElement).toBe(box()));
  });

  it("a new message arriving does not re-date a reply nobody touched", () => {
    const { rerender } = show([FIRST]);
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    expect(kept()?.base).toBe("41");
    // The customer writes again while the reply sits there untouched…
    rerender(thread([FIRST, SECOND]));
    // …so it is still a reply to 41, and coming back would ask.
    expect(kept()?.base).toBe("41");
  });
});

describe("typing while it sends", () => {
  it("keeps what was added, without the part that went, and says it is unsent", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (answer = r))));
    show();
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    fireEvent.click(send());
    await vi.waitFor(() => expect(send().textContent).toContain("Sending…"));
    fireEvent.change(box(), { target: { value: "Yes, Saturdays. PS the van is blue." } });
    await act(async () => {
      answer(new Response(JSON.stringify(SENT), { status: 201 }));
    });
    await vi.waitFor(() => expect(said("status", /Reply sent/)).toBeTruthy());
    expect(box().value).toBe("PS the van is blue.");
    expect(said("status", /typed while it sent, and hasn’t been sent/)).toBeTruthy();
    expect(kept()?.value).toBe("PS the van is blue.");
  });

  /*
    CodeRabbit on #56: the part that went was taken out whenever the box
    still started with it. "Yes" sent, then "Yesterday works" pasted over it,
    left "terday works"; and an edit near the start kept words that went
    while saying none of it had been sent.
  */
  const appendedNote = /^Reply sent\. This conversation is now in Done\. What’s in the box now was typed while it sent, and hasn’t been sent\.$/;
  const changedNote = /^Reply sent\. This conversation is now in Done\. What’s in the box now was changed while it sent, and may include words that were already sent\.$/;

  /**
   * Sends `sent`, makes each edit while it goes, and returns what is said
   * once it has gone. An edit with a selection comes as a browser makes it:
   * beforeinput with that selection in place, then the change. One with
   * none comes as from a keyboard that sends no beforeinput.
   */
  async function editWhileSending(
    sent: string,
    edits: [next: string, selection: [number, number] | null][],
  ): Promise<string> {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (answer = r))));
    show();
    fireEvent.change(box(), { target: { value: sent } });
    fireEvent.click(send());
    await vi.waitFor(() => expect(send().textContent).toContain("Sending…"));
    for (const [next, selection] of edits) {
      if (selection) {
        box().setSelectionRange(...selection);
        fireEvent(box(), new InputEvent("beforeinput", { bubbles: true, cancelable: true }));
      }
      fireEvent.change(box(), { target: { value: next } });
    }
    await act(async () => {
      answer(new Response(JSON.stringify(SENT), { status: 201 }));
    });
    const notice = await vi.waitFor(() => {
      const found = said("status", /Reply sent/);
      expect(found).toBeTruthy();
      return found;
    });
    return notice?.textContent ?? "";
  }

  it("keeps a reply pasted over the one that went whole, though it starts the same", async () => {
    expect(await editWhileSending("Yes", [["Yesterday works", [0, 3]]])).toMatch(changedNote);
    expect(box().value).toBe("Yesterday works");
    expect(kept()?.value).toBe("Yesterday works");
  });

  it("keeps it whole when the end of what went was rubbed out and typed over", async () => {
    // With no beforeinput, the first character each edit changed is what
    // shows the "s" of "Yes" went before "sterday works" was typed.
    expect(await editWhileSending("Yes", [["Ye", null], ["Yesterday works", null]])).toMatch(changedNote);
    expect(box().value).toBe("Yesterday works");
  });

  it("keeps it whole when what was typed at the end runs on from the last word", async () => {
    // Every key at the end, so each edit was an addition; but "terday works"
    // alone is not what anybody wrote (the branch's review).
    expect(await editWhileSending("Yes", [["Yesterday works", [3, 3]]])).toMatch(changedNote);
    expect(box().value).toBe("Yesterday works");
    // Nor is "’t make it." alone (CodeRabbit on #56), or anything else glued
    // on: it changes what went, whatever is on either side of the join.
    for (const [went, tail] of [
      ["I can", "’t make it."],
      ["I can", "'t make it."],
      ["I can", ", and Saturday."],
      ["See you at 3", ":30."],
      ["Yes,", "and Saturday."],
      ["to-", "morrow works."],
      ["I can'", "t make it."],
    ]) {
      cleanup();
      window.localStorage.clear();
      const now = `${went}${tail}`;
      expect(await editWhileSending(went, [[now, [went.length, went.length]]]), now).toMatch(changedNote);
      expect(box().value, now).toBe(now);
    }
    // After a space or a full stop it is a new sentence, and still taken out.
    cleanup();
    window.localStorage.clear();
    expect(await editWhileSending("Yes.", [["Yes.Saturdays too.", [4, 4]]])).toMatch(appendedNote);
    expect(box().value).toBe("Saturdays too.");
    cleanup();
    window.localStorage.clear();
    expect(await editWhileSending("I can", [["I can come too.", [5, 5]]])).toMatch(appendedNote);
    expect(box().value).toBe("come too.");
    // A new line is a break too: Enter writes one in this box, so a PS on
    // its own line is the likeliest addition of all (the fix's review).
    cleanup();
    window.localStorage.clear();
    expect(await editWhileSending("Thanks", [["Thanks\n\nPS the van is blue.", [6, 6]]])).toMatch(appendedNote);
    expect(box().value).toBe("PS the van is blue.");
  });

  it("keeps the box whole after an edit near the start, and does not call it unsent", async () => {
    // What this pins is the wording: the box was whole before as well, and
    // said none of it had been sent.
    expect(await editWhileSending("Yes, Saturdays.", [["Oh, Yes, Saturdays.", [0, 0]]])).toMatch(changedNote);
    expect(box().value).toBe("Oh, Yes, Saturdays.");
  });

  it("still takes out the part that went when the edit was typed at its end", async () => {
    const sent = "Yes, Saturdays.";
    expect(
      await editWhileSending(sent, [[`${sent} PS the van is blue.`, [sent.length, sent.length]]]),
    ).toMatch(appendedNote);
    expect(box().value).toBe("PS the van is blue.");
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
    // No answer is not "not sent": it may have gone, with only the answer
    // lost, so it never says it wasn't (release review, 3 Dec 2026).
    await vi.waitFor(() =>
      expect(said("alert", /You’re offline, so we couldn’t tell whether your reply was sent/)).toBeTruthy(),
    );
    expect(said("alert", /hasn’t been sent/)).toBeUndefined();
    expect(box().value).toBe("Yes, Saturdays.");
    expect(kept()?.value).toBe("Yes, Saturdays.");

    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(said("alert", /offline/)).toBeUndefined();
    expect(
      said("alert", /back online\. We couldn’t tell whether your reply was sent\. Check the conversation for it before sending again/),
    ).toBeTruthy();
    // Nothing went out by itself: one attempt, the one that was pressed.
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  /*
    CodeRabbit on #56: the first reconnect said to check the conversation,
    and forgot why. A second drop and return then said "Your reply is ready
    to send" about a reply that may already have reached the customer, and
    any other notice could replace the warning the same way.
  */
  it("keeps saying to check the conversation, across reconnects and notices, until another send", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    const { rerender } = show();
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    fireEvent.click(send());
    await vi.waitFor(() => expect(said("alert", /couldn’t tell whether your reply was sent/)).toBeTruthy());

    const reconnect = () => {
      online = false;
      act(() => {
        window.dispatchEvent(new Event("offline"));
      });
      online = true;
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
    };
    // Either region, either wording: what matters is that it is still said.
    const check = /Check the conversation for (it|your reply) before sending/;
    const warned = () => said("alert", check) ?? said("status", check);
    reconnect();
    expect(warned()).toBeTruthy();
    reconnect();
    expect(warned(), "a second reconnect took the warning away").toBeTruthy();
    expect(said("status", /ready to send/)).toBeUndefined();
    // The customer writes again: that is announced elsewhere, never instead.
    rerender(thread([FIRST, SECOND]));
    expect(warned(), "a new message took the warning away").toBeTruthy();

    // A different failure is said beside it, never instead (the branch's
    // review: "Couldn't mark this as done." used to replace it).
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad gateway</html>", { status: 502 })));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mark as done" }));
    });
    expect(said("alert", /Couldn't mark this as done\./)).toBeTruthy();
    expect(warned(), "a failed Mark as done took the warning away").toBeTruthy();

    // A send the route refused, before sending anything, settles nothing
    // about the first one (the review's second pass).
    const busy = "Too many replies at once — try again in a minute.";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: busy } satisfies ReplyRefused), { status: 429 })));
    fireEvent.click(send());
    await vi.waitFor(() => expect(said("alert", /Too many replies at once/)).toBeTruthy());
    expect(warned(), "a refused retry took the warning away").toBeTruthy();

    // A send that went settles it: the warning goes.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(SENT), { status: 201 })));
    fireEvent.click(send());
    await vi.waitFor(() => expect(said("status", /Reply sent/)).toBeTruthy());
    expect(warned()).toBeUndefined();
  });

  /*
    CodeRabbit on #56: whether the reply was kept was read when it was SENT.
    Another tab signing out while it went clears the copy and stops this box
    keeping one, and the failure still said "It’s kept on this device".
  */
  it("does not say the reply is kept when another tab signed out while it went", async () => {
    let fail!: () => void;
    vi.stubGlobal("fetch", vi.fn(
      () =>
        new Promise<Response>((_, reject) => {
          fail = () => reject(new TypeError("Failed to fetch"));
        }),
    ));
    show();
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    expect(kept()?.value).toBe("Yes, Saturdays.");
    fireEvent.click(send());
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pb:drafts-cleared", newValue: String(Date.now()) }));
    });
    expect(kept()).toBeNull();
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    await act(async () => fail());
    const alert = await vi.waitFor(() => {
      const found = said("alert", /You’re offline, so we couldn’t tell whether your reply was sent/);
      expect(found).toBeTruthy();
      return found;
    });
    // It says the reply is NOT kept, so a reload would lose it (CodeRabbit on #56).
    expect(alert?.textContent).toBe(
      "You’re offline, so we couldn’t tell whether your reply was sent. It isn’t kept on this device. When you’re back online, check the conversation for it before sending again. Keep this page open.",
    );
    expect(box().value).toBe("Yes, Saturdays.");
  });

  it("online, no answer does not claim the reply was not sent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    show();
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    fireEvent.click(send());
    await vi.waitFor(() =>
      expect(said("alert", /We couldn’t tell whether your reply was sent\. Check the conversation/)).toBeTruthy(),
    );
    expect(said("alert", /Couldn't send your reply/)).toBeUndefined();
    expect(box().value).toBe("Yes, Saturdays.");
  });

  it("a refusal that was not about the connection is still there when it comes back", async () => {
    const paused = "Postbox has paused sending from this workspace.";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: paused } satisfies ReplyRefused), { status: 403 })));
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

/*
  CodeRabbit on #56: with nowhere to keep it (signed out in another tab), a
  failed send never said that a reload would lose the reply. Signing out
  answers the send with a 401, which said only "Unauthorized".
*/
describe("a failed send", () => {
  const noAnswer = () => {
    throw new TypeError("Failed to fetch");
  };
  const unsure = "We couldn’t tell whether your reply was sent\\. Check the conversation for it before sending again\\.";
  const failedSends: { what: string; offline: boolean; answer: () => Response; kept: RegExp; unkept: RegExp }[] = [
    {
      what: "no answer",
      offline: false,
      answer: noAnswer,
      kept: new RegExp(`^${unsure}$`),
      unkept: new RegExp(`^${unsure} Keep this page open\\.$`),
    },
    {
      what: "no answer, offline",
      offline: true,
      answer: noAnswer,
      kept: /^You’re offline, so we couldn’t tell whether your reply was sent\. It’s kept on this device\. When you’re back online, check the conversation for it before sending again\.$/,
      unkept: /^You’re offline, so we couldn’t tell whether your reply was sent\. It isn’t kept on this device\. When you’re back online, check the conversation for it before sending again\. Keep this page open\.$/,
    },
    {
      what: "a 500 page",
      offline: false,
      answer: () => new Response("<html>Internal error</html>", { status: 500 }),
      kept: new RegExp(`^${unsure}$`),
      unkept: new RegExp(`^${unsure} Keep this page open\\.$`),
    },
    {
      // What app/api/tickets/[id]/reply/route.ts answers once the session is gone.
      what: "a 401",
      offline: false,
      answer: () => new Response(JSON.stringify({ error: "Unauthorized" } satisfies ReplyRefused), { status: 401 }),
      kept: /^Unauthorized$/,
      unkept: /^Unauthorized\. Keep this page open\.$/,
    },
  ];

  /** Sends "Yes, Saturdays." and gets `answer`; returns what the alert says. */
  async function failSend(
    answer: () => Response,
    { signOutElsewhere, offline }: { signOutElsewhere: boolean; offline: boolean },
  ): Promise<string> {
    vi.stubGlobal("fetch", vi.fn(async () => answer()));
    show();
    fireEvent.change(box(), { target: { value: "Yes, Saturdays." } });
    if (signOutElsewhere) {
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key: "pb:drafts-cleared", newValue: String(Date.now()) }));
      });
    }
    expect(kept() === null, "kept on the device").toBe(signOutElsewhere);
    if (offline) {
      online = false;
      act(() => {
        window.dispatchEvent(new Event("offline"));
      });
    }
    await act(async () => {
      fireEvent.click(send());
    });
    const alert = await vi.waitFor(() => {
      const found = said("alert", /tell whether|Unauthorized/);
      expect(found).toBeTruthy();
      return found;
    });
    expect(box().value).toBe("Yes, Saturdays.");
    return alert?.textContent ?? "";
  }

  function reset() {
    cleanup();
    window.localStorage.clear();
    online = true;
  }

  it("with nowhere to keep the reply, says to keep the page open", async () => {
    for (const { what, offline, answer, unkept } of failedSends) {
      expect(await failSend(answer, { signOutElsewhere: true, offline }), what).toMatch(unkept);
      reset();
    }
  });

  it("while the reply is kept, says what it said before", async () => {
    for (const { what, offline, answer, kept: says } of failedSends) {
      expect(await failSend(answer, { signOutElsewhere: false, offline }), what).toMatch(says);
      reset();
    }
  });

  it("still says to keep the page open once it is back online, only when nothing is kept", async () => {
    const back = "You’re back online\\. We couldn’t tell whether your reply was sent\\. Check the conversation for it before sending again\\.";
    for (const [signOutElsewhere, says] of [
      [true, new RegExp(`^${back} Keep this page open\\.$`)],
      [false, new RegExp(`^${back}$`)],
    ] as const) {
      await failSend(noAnswer, { signOutElsewhere, offline: true });
      online = true;
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      expect(said("alert", /back online/)?.textContent, String(signOutElsewhere)).toMatch(says);
      reset();
    }
  });

  it("says it once when a refusal follows a send it could not tell about", async () => {
    await failSend(noAnswer, { signOutElsewhere: true, offline: false });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Unauthorized" } satisfies ReplyRefused), { status: 401 })),
    );
    await act(async () => {
      fireEvent.click(send());
    });
    const alert = await vi.waitFor(() => {
      const found = said("alert", /Unauthorized/);
      expect(found).toBeTruthy();
      return found;
    });
    expect(alert?.textContent).toMatch(new RegExp(`^Unauthorized\\. ${unsure} Keep this page open\\.$`));
  });

  it("ends a kept refusal as a sentence when the warning follows it", async () => {
    // Kept throughout: a session that ended without the sign-out signal
    // answers the retry with a 401 and leaves the box keeping (the branch's
    // second review: "Unauthorized We couldn't tell…").
    await failSend(noAnswer, { signOutElsewhere: false, offline: false });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Unauthorized" } satisfies ReplyRefused), { status: 401 })),
    );
    await act(async () => {
      fireEvent.click(send());
    });
    const alert = await vi.waitFor(() => {
      const found = said("alert", /Unauthorized/);
      expect(found).toBeTruthy();
      return found;
    });
    expect(alert?.textContent).toMatch(new RegExp(`^Unauthorized\\. ${unsure}$`));
  });

  it("says it at the end when only the refusal says it", async () => {
    // Kept when it could not tell, so that said nothing; signed out in
    // another tab before the retry, so the refusal does (the branch's review:
    // the advice landed between the two).
    await failSend(noAnswer, { signOutElsewhere: false, offline: false });
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pb:drafts-cleared", newValue: String(Date.now()) }));
    });
    expect(kept()).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Unauthorized" } satisfies ReplyRefused), { status: 401 })),
    );
    await act(async () => {
      fireEvent.click(send());
    });
    const alert = await vi.waitFor(() => {
      const found = said("alert", /Unauthorized/);
      expect(found).toBeTruthy();
      return found;
    });
    expect(alert?.textContent).toMatch(new RegExp(`^Unauthorized\\. ${unsure} Keep this page open\\.$`));
  });
});
