// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import Composer from "../app/(dashboard)/newsletters/Composer";
import {
  authoredFields,
  campaignVersion,
  emptyDraft,
  type AudienceJson,
  type AuthoredFields,
  type CampaignJson,
  type CampaignRowDTO,
} from "../app/(dashboard)/newsletters/composer-model";
import { DEFAULT_TEMPLATE_KEY, TEMPLATE_KEYS, TEMPLATE_LABELS } from "../lib/newsletter";
import { localDraftKey, type DraftScope } from "../lib/use-local-draft";
import type { Campaign } from "../db/schema";
import type {
  AbortResult,
  CampaignSummary,
  MaterialiseResult,
  RecipientBreakdown,
  requeueFailedRecipients,
} from "../lib/campaign-send";
import type { CampaignHealth } from "../lib/campaign-health";
import type { SweepSummary } from "../lib/campaign-cron";
import type { AudienceSelection } from "../lib/newsletter";

/*
  What each route sends, built from what it passes to json(). The fake
  fetch's json() takes unknown, so until 3 Dec 2026 a fixture could say
  anything: a recipients breakdown with two statuses that do not exist, and
  without three that do, passed for as long as nothing read them. Every body
  below is checked with `satisfies` against one of these.

  Partial at the top level only: a fixture leaves out what these tests do
  not read (`health`, `ok`), but whatever it does give is checked whole.
*/

/** What JSON makes of a value: a Date arrives as its ISO string. */
type Wire<T> = T extends Date
  ? string
  : T extends readonly (infer U)[]
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

type CampaignRow = Wire<Campaign>;
/** GET /api/campaigns/:id */
type CampaignBody = { campaign: CampaignRow; recipients: RecipientBreakdown; health: CampaignHealth };
/** POST /api/campaigns, PATCH /api/campaigns/:id, DELETE /api/campaigns/:id/schedule */
type SavedBody = { ok: true; campaign: CampaignRow };
/** POST /api/campaigns/:id/schedule */
type ScheduledBody = SavedBody & { immediate: boolean; sent: Wire<SweepSummary> | null };
/** GET /api/campaigns */
type ListBody = { campaigns: Wire<CampaignSummary>[] };
/** POST /api/campaigns/:id/duplicate */
type DuplicatedBody = { ok: true; campaign: Pick<CampaignRow, "id" | "name"> };
/** GET /api/campaigns/:id/audience */
type PreviewBody = { recipientCount: number } & Pick<AudienceSelection, "candidateCount" | "skipped" | "skippedTotal">;
/** POST /api/campaigns/:id/audience */
type QueuedBody = { ok: true } & Pick<MaterialiseResult, "inserted" | "total"> &
  Pick<AudienceSelection, "skipped" | "skippedTotal">;
/** POST /api/campaigns/:id/abort */
type AbortedBody = { ok: true } & Pick<AbortResult, "stopped" | "alreadySent">;
/** POST /api/campaigns/:id/requeue */
type RequeuedBody = { ok: true } & Extract<Awaited<ReturnType<typeof requeueFailedRecipients>>, { requeued: number }>;
/** Every refusal. */
type ErrorBody = { error: string };

/** A campaign with no recipient rows yet: what the route sends, never null. */
const none = { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0, unanswered: 0 } satisfies RecipientBreakdown;

/*
  The newsletter composer's unsaved changes, kept on the device (2 Dec 2026).
  It has never autosaved to the server and still does not; what it no longer
  does is lose a campaign to a reload, a server error or a dropped
  connection.
*/

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/newsletters/write",
  useSearchParams: () => new URLSearchParams(),
}));

const scope = { workspaceId: 12, userId: "user_bakery_owner" } satisfies DraftScope;
const NEW_KEY = localDraftKey(scope, "campaign:new");
const KEY_7 = localDraftKey(scope, "campaign:7");

const server = {
  id: 7,
  workspaceId: scope.workspaceId,
  name: "Christmas orders are open",
  subject: "Order by the 12th",
  preheader: null,
  templateKey: DEFAULT_TEMPLATE_KEY,
  body: "Our Christmas range is here.",
  listId: null,
  heroImageUrl: null,
  heroImageAlt: null,
  products: null,
  status: "draft",
  recipientCount: 0,
  scheduledAt: null,
  importSource: null,
  importSourceId: null,
  createdAt: "2026-12-01T08:00:00.000Z",
  updatedAt: "2026-12-02T08:00:00.000Z",
  sentAt: null,
} satisfies CampaignJson & CampaignRow;

const mine = {
  ...authoredFields(emptyDraft()),
  name: "Spring menu",
  subject: "New loaves",
  body: "Hello all.",
} satisfies AuthoredFields;

function keepCampaign(key: string, value: AuthoredFields, base: string | null) {
  window.localStorage.setItem(
    key,
    JSON.stringify({ v: 1, user: scope.userId, base, savedAt: Date.now() - 60_000, value }),
  );
}

const kept = (key: string): { value: AuthoredFields; base: string | null } | null => {
  const raw = window.localStorage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
};
const draftKeys = () => Object.keys(window.localStorage).filter((k) => k.startsWith("pb:draft:"));

type Handler = (init?: RequestInit) => Response | Promise<Response>;

