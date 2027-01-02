import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { senderFor, sendFrom } from "@/lib/sender";

/**
 * Who a workspace's email is from, and what happens when Resend refuses the
 * workspace's own address (lib/sender.ts, 1 Jan 2027).
 */

const h = vi.hoisted(() => ({
  send: vi.fn(),
  recordUsage: vi.fn(),
  retireSender: vi.fn(async () => {}),
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: h.send };
  },
}));
vi.mock("@/lib/usage-store", () => ({ recordUsage: h.recordUsage }));
vi.mock("@/lib/email-quota-store", () => ({ recordTransactionalSend: vi.fn() }));
vi.mock("@/lib/sending-domain-store", () => ({ retireSender: h.retireSender }));

const { sendReplyEmail } = await import("@/lib/email");

type Answer = Awaited<ReturnType<import("resend").Resend["emails"]["send"]>>;

const SHARED = "replies@postbox.test";
const OURS = `Open Door Bakery <${SHARED}>`;
const THEIRS = "Open Door Bakery <hello@bakery.example>";

const accepted = { data: { id: "em_1" }, error: null, headers: null } satisfies Answer;
const unverified = {
  data: null,
  error: {
    name: "validation_error",
    message: "The bakery.example domain is not verified. Please, add and verify your domain",
    statusCode: 403,
  },
  headers: null,
} satisfies Answer;
const badAddress = {
  data: null,
  error: { name: "validation_error", message: "Invalid `to` field.", statusCode: 422 },
  headers: null,
} satisfies Answer;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_API_KEY = "re_test";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("senderFor", () => {
  it("is Postbox's address, with nothing behind it, until a workspace has its own", () => {
    expect(senderFor({ name: "Open Door Bakery", senderEmail: null }, SHARED)).toEqual({
      from: OURS,
      backupFrom: null,
    });
  });

  it("is the workspace's own, with Postbox's behind it, once it has one", () => {
    expect(
      senderFor({ name: "Open Door Bakery", senderEmail: "hello@bakery.example" }, SHARED),
    ).toEqual({ from: THEIRS, backupFrom: OURS });
  });

  it("quotes a name that would otherwise read as two addresses, in both", () => {
    expect(
      senderFor({ name: "Smith, Baker & Co", senderEmail: "hello@bakery.example" }, SHARED),
    ).toEqual({
      from: '"Smith, Baker & Co" <hello@bakery.example>',
      backupFrom: `"Smith, Baker & Co" <${SHARED}>`,
    });
  });

  it("keeps the workspace's name when our address is set up with one of its own", () => {
    expect(
      senderFor({ name: "Open Door Bakery", senderEmail: null }, `Postbox <${SHARED}>`).from,
    ).toBe(OURS);
  });
});

