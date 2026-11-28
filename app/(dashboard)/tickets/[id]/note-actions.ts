"use server";

import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agents, contactNotes } from "@/db/schema";
import { resolveViewer } from "@/lib/viewer";
import { parseId } from "@/lib/ids";
import { checkNote, normaliseContactEmail } from "@/lib/contact-notes";
import type { NoteResult } from "@/components/mail/types";

/**
 * Internal notes on a customer.
 *
 * ── EVERY EXPORT HERE IS A PUBLIC POST ENDPOINT ──
 * A "use server" module's exports are callable by anyone who can guess the
 * action id, with whatever arguments they like. So nothing below trusts the
 * form: the workspace is re-resolved from the session on every call and never
 * read from the request, and the tenancy predicate goes INSIDE the mutating
 * statement rather than into a check performed before it. A delete that reads
 * the note first and then deletes by id is both a TOCTOU gap and, if the id
 * belongs to another workspace, a cross-tenant delete.
 *
 * Reads are NOT here, deliberately: an exported read taking a workspace id
 * would be a public read of any tenant's notes. Same rule as
 * app/(dashboard)/settings/team/queries.ts, which explains it at length.
 */

/** The workspace to write into, and how to attribute the note. */
async function requireAuthor(): Promise<{
  workspaceId: number;
  agentId: number | null;
  label: string;
} | null> {
  const viewer = await resolveViewer();
  if (!viewer.workspace) return null;

  // The agent row for this person IN THIS WORKSPACE. A Postbox operator acting
  // inside a client has no such row, which is why the id is nullable and why
  // the label below is stored regardless.
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, viewer.workspace.id),
        sql`lower(${agents.email}) = ${viewer.email.trim().toLowerCase()}`,
      ),
    )
    .limit(1);

  return {
    workspaceId: viewer.workspace.id,
    agentId: agent?.id ?? null,
    // Snapshot. Never recomputed, so a note keeps saying who wrote it even
    // after that person leaves or changes their address.
    label: viewer.email,
  };
}

/*
  Both actions say what happened (components/mail/types.ts NoteResult). They
  returned nothing until 28 Nov 2026, and the rail cleared the box on submit
  either way, so a note refused for its length — or for a session that had
  ended — was gone without a word.
*/
const SIGNED_OUT: NoteResult = {
  ok: false,
  error: "Your session has ended. Sign in again, then try once more.",
};

export async function addContactNoteAction(formData: FormData): Promise<NoteResult> {
  const author = await requireAuthor();
  if (!author) return SIGNED_OUT;

  const email = normaliseContactEmail(
    String(formData.get("contactEmail") ?? ""),
  );
  if (!email) {
    return { ok: false, error: "This customer has no email address to file a note under." };
  }
  const check = checkNote(String(formData.get("body") ?? ""));
  if (!check.ok) return { ok: false, error: check.error };

  await db.insert(contactNotes).values({
    workspaceId: author.workspaceId,
    contactEmail: email,
    authorAgentId: author.agentId,
    authorLabel: author.label,
    body: check.body,
  });

  revalidatePath("/tickets", "layout");
  return { ok: true };
}

export async function deleteContactNoteAction(
  formData: FormData,
): Promise<NoteResult> {
  const author = await requireAuthor();
  if (!author) return SIGNED_OUT;

  const id = parseId(formData.get("noteId"));
  if (id === null) return { ok: false, error: "That note could not be found." };

  // Tenancy inside the statement: an id from another workspace matches no row
  // and deletes nothing.
  await db
    .delete(contactNotes)
    .where(
      and(
        eq(contactNotes.id, id),
        eq(contactNotes.workspaceId, author.workspaceId),
      ),
    );

  revalidatePath("/tickets", "layout");
  return { ok: true };
}
