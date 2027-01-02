import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { activeWorkspace } from "@/lib/viewer";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { checkSendingDomain } from "@/lib/sending-domain-store";

// It asks Resend up to five times, and waits between them.
export const maxDuration = 60;

/**
 * POST /api/workspace/sender/check  (authed): look for the DNS records now.
 *
 * Not recorded for an operator, unlike choosing or removing an address: it only
 * brings forward what the hourly job does by itself.
 */
export async function POST() {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }

  // Each is up to five calls to Resend, which allows so many a second for every
  // client together, their replies included.
  const limit = await rateLimitDurable(`sender-check:${workspace.id}`, { max: 4, windowMs: 60_000 });
  if (!limit.ok) {
    return json({ error: "Too many checks at once. Try again in a minute." }, { status: 429 });
  }

  try {
    const domain = await checkSendingDomain(workspace.id);
    if (!domain) return json({ error: "There’s no address to check." }, { status: 404 });
    return json({ ok: true, domain });
  } catch (err) {
    console.error("[sending-domain] could not check a domain:", err);
    return json({ error: "We couldn’t check just now. Try again in a few minutes." }, { status: 503 });
  }
}