describe("sendFrom", () => {
  /** Answers in turn, and notes what happened in what order. */
  function provider(...answers: Answer[]) {
    const order: string[] = [];
    return {
      order,
      send: async (from: string) => {
        order.push(`send ${from}`);
        return answers.shift()!;
      },
      onRefused: async (from: string) => {
        order.push(`refused ${from}`);
      },
    };
  }
  const own = { from: THEIRS, backupFrom: OURS };

  it("sends once when the first address is taken", async () => {
    const p = provider(accepted);
    expect(await sendFrom(own, p.send, p.onRefused)).toBe(accepted);
    expect(p.order).toEqual([`send ${THEIRS}`]);
  });

  it.each([
    ["as Resend words it today", unverified],
    [
      "in any other words",
      { ...unverified, error: { ...unverified.error, message: "Sending from this address is not allowed." } },
    ],
  ] satisfies [string, Answer][])("sends from ours when theirs is refused, %s, and then stops using it", async (_words, refusal) => {
    const p = provider(refusal, accepted);
    expect(await sendFrom(own, p.send, p.onRefused)).toBe(accepted);
    expect(p.order).toEqual([`send ${THEIRS}`, `send ${OURS}`, `refused ${THEIRS}`]);
  });

  it("does not blame the shop's address when ours is refused as well", async () => {
    const noneOfUs = {
      data: null,
      error: { name: "invalid_access", message: "Access must be full_access.", statusCode: 403 },
      headers: null,
    } satisfies Answer;
    const p = provider(noneOfUs, noneOfUs);
    expect(await sendFrom(own, p.send, p.onRefused)).toBe(noneOfUs);
    expect(p.order).toEqual([`send ${THEIRS}`, `send ${OURS}`]);
  });

  it("does not when ours is stopped by anything else, and leaves it to the next email", async () => {
    const p = provider(unverified, badAddress);
    expect(await sendFrom(own, p.send, p.onRefused)).toBe(badAddress);
    expect(p.order).toEqual([`send ${THEIRS}`, `send ${OURS}`]);
  });

  it("does not send again over anything else, which may have gone or never will", async () => {
    const p = provider(badAddress, accepted);
    expect(await sendFrom(own, p.send, p.onRefused)).toBe(badAddress);
    expect(p.order).toEqual([`send ${THEIRS}`]);
  });

  it("gives the refusal back when it was our own address", async () => {
    const p = provider(unverified, accepted);
    expect(await sendFrom({ from: OURS, backupFrom: null }, p.send, p.onRefused)).toBe(unverified);
    expect(p.order).toEqual([`send ${OURS}`]);
  });
});

describe("sendReplyEmail", () => {
  const reply = {
    workspaceId: 3,
    ...senderFor({ name: "Open Door Bakery", senderEmail: "hello@bakery.example" }, SHARED),
    to: "sam@example.com",
    subject: "Re: Saturday",
    text: "See you then.",
    replyTo: "ticket+TKT-1-tok@postbox.test",
  } satisfies Parameters<typeof sendReplyEmail>[0];

  it("reaches the customer from ours when the workspace's own address is refused", async () => {
    h.send.mockResolvedValueOnce(unverified).mockResolvedValueOnce(accepted);

    expect(await sendReplyEmail(reply)).toEqual({ sent: true, id: "em_1" });

    const [theirs, ours] = h.send.mock.calls.map((call) => call[0]);
    expect(theirs).toMatchObject({ from: THEIRS, headers: { "X-Postbox-From": "hello@bakery.example" } });
    expect(ours).toEqual({ ...theirs, from: OURS, headers: { "X-Postbox-From": SHARED } });
    expect(h.retireSender.mock.calls).toEqual([[THEIRS]]);
    // One email left, so one is counted.
    expect(h.recordUsage.mock.calls).toEqual([[3, "emails_sent", 1]]);
  });

  it("carries its files, both times when it has to go twice", async () => {
    h.send.mockResolvedValueOnce(unverified).mockResolvedValueOnce(accepted);
    const files = [{ filename: "menu.pdf", bytes: new TextEncoder().encode("%PDF-1.7") }];
    expect(await sendReplyEmail({ ...reply, files })).toMatchObject({ sent: true });
    for (const [email] of h.send.mock.calls) {
      expect(email.attachments).toEqual([{ filename: "menu.pdf", content: btoa("%PDF-1.7") }]);
    }
    expect(h.send).toHaveBeenCalledTimes(2);

    h.send.mockResolvedValue(accepted);
    await sendReplyEmail({ ...reply, files: [] });
    expect(h.send.mock.calls.at(-1)![0]).not.toHaveProperty("attachments");
  });

  it("is not sent, and says so, when ours is refused as well", async () => {
    h.send.mockResolvedValue(unverified);
    expect(await sendReplyEmail(reply)).toMatchObject({ sent: false });
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.retireSender).not.toHaveBeenCalled();
    expect(h.recordUsage).not.toHaveBeenCalled();
  });
});