/** fetch, answered by "METHOD path". Anything not listed is a 404. */
function serve(routes: Record<string, Handler>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const handler = routes[`${init?.method ?? "GET"} ${url}`];
    return handler ? handler(init) : new Response(JSON.stringify({ error: "Not here" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const row = {
  id: 7,
  name: server.name,
  subject: server.subject,
  status: "draft",
  listId: null,
  listName: null,
  recipientCount: 0,
  updatedAtIso: server.updatedAt,
  sentAtIso: null,
} satisfies CampaignRowDTO;

function show(
  initialOpenId: number | null = null,
  {
    rail = false,
    campaigns = [] as CampaignRowDTO[],
    postalAddress = null as string | null,
  } = {},
) {
  render(
    <Composer
      initialCampaigns={campaigns}
      initialOpenId={initialOpenId}
      showRail={rail}
      workspaceName="Open Door Bakery"
      legalName={null}
      postalAddress={postalAddress}
      brandAccentHex={null}
      brandSignOff={null}
      brandLogo={null}
      appUrl="https://postbox.help"
      viewerEmail="hello@opendoorbakery.co.uk"
      recipientsPerSweep={250}
      welcomeEnabled
      draftScope={scope}
    />,
  );
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const said = (role: "status" | "alert", pattern: RegExp) =>
  screen.getAllByRole(role).find((r) => pattern.test(r.textContent ?? ""));

function fill() {
  fireEvent.change(field("Campaign name"), { target: { value: "Spring menu" } });
  fireEvent.change(field("Subject line"), { target: { value: "New loaves" } });
  fireEvent.change(field("Message"), { target: { value: "Hello all." } });
}

/** Press Discard, then answer the confirmation it opens. */
function discard(answer: "Discard" | "Cancel") {
  fireEvent.click(screen.getByRole("button", { name: "Discard my unsaved changes" }));
  const dialog = screen.getByRole("dialog", { name: "Discard your unsaved changes?" });
  fireEvent.click(within(dialog).getByRole("button", { name: answer }));
}

let online = true;
// happy-dom's <dialog> lacks what the shared Modal calls; stood in, put back.
const realShowModal = HTMLDialogElement.prototype.showModal;
const realClose = HTMLDialogElement.prototype.close;

beforeEach(() => {
  online = true;
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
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
  HTMLDialogElement.prototype.showModal = realShowModal;
  HTMLDialogElement.prototype.close = realClose;
  window.localStorage.clear();
});

describe("a new campaign", () => {
  it("is kept on this device while it is unsaved", () => {
    serve({});
    show();
    fill();
    expect(kept(NEW_KEY)?.value).toMatchObject({ name: "Spring menu", subject: "New loaves", body: "Hello all." });
  });

  it("comes back after a reload, unsaved, and says so", () => {
    serve({});
    keepCampaign(NEW_KEY, mine, null);
    show();
    expect(field("Campaign name").value).toBe("Spring menu");
    expect(field("Message").value).toBe("Hello all.");
    expect(said("status", /unsaved changes from .* are back/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Create draft" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("is removed once the server confirms the save — under its old key and its new one", async () => {
    serve({
      "POST /api/campaigns": () => json({ ok: true, campaign: { ...server, id: 9, name: "Spring menu" } } satisfies SavedBody, 201),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
    });
    show();
    fill();
    expect(draftKeys()).toEqual([NEW_KEY]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    await vi.waitFor(() => expect(said("status", /^Saved$/)).toBeTruthy());
    expect(draftKeys()).toEqual([]);
  });


  /*
    Release review, 3 Dec 2026. A server error is not a refusal: the create
    may have happened, with a crash or a gateway timeout after it. "Try
    saving again" was a second POST, and a second campaign.
  */
  it("through a server error, says it cannot tell whether it was created, and keeps it", async () => {
    const fetchMock = serve({
      "POST /api/campaigns": () => new Response("<html>Bad gateway</html>", { status: 502 }),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
    });
    show();
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    const alert = said("alert", /We couldn’t tell whether this draft was created\. Check the campaign list for it before you create it again\. Your changes are kept on this device\./);
    expect(alert, "it did not say to look first, and that the work is safe").toBeTruthy();
    expect(said("alert", /try saving again|reach the server/)).toBeUndefined();
    expect(kept(NEW_KEY)?.value.body).toBe("Hello all.");
    // The list is read again, so the one to look at is up to date.
    const listed = fetchMock.mock.calls.filter(([url, init]) => url === "/api/campaigns" && init?.method === undefined);
    expect(listed).toHaveLength(1);
  });

  /*
    CodeRabbit on #56: the failure said the changes were kept from what was
    true when the save STARTED. Another tab signing out meanwhile clears them
    and stops this editor keeping any, so the promise was false.
  */
  it("does not say the changes are kept when another tab signed out while it saved", async () => {
    for (const failure of [
      () => new Response("<html>Bad gateway</html>", { status: 502 }),
      () => {
        throw new TypeError("Failed to fetch");
      },
    ]) {
      let answer!: () => void;
      serve({
        "POST /api/campaigns": () =>
          new Promise<Response>((resolve, reject) => {
            answer = () => {
              try {
                resolve(failure());
              } catch (err) {
                reject(err);
              }
            };
          }),
        "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      });
      show();
      fill();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
      });
      act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", { key: "pb:drafts-cleared", newValue: String(Date.now()) }),
        );
      });
      expect(kept(NEW_KEY)).toBeNull();
      await act(async () => answer());
      const alert = await vi.waitFor(() => {
        const found = said("alert", /couldn’t tell|reach the server/i);
        expect(found).toBeTruthy();
        return found;
      });
      expect(alert?.textContent, alert?.textContent ?? "").not.toMatch(/kept on this device/);
      // Nothing is kept, so a reload would lose them, and it says so
      // (CodeRabbit on #56).
      expect(alert?.textContent, alert?.textContent ?? "").toMatch(/Keep this page open\.$/);
      expect(field("Message").value).toBe("Hello all.");
      cleanup();
    }
  });

  it("through a refusal with a reason, shows the reason", async () => {
    serve({
      "POST /api/campaigns": () => json({ error: "That audience list doesn't exist." } satisfies ErrorBody, 404),
    });
    show();
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    expect(said("alert", /^That audience list doesn't exist\.$/)).toBeTruthy();
  });
});

describe("offline, then online", () => {
  it("a save that failed offline is never made again by itself, and the work stays kept", async () => {
    /*
      Release review, 3 Dec 2026: it used to be. But a request that failed
      may have landed with only its answer lost, so a second POST made a
      second campaign, and an unattended PATCH could replace a colleague's
      newer save. Coming back online now says so and leaves the save to the
      person; the kept copy holds the work meanwhile.
    */
    let up = false;
    const fetchMock = serve({
      "POST /api/campaigns": () => {
        if (!up) throw new TypeError("Failed to fetch");
        return json({ ok: true, campaign: { ...server, id: 9, name: "Spring menu" } } satisfies SavedBody, 201);
      },
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
    });
    show();
    fill();
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(said("status", /You’re offline\. Your changes are kept on this device/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    // A first save: the campaign may exist now, so it never says "save
    // again" (the branch's review; it said so until 3 Dec 2026).
    expect(
      said("alert", /You’re offline, so we couldn’t tell whether this draft was created\. When you’re back online, check the campaign list for it before you create it again\. Your changes are kept on this device\./),
    ).toBeTruthy();
    expect(said("alert", /save again/)).toBeUndefined();
    expect(kept(NEW_KEY)?.value.name).toBe("Spring menu");

    up = true;
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(
      said("alert", /back online\. We couldn’t tell whether this draft was created\. Check the campaign list for it before you create it again/),
    ).toBeTruthy();
    expect(said("status", /Save the draft/)).toBeUndefined();
    const posts = fetchMock.mock.calls.filter(([url, init]) => url === "/api/campaigns" && init?.method === "POST");
    expect(posts, "the composer saved again by itself").toHaveLength(1);
    expect(kept(NEW_KEY)?.value.name, "the kept copy went before a confirmed save").toBe("Spring menu");
  });

  it("does not save again by itself after a failure while online — it may have landed", async () => {
    const fetchMock = serve({
      "POST /api/campaigns": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    show();
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    expect(
      said("alert", /^We couldn’t tell whether this draft was created\. Check the campaign list for it before you create it again\. Your changes are kept on this device\.$/),
    ).toBeTruthy();
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    const posts = fetchMock.mock.calls.filter(([url, init]) => url === "/api/campaigns" && init?.method === "POST");
    expect(posts).toHaveLength(1);
  });

  it("does not save by itself when nothing was waiting to be saved", async () => {
    const fetchMock = serve({});
    show();
    fill();
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(said("status", /back online/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("an opened campaign", () => {
  function serveCampaign(campaign: CampaignRow) {
    return serve({
      "GET /api/campaigns/7": () => json({ campaign, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": () => json({ error: "Not counted in this test" } satisfies ErrorBody, 500),
    });
  }

  it("puts kept changes straight back when nobody has saved it since", async () => {
    serveCampaign(server);
    keepCampaign(KEY_7, { ...mine, name: "Christmas orders (my edit)" }, campaignVersion(server));
    await act(async () => show(7));
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Christmas orders (my edit)"));
    expect(said("status", /are back/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: /never saved/ })).toBeNull();
  });

  it("asks, and waits, when it has changed since the changes were made", async () => {
    serveCampaign(server);
    keepCampaign(
      KEY_7,
      { ...mine, name: "Christmas orders (my edit)" },
      campaignVersion({ status: "draft", updatedAt: "2026-12-01T10:00:00.000Z" }),
    );
    await act(async () => show(7));
    const question = await vi.waitFor(() =>
      screen.getByRole("group", { name: /never saved, and it has changed since/ }),
    );
    // What differs, by field — not a slice of a body that may not have changed.
    expect(question.textContent).toContain(
      "Changed on this device: campaign name, subject line and message.",
    );
    // The server's copy is what is on screen, and nothing can be typed over it yet.
    expect(field("Campaign name").value).toBe("Christmas orders are open");
    expect(field("Campaign name").disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Use my unsaved changes" }));
    expect(field("Campaign name").value).toBe("Christmas orders (my edit)");
    expect(field("Campaign name").disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement).disabled).toBe(false);
  });

  /*
    CodeRabbit on #56: with nowhere to keep them (signed out in another tab),
    a failed save of an opened campaign said "check your connection and
    retry", or gave the route's reason alone, and never that a reload would
    lose the changes. The review of the fix: signing out answers the save
    with a 401, which still said only "Unauthorized".
  */
  const failedSaves: { what: string; answer: () => Response; kept: RegExp; unkept: RegExp }[] = [
    {
      what: "no answer",
      answer: () => {
        throw new TypeError("Failed to fetch");
      },
      kept: /^Couldn’t reach the server\. Your changes are kept on this device — try saving again\.$/,
      unkept: /^Couldn’t reach the server\. Keep this page open and try saving again\.$/,
    },
    {
      // 500 itself, so the line between "try again" and "refused" is pinned.
      what: "a 500 page",
      answer: () => new Response("<html>Internal error</html>", { status: 500 }),
      kept: /^Couldn’t save this campaign\. Your changes are kept on this device — try saving again\.$/,
      unkept: /^Couldn’t save this campaign\. Keep this page open and try saving again\.$/,
    },
    {
      // What app/api/campaigns/[id]/route.ts answers once the session is gone.
      what: "a 401",
      answer: () => json({ error: "Unauthorized" } satisfies ErrorBody, 401),
      kept: /^Unauthorized$/,
      unkept: /^Unauthorized\. Keep this page open\.$/,
    },
  ];

  async function failSave(answer: () => Response, { signOutElsewhere }: { signOutElsewhere: boolean }) {
    serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": () => json({ error: "Not counted in this test" } satisfies ErrorBody, 500),
      "PATCH /api/campaigns/7": async () => answer(),
    });
    await act(async () => show(7));
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Christmas orders are open"));
    if (signOutElsewhere) {
      act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", { key: "pb:drafts-cleared", newValue: String(Date.now()) }),
        );
      });
    }
    fireEvent.change(field("Campaign name"), { target: { value: "Christmas orders (my edit)" } });
    expect(kept(KEY_7) === null, "kept on the device").toBe(signOutElsewhere);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    });
    const alert = await vi.waitFor(() => {
      const found = said("alert", /save|reach the server|unauthorized/i);
      expect(found).toBeTruthy();
      return found;
    });
    expect(field("Campaign name").value).toBe("Christmas orders (my edit)");
    return alert?.textContent ?? "";
  }

  it("a failed save with nowhere to keep the changes says to keep the page open", async () => {
    for (const { what, answer, unkept } of failedSaves) {
      expect(await failSave(answer, { signOutElsewhere: true }), what).toMatch(unkept);
      cleanup();
      window.localStorage.clear();
    }
  });

  it("a failed save while the changes are kept says so, or gives the refusal alone", async () => {
    for (const { what, answer, kept: says } of failedSaves) {
      expect(await failSave(answer, { signOutElsewhere: false }), what).toMatch(says);
      cleanup();
      window.localStorage.clear();
    }
  });

  it("Discard my unsaved changes keeps the server's copy and forgets the kept one", async () => {
    serveCampaign(server);
    keepCampaign(KEY_7, mine, campaignVersion({ status: "draft", updatedAt: "2026-12-01T10:00:00.000Z" }));
    await act(async () => show(7));
    await vi.waitFor(() => screen.getByRole("button", { name: "Discard my unsaved changes" }));
    discard("Cancel");
    expect(kept(KEY_7)).not.toBeNull();
    discard("Discard");
    expect(field("Campaign name").value).toBe("Christmas orders are open");
    expect(field("Campaign name").disabled).toBe(false);
    expect(kept(KEY_7)).toBeNull();
  });

  it("pressing its own row in the rail keeps unsaved changes, on screen and on the device", async () => {
    // The branch's review: it re-read the campaign over them, with no
    // question, because the unsaved-changes guard skips the campaign on screen.
    serveCampaign(server);
    show(null, { rail: true, campaigns: [row] });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Christmas orders are open/ }));
    });
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Christmas orders are open"));
    fireEvent.change(field("Campaign name"), { target: { value: "Christmas orders (my edit)" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Christmas orders are open/ }));
    });
    expect(field("Campaign name").value).toBe("Christmas orders (my edit)");
    expect(kept(KEY_7)?.value.name).toBe("Christmas orders (my edit)");
  });

  it("Discard changes on leaving it forgets the kept copy, so it does not come back", async () => {
    serveCampaign(server);
    show(null, { rail: true, campaigns: [row] });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Christmas orders are open/ }));
    });
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Christmas orders are open"));
    fireEvent.change(field("Campaign name"), { target: { value: "Christmas orders (my edit)" } });
    expect(kept(KEY_7)?.value.name).toBe("Christmas orders (my edit)");
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(field("Campaign name").value).toBe("");
    expect(kept(KEY_7)).toBeNull();
  });

  it("sent since: offers only what can be done, and every kept field to copy", async () => {
    const sent = { ...server, status: "sent", updatedAt: "2026-12-02T09:00:00.000Z" } satisfies CampaignJson;
    const layout = TEMPLATE_KEYS.find((k) => k !== DEFAULT_TEMPLATE_KEY) ?? DEFAULT_TEMPLATE_KEY;
    const everything = {
      ...mine,
      preheader: "Fresh from Friday",
      templateKey: layout,
      heroImageUrl: "https://opendoorbakery.co.uk/loaf.jpg",
      heroImageAlt: "A sourdough loaf on the counter",
      products: [
        {
          id: 1,
          name: "Seeded sourdough",
          imageUrl: "https://opendoorbakery.co.uk/seeded.jpg",
          price: "£4.50",
          url: "https://opendoorbakery.co.uk/seeded",
        },
      ],
    } satisfies AuthoredFields;
    serveCampaign(sent);
    keepCampaign(KEY_7, everything, campaignVersion(server));
    await act(async () => show(7));
    await vi.waitFor(() => screen.getByRole("group", { name: /sent now and can’t take them/ }));
    expect(screen.queryByRole("button", { name: "Use my unsaved changes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Discard my unsaved changes" })).toBeTruthy();
    // And the work can be got out: all of it, in a box it can be copied
    // from. It held the subject and message only until the 3 Dec review.
    const copy = screen.getByLabelText("Your unsaved changes, to copy") as HTMLTextAreaElement;
    expect(copy.readOnly).toBe(true);
    for (const words of [
      "Campaign name: Spring menu",
      "Subject line: New loaves",
      "Preheader: Fresh from Friday",
      `Layout: ${TEMPLATE_LABELS[layout].name}`,
      "Image: https://opendoorbakery.co.uk/loaf.jpg",
      "Image description: A sourdough loaf on the counter",
      "- Seeded sourdough, £4.50",
      "Image: https://opendoorbakery.co.uk/seeded.jpg",
      "Link: https://opendoorbakery.co.uk/seeded",
      "Hello all.",
    ]) {
      expect(copy.value).toContain(words);
    }
  });

  it("cancelling its schedule keeps unsaved edits, on screen and on the device", async () => {
    const scheduled = {
      ...server,
      status: "scheduled",
      scheduledAt: "2026-12-10T09:00:00.000Z",
    } satisfies CampaignJson;
    const cancelled = {
      ...server,
      status: "draft",
      scheduledAt: null,
      updatedAt: "2026-12-02T08:30:00.000Z",
    } satisfies CampaignJson;
    let current: CampaignRow = scheduled;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: current, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": () => json({ error: "Not counted in this test" } satisfies ErrorBody, 500),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "DELETE /api/campaigns/7/schedule": () => {
        current = cancelled;
        return json({ ok: true, campaign: cancelled } satisfies SavedBody);
      },
    });
    await act(async () => show(7));
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Christmas orders are open"));
    fireEvent.change(field("Campaign name"), { target: { value: "My careful edit" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    await vi.waitFor(() => expect(kept(KEY_7)?.base).toBe(campaignVersion(cancelled)));
    expect(field("Campaign name").value).toBe("My careful edit");
    expect(kept(KEY_7)?.value.name).toBe("My careful edit");

    // Coming back: the words are the ones it had, so they go straight back —
    // its own schedule change is not "it has changed since".
    cleanup();
    await act(async () => show(7));
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("My careful edit"));
    expect(screen.queryByRole("group", { name: /never saved/ })).toBeNull();
  });
});

