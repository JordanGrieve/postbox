import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  autoReplies,
  campaigns,
  contactNotes,
  subscribers,
  suppressions,
  tickets,
  type Ticket,
  type Workspace,
} from "@/db/schema";
import type { Viewer } from "@/lib/viewer";
import {
  createTicket,
  exportWorkspaceData,
  getTicket,
  messageIdExists,
  setTicketStatus,
  upsertContact,
} from "@/lib/data";
import { searchWorkspace } from "@/lib/search";
import { DEFAULT_WELCOME, upsertWelcomeEmail } from "@/lib/welcome-store";
import { listMailPage, mailCounts, listContactNotes } from "@/app/(dashboard)/queries";
import { getSubscriberDetail, listSubscriberPage } from "@/app/(dashboard)/subscribers/queries";
import { testEmail, throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * Two clients, the same customer, the same words: neither can see or change
 * anything of the other's.
 *
 * tests/tenancy-invariants.test.ts reads every statement for a workspace
 * predicate, which catches one that was forgotten. It cannot tell a predicate
 * that is there and wrong (an OR, a join on the wrong column). This asks
 * Postgres.
 */

const h = vi.hoisted(() => ({ viewer: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/viewer", () => ({ resolveViewer: h.viewer }));

const { deleteContactNoteAction } = await import("@/app/(dashboard)/tickets/[id]/note-actions");

/** The part of a viewer the route reads, checked against the real one. */
type Seen = Pick<Viewer, "isAdmin" | "email"> & { workspace: Pick<Workspace, "id"> };

const WORD = "marmalade";
const MESSAGE_ID = "<dbtest-isolation@example.com>";
let mine: ThrowawayWorkspace;
let theirs: ThrowawayWorkspace;
let customer: string;
let myTicket: Ticket;
let theirTicket: Ticket;

async function enquiry(workspaceId: number, subject: string, messageId: string | null = null) {
  await upsertContact(workspaceId, `Ann ${WORD}`, customer);
  return createTicket({
    workspaceId,
    source: "contact_form",
    customerName: `Ann ${WORD}`,
    customerEmail: customer,
    subject,
    body: `Do you sell ${WORD}?`,
    messageId,
  });
}

beforeAll(async () => {
  mine = await throwawayWorkspace("isolation-mine");
  theirs = await throwawayWorkspace("isolation-theirs");
  customer = testEmail("shared-customer");
  myTicket = await enquiry(mine.id, `${WORD} for me`);
  theirTicket = await enquiry(theirs.id, `${WORD} for them`, MESSAGE_ID);
});

afterAll(async () => {
  await mine?.remove();
  await theirs?.remove();
});

describe("another client's conversation", () => {
  it("cannot be opened by its number", async () => {
    expect(await getTicket(mine.id, theirTicket.id)).toBeNull();
    expect(await getTicket(theirs.id, theirTicket.id)).toMatchObject({ id: theirTicket.id });
  });

  it("cannot be closed by its number", async () => {
    expect(await setTicketStatus(mine.id, theirTicket.id, "closed")).toBeNull();
    expect(await getTicket(theirs.id, theirTicket.id)).toMatchObject({ status: "open" });
  });

  it("is not in the list, the counts or the export", async () => {
    expect((await listMailPage(mine.id, "inbox", 1)).map((t) => t.id)).toEqual([myTicket.id]);
    expect(await mailCounts(mine.id)).toEqual({ inbox: 1, closed: 0 });

    const data = await exportWorkspaceData(mine.id);
    expect(data?.tickets.map((t) => t.id)).toEqual([myTicket.id]);
    expect(data?.messages.map((m) => m.ticketId)).toEqual([myTicket.id]);
    expect(data?.contacts).toHaveLength(1);
  });

  it("does not make an email look like one we already have", async () => {
    // Matched across the platform until 21 Nov 2026, so a customer writing to
    // two clients reached only the first.
    expect(await messageIdExists(MESSAGE_ID, theirs.id)).toBe(true);
    expect(await messageIdExists(MESSAGE_ID, mine.id)).toBe(false);
  });
});

describe("search", () => {
  it("finds the customer, the conversation and the message, in this workspace only", async () => {
    const found = await searchWorkspace(mine.id, WORD);
    expect(found.tickets.items.map((t) => t.id)).toEqual([myTicket.id]);
    expect(found.messages.items.map((m) => m.ticketId)).toEqual([myTicket.id]);
    expect(found.contacts.items).toHaveLength(1);
    expect(found.contacts.items[0]).toMatchObject({ rawEmail: customer, ticketCount: 1 });
  });

  it("treats a wildcard as the character somebody typed", async () => {
    expect((await searchWorkspace(mine.id, "%%")).total).toBe(0);
    expect((await searchWorkspace(mine.id, "m_rmalade")).total).toBe(0);
  });

  it("leaves out a deleted conversation and its messages", async () => {
    const gone = await enquiry(mine.id, `${WORD} thrown away`);
    await db.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, gone.id));
    const found = await searchWorkspace(mine.id, WORD);
    expect(found.tickets.items.map((t) => t.id)).toEqual([myTicket.id]);
    expect(found.messages.items.map((m) => m.ticketId)).toEqual([myTicket.id]);
  });
});

describe("notes about a customer both clients have", () => {
  async function note(workspaceId: number, body: string) {
    const [row] = await db
      .insert(contactNotes)
      .values({ workspaceId, contactEmail: customer, authorLabel: "test", body })
      .returning({ id: contactNotes.id });
    return row!.id;
  }

  it("are each client's own, to read and to delete", async () => {
    const own = await note(mine.id, "mine");
    const id = await note(theirs.id, "theirs");
    expect((await listContactNotes(mine.id, customer)).map((n) => n.body)).toEqual(["mine"]);

    h.viewer.mockResolvedValue({
      workspace: { id: mine.id },
      email: mine.ownerEmail,
      isAdmin: false,
    } satisfies Seen);
    const remove = (noteId: number) => {
      const form = new FormData();
      form.set("noteId", String(noteId));
      return deleteContactNoteAction(form);
    };
    await remove(id);
    expect((await listContactNotes(theirs.id, customer)).map((n) => n.body)).toEqual(["theirs"]);
    await remove(own);
    expect(await listContactNotes(mine.id, customer)).toEqual([]);
  });
});

describe("another client's subscriber", () => {
  it("cannot be opened or listed, and a block of theirs is not a block of ours", async () => {
    const person = { email: customer, consentMethod: "manual", consentAt: new Date() } as const;
    const [a] = await db
      .insert(subscribers)
      .values({ workspaceId: mine.id, ...person })
      .returning();
    const [b] = await db
      .insert(subscribers)
      .values({ workspaceId: theirs.id, ...person })
      .returning();
    // Capitals and spaces, as rows older than lib/suppressions.ts have.
    await db.insert(suppressions).values({
      workspaceId: theirs.id,
      email: ` ${customer.toUpperCase()} `,
      reason: "complaint",
    });

    expect(await getSubscriberDetail(mine.id, b!.id)).toBeNull();
    expect((await listSubscriberPage(mine.id, null, 1)).rows.map((r) => r.id)).toEqual([a!.id]);
    expect((await getSubscriberDetail(mine.id, a!.id))?.suppression).toBeNull();
    expect((await getSubscriberDetail(theirs.id, b!.id))?.suppression).toMatchObject({
      reason: "complaint",
    });
  });
});

describe("the file a client downloads", () => {
  let closing: ThrowawayWorkspace;
  let neighbour: ThrowawayWorkspace;

  beforeAll(async () => {
    closing = await throwawayWorkspace("export-mine");
    neighbour = await throwawayWorkspace("export-other");
  });
  afterAll(async () => {
    await closing?.remove();
    await neighbour?.remove();
  });

  it("exports their own notes, subscribers and newsletters, and nobody else's", async () => {
    // Settings offers this file to somebody about to close their workspace,
    // which deletes all of these. Until 28 Dec 2026 none of them were in it.
    // The neighbour's go in first: the welcome email and automatic reply are read
    // as one row, and without the workspace filter that row has to be theirs.
    for (const [ws, whose] of [[neighbour, "theirs"], [closing, "mine"]] as const) {
      await db.insert(contactNotes).values({
        workspaceId: ws.id,
        contactEmail: customer,
        authorLabel: whose,
        body: `${whose} note`,
      });
      await db.insert(subscribers).values({
        workspaceId: ws.id,
        email: `${whose}.${customer}`,
        name: "Ann",
        status: "subscribed",
        consentMethod: "manual",
        consentAt: new Date("2026-03-01"),
        consentSource: whose,
      });
      await db
        .insert(suppressions)
        .values({ workspaceId: ws.id, email: `blocked.${whose}.${customer}`, reason: "complaint" });
      await db.insert(campaigns).values({
        workspaceId: ws.id,
        name: `${whose} newsletter`,
        subject: `${whose} subject`,
        body: `${whose} words`,
        templateKey: "postcard",
      });
      await upsertWelcomeEmail(ws.id, { ...DEFAULT_WELCOME, subject: `${whose} welcome` });
      await db
        .insert(autoReplies)
        .values({ workspaceId: ws.id, subject: `${whose} reply`, body: `${whose} thanks` });
    }

    const data = await exportWorkspaceData(closing.id);
    expect(data?.notes).toMatchObject([{ contactEmail: customer, author: "mine", body: "mine note" }]);
    expect(data?.subscribers).toMatchObject([
      { email: `mine.${customer}`, status: "subscribed", consentMethod: "manual", consentSource: "mine" },
    ]);
    expect(data?.blockedAddresses).toMatchObject([
      { email: `blocked.mine.${customer}`, reason: "complaint" },
    ]);
    expect(data?.newsletters).toMatchObject([
      { name: "mine newsletter", subject: "mine subject", body: "mine words", status: "draft" },
    ]);
    expect(data?.welcomeEmail).toMatchObject({ subject: "mine welcome" });
    expect(data?.autoReply).toMatchObject({ subject: "mine reply", body: "mine thanks" });

    const file = JSON.stringify(data);
    expect(file).not.toContain("theirs");
    // Keys and reply tokens are not anybody's data, and this file is emailed about.
    expect(file).not.toMatch(/token|apiKey|"ip"/i);
  });
});
