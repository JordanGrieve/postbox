import { verifySvixSignature } from "@/lib/svix";
import {
  currentVerifiedEmail,
  removeClerkUser,
  syncClerkUserEmail,
  verifiedPrimaryEmailFromPayload,
  type ClerkUserPayload,
} from "@/lib/clerk-sync";

/**
 * POST /api/webhooks/clerk — user.deleted and user.updated from Clerk.
 *
 * Without it a deleted login kept its agent row (still notified about every
 * new ticket, its address still blocked from every other workspace) and a
 * changed address never reached the row. lib/clerk-sync.ts does the work and
 * says what each event changes.
 *
 * ── THE SIGNATURE IS THE WHOLE OF THE AUTHORISATION ──
 * Public, and it deletes. It FAILS CLOSED: with no CLERK_WEBHOOK_SIGNING_SECRET
 * every request is refused (503) before the body is read, the same posture as
 * the Resend and Stripe webhooks.
 *
 * ── lib/svix.ts, NOT verifyWebhook ──
 * Clerk signs with Svix, the scheme Resend uses, and this repo already has
 * one verifier for it — timing-safe, with the five-minute replay window,
 * tested against both providers' webhooks. Clerk's verifyWebhook would be a
 * second implementation of the same check, and two copies of a verifier is
 * how one of them quietly gets weaker (see that file's header). The secret
 * keeps Clerk's own variable name, so their docs still apply.
 *
 * ── IDEMPOTENT, SO NO EVENT LOG ──
 * Svix delivers at least once. Both handlers are keyed on the Clerk user id
 * and converge: a second user.deleted finds nothing left, a second
 * user.updated finds the address already set. An unhandled event type gets a
 * 200, so Svix does not retry it and eventually disable the endpoint; a
 * failure gets a 500, so it does retry.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ClerkEvent = { type?: unknown; data?: unknown };

export async function POST(req: Request): Promise<Response> {
  const secret = process.env.CLERK_WEBHOOK_SIGNING_SECRET;
  if (!secret) {
    console.error("[clerk-webhook] refusing: CLERK_WEBHOOK_SIGNING_SECRET is not set");
    return new Response("Not configured", { status: 503 });
  }

  // The RAW body: Svix signs the exact bytes.
  const raw = await req.text();
  if (!verifySvixSignature(raw, req.headers, secret)) {
    return new Response("Bad signature", { status: 400 });
  }

  let event: ClerkEvent;
  try {
    event = JSON.parse(raw) as ClerkEvent;
  } catch {
    return new Response("Bad payload", { status: 400 });
  }

  try {
    if (event.type === "user.deleted") {
      const id = userId(event.data);
      if (!id) return new Response("ok", { status: 200 });
      const removed = await removeClerkUser(id);
      console.info(
        "[clerk-webhook] user.deleted %s: workspace=%s promotedOwner=%s noMembersLeft=%s adminUnlinked=%s",
        id,
        removed.workspaceId ?? "none",
        removed.promotedOwner,
        removed.noMembersLeft,
        removed.adminUnlinked,
      );
      if (removed.workspaceId !== null && removed.noMembersLeft) {
        // Kept, with its data. The console marks it "Nobody can sign in".
        console.warn(
          "[clerk-webhook] workspace %d has nobody left who can sign in",
          removed.workspaceId,
        );
      }
    } else if (event.type === "user.updated") {
      const user = userPayload(event.data);
      if (!user) return new Response("ok", { status: 200 });
      // The payload's address only decides whether there is anything to do;
      // what is written is the address Clerk holds now, so an older event
      // retried after a newer one cannot put the old address back.
      if (!verifiedPrimaryEmailFromPayload(user)) return new Response("ok", { status: 200 });
      const email = await currentVerifiedEmail(user.id);
      // An unverified primary address is never written onto a row; a user
      // deleted since is user.deleted's to handle.
      if (!email || email === "gone") return new Response("ok", { status: 200 });
      const result = await syncClerkUserEmail(user.id, email);
      if (result === "taken") {
        console.warn(
          "[clerk-webhook] user.updated %s: %s is held by another agent row; address not synced",
          user.id,
          email,
        );
      }
    }
  } catch (err) {
    console.error(
      "[clerk-webhook] handler failed for %s: %s",
      String(event.type),
      err instanceof Error ? err.message : "unknown",
    );
    return new Response("Handler error", { status: 500 });
  }

  return new Response("ok", { status: 200 });
}

function userId(data: unknown): string | null {
  const id = (data as { id?: unknown } | null)?.id;
  return typeof id === "string" && id ? id : null;
}

/** The fields user.updated is read for, checked rather than assumed. */
function userPayload(data: unknown): ClerkUserPayload | null {
  const d = data as Partial<ClerkUserPayload> | null;
  const id = userId(d);
  if (!id || !Array.isArray(d?.email_addresses)) return null;
  return {
    id,
    primary_email_address_id:
      typeof d.primary_email_address_id === "string" ? d.primary_email_address_id : null,
    email_addresses: d.email_addresses.filter(
      (e): e is ClerkUserPayload["email_addresses"][number] =>
        typeof e?.id === "string" && typeof e?.email_address === "string",
    ),
  };
}