/*
  A saved draft that can be sent: recipients queued, an audience counted,
  a postal address. What "Send now" needs before it can be pressed.
*/
const sendable = { ...server, recipientCount: 5 } satisfies CampaignJson;
const counted = {
  recipientCount: 5,
  candidateCount: 5,
  skipped: {
    invalid_email: 0,
    duplicate: 0,
    no_consent: 0,
    suppressed: 0,
    unsubscribed: 0,
    bounced: 0,
    complained: 0,
  },
  skippedTotal: 0,
} satisfies AudienceJson & PreviewBody;
const ADDRESS = "1 Mill Lane, Leith, EH6 6QA";

/** Send now, and confirm it. */
async function sendNow() {
  await vi.waitFor(() =>
    expect((screen.getByRole("button", { name: "Send now" }) as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send now" }));
  const dialog = screen.getByRole("dialog", { name: "Send this campaign now?" });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Send now" }));
  });
}

describe("an answer that arrives after the editor has moved on", () => {
  const copy = {
    ...sendable,
    id: 8,
    name: "Copy of Christmas orders are open",
    recipientCount: 0,
    updatedAt: "2026-12-02T08:05:00.000Z",
  } satisfies CampaignJson;
  const KEY_8 = localDraftKey(scope, "campaign:8");

  it("a save answered after Duplicate opened the copy changes nothing about the copy", async () => {
    let answer!: (r: Response) => void;
    const fetchMock = serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => json({ campaign: copy, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": () => json({ error: "Not counted in this test" } satisfies ErrorBody, 500),
      "GET /api/campaigns/8/audience": () => json({ error: "Not counted in this test" } satisfies ErrorBody, 500),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "PATCH /api/campaigns/7": () => new Promise<Response>((r) => (answer = r)),
      "POST /api/campaigns/7/duplicate": () => json({ ok: true, campaign: { id: 8, name: copy.name } } satisfies DuplicatedBody, 201),
      "PATCH /api/campaigns/8": () =>
        json({ ok: true, campaign: { ...copy, name: "The copy, my edit" } } satisfies SavedBody),
    });
    await act(async () => show(7));
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Christmas orders are open"));
    fireEvent.change(field("Campaign name"), { target: { value: "Christmas orders (saving)" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    });
    // Duplicate while that save is still on its way, and start on the copy.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Duplicate/ }));
    });
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Copy of Christmas orders are open"));
    fireEvent.change(field("Campaign name"), { target: { value: "The copy, my edit" } });
    expect(kept(KEY_8)?.value.name).toBe("The copy, my edit");

    await act(async () => {
      answer(
        json({
          ok: true,
          campaign: {
            ...server,
            name: "Christmas orders (saving)",
            updatedAt: "2026-12-02T08:10:00.000Z",
          },
        } satisfies SavedBody),
      );
    });
    await vi.waitFor(() =>
      expect((screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement).disabled).toBe(false),
    );
    // The copy is still the copy: its words, and the changes kept for it.
    expect(field("Campaign name").value).toBe("The copy, my edit");
    expect(kept(KEY_8)?.value.name).toBe("The copy, my edit");
    // The saved campaign's kept copy held exactly what was saved, so it went.
    expect(kept(KEY_7)).toBeNull();
    // And saving the copy saves the copy, not the campaign it came from.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    });
    const patched = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH").map(([url]) => url);
    expect(patched).toEqual(["/api/campaigns/7", "/api/campaigns/8"]);
  });

  it("Send now answered after Duplicate opened the copy leaves the copy on screen", async () => {
    let answer!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: sendable, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => json({ campaign: copy, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": () => json(counted),
      "GET /api/campaigns/8/audience": () => json(counted),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/schedule": () => new Promise<Response>((r) => (answer = r)),
      "POST /api/campaigns/7/duplicate": () => json({ ok: true, campaign: { id: 8, name: copy.name } } satisfies DuplicatedBody, 201),
    });
    await act(async () => show(7, { postalAddress: ADDRESS }));
    await sendNow();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Duplicate/ }));
    });
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Copy of Christmas orders are open"));

    await act(async () => {
      answer(
        json({
          ok: true,
          campaign: { ...sendable, status: "sent", updatedAt: "2026-12-02T08:10:00.000Z" },
          immediate: true,
          sent: null,
        } satisfies ScheduledBody),
      );
    });
    expect(field("Campaign name").value).toBe("Copy of Christmas orders are open");
    expect(field("Campaign name").disabled).toBe(false);
    expect(screen.queryByText(/can no\s+longer be edited/)).toBeNull();
  });

  /*
    The independent review of this branch found the same thing in every
    other answer that writes to the editor. Each case below was reproduced
    first; each switches with the rail, the way somebody actually would.
  */
  const other = { ...server, id: 8, name: "Easter specials", updatedAt: "2026-12-02T08:05:00.000Z" } satisfies CampaignJson;
  const rows = [row, { ...row, id: 8, name: other.name, updatedAtIso: other.updatedAt }] satisfies CampaignRowDTO[];
  const notCounted = () => json({ error: "Not counted in this test" } satisfies ErrorBody, 500);

  async function openFromRail(name: RegExp, expected: string) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
    await vi.waitFor(() => expect(field("Campaign name").value).toBe(expected));
  }

  it("Stop answered after another campaign was opened does not pull the editor back", async () => {
    const sending = { ...server, status: "sending", recipientCount: 5 } satisfies CampaignJson;
    let answer!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () =>
        json({
          campaign: sending,
          recipients: { ...none, queued: 5 },
        } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => json({ campaign: other, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/abort": () => new Promise<Response>((r) => (answer = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    fireEvent.click(screen.getByRole("button", { name: "Stop this campaign" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop it for good" }));
    });
    await openFromRail(/Easter specials/, "Easter specials");
    fireEvent.change(field("Campaign name"), { target: { value: "Easter specials, my edit" } });
    await act(async () => {
      answer(json({ ok: true, stopped: 5, alreadySent: 0 } satisfies AbortedBody));
    });
    expect(field("Campaign name").value).toBe("Easter specials, my edit");
  });

  it("Delete answered after another campaign was opened leaves that campaign on screen", async () => {
    let answer!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => json({ campaign: other, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "DELETE /api/campaigns/7": () => new Promise<Response>((r) => (answer = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open for good" }));
    });
    await openFromRail(/Easter specials/, "Easter specials");
    fireEvent.change(field("Campaign name"), { target: { value: "Easter specials, my edit" } });
    await act(async () => {
      answer(new Response(null, { status: 204 }));
    });
    expect(field("Campaign name").value).toBe("Easter specials, my edit");
    expect(kept(KEY_8)?.value.name).toBe("Easter specials, my edit");
  });

  it("Add your subscribers answered after another campaign was opened is not shown on it", async () => {
    let answer!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => json({ campaign: other, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/audience": () => new Promise<Response>((r) => (answer = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add your subscribers" }));
    });
    await openFromRail(/Easter specials/, "Easter specials");
    await act(async () => {
      answer(
        json({
          ok: true,
          inserted: 5000,
          total: 5000,
          skipped: counted.skipped,
          skippedTotal: 0,
        } satisfies QueuedBody),
      );
    });
    expect(screen.queryByText(/Added 5,000 people/)).toBeNull();
    // Nobody has been added to this one, so there is nobody to remove.
    expect((screen.getByRole("button", { name: "Remove everyone added" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a save refused while the next campaign loads does not put its error on that one", async () => {
    let answerSave!: (r: Response) => void;
    let answerOpen!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => new Promise<Response>((r) => (answerOpen = r)),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "PATCH /api/campaigns/7": () => new Promise<Response>((r) => (answerSave = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    fireEvent.change(field("Campaign name"), { target: { value: "Christmas orders (saving)" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easter specials/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    });
    await act(async () => {
      answerSave(json({ error: "Database unavailable" } satisfies ErrorBody, 503));
    });
    await act(async () => {
      answerOpen(json({ campaign: other, recipients: none } satisfies Partial<CampaignBody>));
    });
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Easter specials"));
    expect(said("alert", /Database unavailable/)).toBeUndefined();
  });

  /*
    Release review of #59: the switch was counted before the next campaign
    had loaded. When that load failed, the campaign on screen stayed on
    screen, but every answer about it was thrown away as being for another.
  */
  const notOpened = () => json({ error: "Couldn’t open that campaign." } satisfies ErrorBody, 500);

  it("a first save answered after another campaign failed to open is not lost, and is not made twice", async () => {
    let answer!: (r: Response) => void;
    const fetchMock = serve({
      "POST /api/campaigns": () => new Promise<Response>((r) => (answer = r)),
      "GET /api/campaigns/8": notOpened,
      "GET /api/campaigns/9/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "PATCH /api/campaigns/9": () =>
        json({ ok: true, campaign: { ...server, id: 9, name: "Spring menu", subject: "New loaves", body: "Hello all." } } satisfies SavedBody),
    });
    show(null, { rail: true, campaigns: rows });
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easter specials/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    });
    await vi.waitFor(() => expect(said("alert", /Couldn’t open that campaign/)).toBeTruthy());
    expect(field("Campaign name").value).toBe("Spring menu");

    await act(async () => {
      answer(json({ ok: true, campaign: { ...server, id: 9, name: "Spring menu", subject: "New loaves", body: "Hello all." } } satisfies SavedBody, 201));
    });
    await vi.waitFor(() => expect(said("status", /^Saved$/)).toBeTruthy());
    // It is the saved campaign now, so saving again saves it: no second one.
    fireEvent.change(field("Message"), { target: { value: "Hello all. Fresh bread daily." } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    });
    const writes = fetchMock.mock.calls
      .filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")
      .map(([url, init]) => `${init?.method} ${url}`);
    expect(writes).toEqual(["POST /api/campaigns", "PATCH /api/campaigns/9"]);
  });

  it("a save answered after a duplicate failed to open says Saved on the campaign still on screen", async () => {
    let answer!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": notOpened,
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "PATCH /api/campaigns/7": () => new Promise<Response>((r) => (answer = r)),
      "POST /api/campaigns/7/duplicate": () => json({ ok: true, campaign: { id: 8, name: copy.name } } satisfies DuplicatedBody, 201),
    });
    await act(async () => show(7));
    await vi.waitFor(() => expect(field("Campaign name").value).toBe("Christmas orders are open"));
    fireEvent.change(field("Campaign name"), { target: { value: "Christmas orders (saving)" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Duplicate/ }));
    });
    await vi.waitFor(() => expect(said("alert", /Couldn’t open that campaign/)).toBeTruthy());

    const saved = { ...server, name: "Christmas orders (saving)", updatedAt: "2026-12-02T08:10:00.000Z" } satisfies CampaignJson;
    await act(async () => {
      answer(json({ ok: true, campaign: saved } satisfies SavedBody));
    });
    await vi.waitFor(() => expect(said("status", /^Saved$/)).toBeTruthy());
    expect(field("Campaign name").value).toBe("Christmas orders (saving)");
    // Confirmed, so nothing is waiting on this device any more.
    expect(kept(KEY_7)).toBeNull();
  });

  it("Put the recipients back, answered after another campaign was opened, leaves its button usable", async () => {
    // Two campaigns that reached nobody: each offers to put its recipients back.
    const allFailed = { ...none, failed: 5 } satisfies RecipientBreakdown;
    const failed = { ...server, status: "failed", recipientCount: 5 } satisfies CampaignJson;
    let answer!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: failed, recipients: allFailed } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () =>
        json({
          campaign: { ...other, status: "failed", recipientCount: 5 },
          recipients: allFailed,
        } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/requeue": () => new Promise<Response>((r) => (answer = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put the recipients back and edit" }));
    });
    expect(screen.getByRole("button", { name: "Putting them back…" })).toBeTruthy();
    await openFromRail(/Easter specials/, "Easter specials");
    expect(screen.queryByRole("button", { name: "Putting them back…" })).toBeNull();
    const button = () => screen.getByRole("button", { name: "Put the recipients back and edit" }) as HTMLButtonElement;
    expect(button().disabled).toBe(false);
    await act(async () => {
      answer(json({ ok: true, requeued: 5 } satisfies RequeuedBody));
    });
    expect(field("Campaign name").value).toBe("Easter specials");
    expect(button().disabled).toBe(false);
  });

  /*
    The branch's own review: answers about the campaign on screen now land
    while the next one loads, and two of them changed the screen themselves.
  */
  it("Delete answered while the next campaign loads still opens that campaign", async () => {
    let answerDelete!: (r: Response) => void;
    let answerOpen!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => new Promise<Response>((r) => (answerOpen = r)),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "DELETE /api/campaigns/7": () => new Promise<Response>((r) => (answerDelete = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open for good" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easter specials/ }));
    });
    await act(async () => {
      answerDelete(new Response(null, { status: 204 }));
    });
    await act(async () => {
      answerOpen(json({ campaign: other, recipients: none } satisfies Partial<CampaignBody>));
    });
    expect(field("Campaign name").value).toBe("Easter specials");
  });

  it("Delete answered while the next campaign fails to load leaves a new draft, not the deleted one", async () => {
    let answerDelete!: (r: Response) => void;
    let answerOpen!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/8": () => new Promise<Response>((r) => (answerOpen = r)),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "DELETE /api/campaigns/7": () => new Promise<Response>((r) => (answerDelete = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open for good" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easter specials/ }));
    });
    await act(async () => {
      answerDelete(new Response(null, { status: 204 }));
    });
    await act(async () => {
      answerOpen(notOpened());
    });
    expect(field("Campaign name").value).toBe("");
    expect(screen.getByRole("button", { name: "Create draft" })).toBeTruthy();
    expect(said("alert", /Couldn’t open that campaign/)).toBeTruthy();
  });

  it("a deleted campaign does not come back from a re-read answered after the delete", async () => {
    // Second review pass: its own row pressed after Delete, the re-read read
    // before the delete committed and answered after it.
    let answerDelete!: (r: Response) => void;
    let answerReread!: (r: Response) => void;
    let reads = 0;
    serve({
      "GET /api/campaigns/7": () =>
        ++reads === 1
          ? json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>)
          : new Promise<Response>((r) => (answerReread = r)),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "DELETE /api/campaigns/7": () => new Promise<Response>((r) => (answerDelete = r)),
    });
    show(null, { rail: true, campaigns: [row] });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete Christmas orders are open for good" }));
    });
    const ownRow = screen
      .getAllByRole("button", { name: /Christmas orders are open/ })
      .find((b) => b.getAttribute("aria-current") === "true");
    expect(ownRow).toBeTruthy();
    await act(async () => {
      if (ownRow) fireEvent.click(ownRow);
    });
    await act(async () => {
      answerDelete(new Response(null, { status: 204 }));
    });
    await act(async () => {
      answerReread(json({ campaign: server, recipients: none } satisfies Partial<CampaignBody>));
    });
    expect(field("Campaign name").value).toBe("");
    expect(screen.getByRole("button", { name: "Create draft" })).toBeTruthy();
  });

  it("Put the recipients back, answered after the screen moved on, does not re-enable the next one's", async () => {
    // Second review pass: the same shape as Stop, which requeue had not got.
    const allFailed = { ...none, failed: 5 } satisfies RecipientBreakdown;
    const failedA = { ...server, status: "failed", recipientCount: 5 } satisfies CampaignJson;
    const failedB = { ...other, status: "failed", recipientCount: 5 } satisfies CampaignJson;
    let answerRequeueA!: (r: Response) => void;
    let answerOpenB!: (r: Response) => void;
    let answerRereadA!: (r: Response) => void;
    let answerList!: (r: Response) => void;
    let readsA = 0;
    let lists = 0;
    serve({
      "GET /api/campaigns/7": () =>
        ++readsA === 1
          ? json({ campaign: failedA, recipients: allFailed } satisfies Partial<CampaignBody>)
          : new Promise<Response>((r) => (answerRereadA = r)),
      "GET /api/campaigns/8": () => new Promise<Response>((r) => (answerOpenB = r)),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () =>
        ++lists === 1
          ? new Promise<Response>((r) => (answerList = r))
          : json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/requeue": () => new Promise<Response>((r) => (answerRequeueA = r)),
      "POST /api/campaigns/8/requeue": () => new Promise<Response>(() => {}),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put the recipients back and edit" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easter specials/ }));
    });
    await act(async () => {
      answerRequeueA(json({ ok: true, requeued: 5 } satisfies RequeuedBody));
    });
    await act(async () => {
      answerOpenB(json({ campaign: failedB, recipients: allFailed } satisfies Partial<CampaignBody>));
    });
    await act(async () => {
      answerRereadA(json({ campaign: { ...failedA, status: "draft" }, recipients: { ...none, queued: 5 } } satisfies Partial<CampaignBody>));
    });
    expect(field("Campaign name").value).toBe("Easter specials");
    // B's own, pressed while A's answer still waits on the list.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put the recipients back and edit" }));
    });
    await act(async () => {
      answerList(json({ campaigns: [] } satisfies ListBody));
    });
    expect(screen.getByRole("button", { name: "Putting them back…" })).toBeTruthy();
  });

  it("Stop answered while the next campaign loads says nothing about it", async () => {
    const sending = { ...server, status: "sending", recipientCount: 5 } satisfies CampaignJson;
    let answerAbort!: (r: Response) => void;
    let answerOpen!: (r: Response) => void;
    let answerReread!: (r: Response) => void;
    let reads = 0;
    serve({
      "GET /api/campaigns/7": () =>
        ++reads === 1
          ? json({ campaign: sending, recipients: { ...none, queued: 5 } } satisfies Partial<CampaignBody>)
          : new Promise<Response>((r) => (answerReread = r)),
      "GET /api/campaigns/8": () => new Promise<Response>((r) => (answerOpen = r)),
      "GET /api/campaigns/7/audience": notCounted,
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/abort": () => new Promise<Response>((r) => (answerAbort = r)),
    });
    show(null, { rail: true, campaigns: rows });
    await openFromRail(/Christmas orders are open/, "Christmas orders are open");
    fireEvent.click(screen.getByRole("button", { name: "Stop this campaign" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop it for good" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easter specials/ }));
    });
    await act(async () => {
      answerAbort(json({ ok: true, stopped: 5, alreadySent: 0 } satisfies AbortedBody));
    });
    await act(async () => {
      answerOpen(
        json({
          campaign: { ...other, status: "sending", recipientCount: 9 },
          recipients: { ...none, queued: 9 },
        } satisfies Partial<CampaignBody>),
      );
    });
    await act(async () => {
      answerReread(
        json({ campaign: { ...sending, status: "failed" }, recipients: { ...none, failed: 5 } } satisfies Partial<CampaignBody>),
      );
    });
    expect(field("Campaign name").value).toBe("Easter specials");
    expect(screen.queryByText(/will never be sent this campaign/)).toBeNull();
  });

  it("New pressed while a campaign loads stays new when that campaign arrives", async () => {
    let answerOpen!: (r: Response) => void;
    serve({
      "GET /api/campaigns/8": () => new Promise<Response>((r) => (answerOpen = r)),
      "GET /api/campaigns/8/audience": notCounted,
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
    });
    show(null, { rail: true, campaigns: rows });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easter specials/ }));
    });
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    fireEvent.change(field("Campaign name"), { target: { value: "Spring menu" } });
    await act(async () => {
      answerOpen(json({ campaign: other, recipients: none } satisfies Partial<CampaignBody>));
    });
    expect(field("Campaign name").value).toBe("Spring menu");
    expect(screen.getByRole("button", { name: "Create draft" })).toBeTruthy();
    expect(kept(NEW_KEY)?.value.name).toBe("Spring menu");
  });
});

