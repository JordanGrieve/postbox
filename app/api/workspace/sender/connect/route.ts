import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { activeWorkspace } from "@/lib/viewer";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { dnsSetupLink } from "@/lib/sending-domain-store";

/**
 * GET /api/workspace/sender/connect  (authed)
 *
 * A link to follow: it ends at the domain's DNS provider, on the page that adds
 * the records for its owner, or back at our settings when there is no such page.
 */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }

  const limit = await rateLimitDurable(`sender-connect:${workspace.id}`, { max: 4, windowMs: 60_000 });
  const link = limit.ok
    ? await dnsSetupLink(workspace.id).catch((err: unknown) => {
        console.error("[sending-domain] could not get a DNS link:", err);
        return null;
      })
    : null;
  return new Response(null, {
    status: 303,
    headers: { Location: link ?? "/settings/website", "Cache-Control": "no-store" },
  });
}