/**
 * ── NOTHING ON A WORKSPACE'S BEHALF NAMES OUR ADDRESS ITSELF ──
 * A send written as `from: EMAIL_FROM_ADDRESS, backupFrom: null` compiles,
 * arrives, and quietly ignores the address a shop has set up. Only the call
 * site shows it, so this reads them, as tests/outbound-gate-callers.test.ts
 * does. It finds the files rather than listing them.
 */
describe("every send asks senderFor, except Postbox's own mail", () => {
  /** Postbox writing to its clients and its own people. Never a shop's mail. */
  const POSTBOX_OWN: Record<string, string> = {
    [join("lib", "notify.ts")]: "tells a workspace's people that a customer wrote in",
    [join("lib", "trial-reminder-store.ts")]: "tells a client their trial is ending",
    [join("app", "(admin)", "admin", "actions.ts")]: "invites from the operator console",
    [join("app", "(dashboard)", "settings", "team", "actions.ts")]: "invites a teammate to Postbox",
    [join("app", "api", "bug-reports", "route.ts")]: "tells the operators about a bug report",
    [join("app", "no-access", "actions.ts")]: "tells the operators about an access request",
  };

  /** These define the sends. What they are from is their caller's to say. */
  const DEFINES = [
    join("lib", "email.ts"),
    join("lib", "deliver.ts"),
    join("lib", "deliver-resend.ts"),
    join("lib", "campaign-send.ts"),
  ];

  /** What puts a workspace's email in front of the provider. */
  const WORKSPACE_SEND =
    /\b(sendReplyEmail|createCampaignDeliverer|sendCampaignBatch)\(|\bemails\.send\(/;

  /** Our address given to a send as what it is from, however it is dressed. */
  const FROM_OURS = /\b(from|backupFrom):[^,;\n]*\bEMAIL_FROM_ADDRESS\b/;

  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) sourceFiles(full, out);
      else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
    }
    return out;
  }

  /** Source with comments removed, so a name in prose is not a use. */
  function code(path: string): string {
    return readFileSync(path, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  }

  const files = ["lib", "app"].flatMap((d) => sourceFiles(d));

  it("only Postbox's own mail is from our address by name", () => {
    const naming = files.filter((f) => FROM_OURS.test(code(f)));
    // Both ways round: a new one has to be argued for here, and one that has
    // gone must come off the list.
    expect(naming.sort()).toEqual(Object.keys(POSTBOX_OWN).sort());
  });

  it("every send on a workspace's behalf asks senderFor", () => {
    const senders = files.filter((f) => !DEFINES.includes(f) && WORKSPACE_SEND.test(code(f)));
    for (const known of [
      join("app", "api", "tickets", "[id]", "reply", "route.ts"),
      join("app", "api", "campaigns", "[id]", "test-send", "route.ts"),
      join("lib", "auto-reply-send.ts"),
      join("lib", "campaign-sweep-run.ts"),
      join("lib", "subscribe-store.ts"),
      join("lib", "welcome-store.ts"),
    ]) {
      expect(senders, `${known} no longer matches the search`).toContain(known);
    }
    expect(senders.filter((f) => !/\bsenderFor\(/.test(code(f)))).toEqual([]);
  });

  it("every one of them says which address it was sent from, so it is known if it comes back", () => {
    const sends = files.filter((f) => f !== join("lib", "sender.ts") && /\bsendFrom\(/.test(code(f)));
    expect(sends.sort()).toEqual(
      ["auto-reply-send.ts", "deliver-resend.ts", "email.ts"].map((f) => join("lib", f)),
    );
    expect(sends.filter((f) => !/\bheaders: \{\s*\.\.\.sentFrom\(from\)/.test(code(f)))).toEqual([]);
  });

  it("everything that sends newsletters stops using an address that is refused", () => {
    const builds = files.filter(
      (f) => !DEFINES.includes(f) && /\bcreateCampaignDeliverer\(/.test(code(f)),
    );
    expect(builds.length).toBeGreaterThanOrEqual(2);
    expect(builds.filter((f) => !code(f).includes("onSenderRefused: retireSender"))).toEqual([]);
  });
});
