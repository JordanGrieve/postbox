import { auth } from "@clerk/nextjs/server";
import { contentDisposition, isPicture } from "@/lib/attachments";
import { copyFile, fileInWorkspace } from "@/lib/attachment-store";
import { openFile } from "@/lib/file-store";
import { parseId } from "@/lib/ids";
import { recordImpersonationRead } from "@/lib/impersonation-reads";
import { activeWorkspace, currentImpersonation } from "@/lib/viewer";

/**
 * GET /api/attachments/:id  (authed): one file from a conversation.
 *
 * ── A FILE FROM A STRANGER NEVER OPENS AS PART OF POSTBOX ──
 * Anybody can email one in, and nothing checks it for viruses. So it is only
 * ever saved, except for the pictures a browser draws, and those are told by
 * their own bytes (sniffType). next.config.ts also gives this address a policy
 * that runs nothing, in case a browser opens one anyway.
 *
 * ── KEPT BY THE BROWSER, BUT ASKED FOR EVERY TIME ──
 * A file never changes, so a second look costs nothing to send. It still has
 * to be asked for, so a page cannot show it to somebody who has signed out. The
 * browser's own Back button may, as it may anything it still has open.
 */
export async function GET(req: Request, ctx: RouteContext<"/api/attachments/[id]">) {
  const { userId } = await auth();
  if (!userId) return new Response("Sign in to open this file.", { status: 401 });

  const id = parseId((await ctx.params).id);
  const workspace = await activeWorkspace();
  const found = id !== null && workspace ? await fileInWorkspace(workspace.id, id) : null;
  if (!found || !workspace) return say(404, "There is no such file.");

  // The client's access log says which conversations we looked into.
  const impersonation = await currentImpersonation();
  if (impersonation?.session) {
    await recordImpersonationRead(impersonation.session.id, found.ticketId, "file");
  }

  // A customer's file not copied yet, because its email has only just come.
  const file = found.state === "pending" ? await copyFile(workspace.id, found) : found;
  if (file?.state === "pending") return say(503, "This file hasn’t been saved here yet. Try again later.");
  if (!file?.storageKey) return say(404, "This file wasn’t kept. Ask for it to be sent again.");

  const headers = {
    "Cache-Control": "private, no-cache",
    ETag: `"${file.id}"`,
  };
  if (req.headers.get("if-none-match")?.includes(headers.ETag)) {
    return new Response(null, { status: 304, headers });
  }

  const body = await openFile(file.storageKey);
  if (!body) {
    console.error("[attachments] file %d is missing from the store", file.id);
    return say(404, "This file couldn’t be found.");
  }
  return new Response(body, {
    headers: {
      ...headers,
      "Content-Type": file.mimeType,
      "Content-Length": String(file.byteSize),
      "Content-Disposition": contentDisposition(isPicture(file.mimeType) ? "inline" : "attachment", file.filename),
    },
  });
}

/** In words, because a link opens this and there is no page to say it on. */
function say(status: number, words: string): Response {
  return new Response(words, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