describe("typing while Send now is on its way", () => {
  it("keeps the changes when it comes back sent, and asks about them — now and after a reload", async () => {
    /*
      3 Dec 2026 review: the answer locked the form, `unsaved` went false
      with `editable`, and the kept copy was deleted — so a reload lost
      what had been typed, with no way to get it out first.
    */
    let answer!: (r: Response) => void;
    let current: CampaignRow = sendable;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: current, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": () => json(counted),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/schedule": () => new Promise<Response>((r) => (answer = r)),
    });
    await act(async () => show(7, { postalAddress: ADDRESS }));
    await sendNow();
    fireEvent.change(field("Campaign name"), { target: { value: "Christmas orders (typed as it sent)" } });
    expect(kept(KEY_7)?.value.name).toBe("Christmas orders (typed as it sent)");

    const sent = { ...sendable, status: "sent", updatedAt: "2026-12-02T08:10:00.000Z" } satisfies CampaignJson;
    current = sent;
    await act(async () => {
      answer(json({ ok: true, campaign: sent, immediate: true, sent: null } satisfies ScheduledBody));
    });
    // The screen shows what was sent, and asks about the rest.
    await vi.waitFor(() => screen.getByRole("group", { name: /sent now and can’t take them/ }));
    expect(field("Campaign name").value).toBe("Christmas orders are open");
    expect(field("Campaign name").disabled).toBe(true);
    expect(kept(KEY_7)?.value.name, "the kept changes went with the lock").toBe(
      "Christmas orders (typed as it sent)",
    );

    // A reload asks the same question about the same changes.
    cleanup();
    await act(async () => show(7, { postalAddress: ADDRESS }));
    await vi.waitFor(() => screen.getByRole("group", { name: /sent now and can’t take them/ }));
    expect(kept(KEY_7)?.value.name).toBe("Christmas orders (typed as it sent)");

    // And they go only when the person says so, confirmed.
    discard("Discard");
    expect(kept(KEY_7)).toBeNull();
  });

  it("with nowhere to keep them (signed out in another tab), they stay on screen", async () => {
    /*
      The independent review: a sealed editor still said it was keeping a
      copy, so the answer took the words off the screen with nothing kept.
    */
    let answer!: (r: Response) => void;
    serve({
      "GET /api/campaigns/7": () => json({ campaign: sendable, recipients: none } satisfies Partial<CampaignBody>),
      "GET /api/campaigns/7/audience": () => json(counted),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "POST /api/campaigns/7/schedule": () => new Promise<Response>((r) => (answer = r)),
    });
    await act(async () => show(7, { postalAddress: ADDRESS }));
    await sendNow();
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "pb:drafts-cleared", newValue: String(Date.now()) }),
      );
    });
    fireEvent.change(field("Campaign name"), { target: { value: "Typed after signing out elsewhere" } });
    expect(kept(KEY_7)).toBeNull();
    const sent = { ...sendable, status: "sent", updatedAt: "2026-12-02T08:10:00.000Z" } satisfies CampaignJson;
    await act(async () => {
      answer(json({ ok: true, campaign: sent, immediate: true, sent: null } satisfies ScheduledBody));
    });
    expect(field("Campaign name").value).toBe("Typed after signing out elsewhere");
  });
});

describe("typing while it saves", () => {
  it("keeps what was typed after the request left, on screen and on the device", async () => {
    let answer!: (r: Response) => void;
    serve({
      "POST /api/campaigns": () => new Promise<Response>((r) => (answer = r)),
      "GET /api/campaigns": () => json({ campaigns: [] } satisfies ListBody),
      "GET /api/campaigns/9/audience": () => json({ error: "Not counted in this test" } satisfies ErrorBody, 500),
    });
    show();
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    });
    fireEvent.change(field("Message"), { target: { value: "Hello all. And a second paragraph." } });
    await act(async () => {
      answer(json({ ok: true, campaign: { ...server, id: 9, name: "Spring menu", subject: "New loaves", body: "Hello all." } } satisfies SavedBody, 201));
    });
    await vi.waitFor(() => expect(said("status", /You’ve changed it since/)).toBeTruthy());
    expect(field("Message").value).toBe("Hello all. And a second paragraph.");
    await vi.waitFor(() =>
      expect(kept(localDraftKey(scope, "campaign:9"))?.value.body).toBe("Hello all. And a second paragraph."),
    );
    // The new-campaign copy has moved to the campaign's own key, not stayed behind.
    expect(kept(NEW_KEY)).toBeNull();
  });
});
