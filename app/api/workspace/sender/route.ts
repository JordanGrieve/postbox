import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { activeWorkspace } from "@/lib/viewer";
import { getWorkspaceEntitlement } from "@/lib/billing-query";
import { OWN_DOMAINS } from "@/lib/config";
import { recordOperatorAction } from "@/lib/operator-actions";
import { hasOwnAddress } from "@/lib/pricing";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { parseSenderAddress } from "@/lib/sending-domain";
import {
  getSendingDomain,
  removeSendingDomain,
  setSenderAddress,
  type SetSenderResult,
} from "@/lib/sending-domain-store";

// setSenderAddress counts on a request being dead two minutes after it began.
export const maxDuration = 60;

/** Why it was not added, for the person who asked. */
const REFUSED = {
  has_another: {
    status: 409,
    error: "You already have a different domain set up. Remove that one first, then add this one.",
  },
  // It does not say which, because the other one may be somebody else's.
  taken: {
    status: 409,
    error:
      "That domain is already set up somewhere else, in Postbox or with the service that sends our email. Get in touch and we’ll sort it out.",
  },
  invalid: {
    status: 400,
    error: "Our email service didn’t recognise that domain. Check the spelling and try again.",
  },
  // Trying again will not help them until we have bought more room.
  full: {
    status: 503,
    error: "We can’t set up another address just now. Get in touch and we’ll make room for yours.",
  },
  unavailable: {
    status: 503,
    error: "We couldn’t set that up just now. Try again in a few minutes, or get in touch if it keeps happening.",
  },
} satisfies Record<Extract<SetSenderResult, { ok: false }>["reason"], { status: number; error: string }>;

/**
 * PUT /api/workspace/sender  (authed)
 * Body: { address: "hello@shop.com" }, the address this workspace's email is to
 * come from. It is used once the domain's DNS records have been found.
 */
export async function PUT(req: Request) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }
  // Adding one is for a plan. Somebody who has one and is back on a trial keeps
  // it, and can still change the name before the @.
  const entitlement = await getWorkspaceEntitlement(workspace.id);
  if (!hasOwnAddress(entitlement?.plan ?? "trial") && !(await getSendingDomain(workspace.id))) {
    return json(
      { error: "Your own address isn’t part of the trial. You can add one once you’re on a plan." },
      { status: 403 },
    );
  }

  let body: { address?: unknown } = {};
  try {
    const parsed: unknown = await req.json();
    if (parsed && typeof parsed === "object") body = parsed;
  } catch {
    // An unreadable body is an address nobody typed, refused below in words.
  }
  const address = parseSenderAddress(body.address, OWN_DOMAINS);
  if (!address.ok) return json({ error: address.error }, { status: 400 });

  // Each new domain is a call to Resend and takes one of the places our plan
  // there allows. A typing mistake is neither.
  const limit = await rateLimitDurable(`sender:${workspace.id}`, { max: 10, windowMs: 60 * 60_000 });
  if (!limit.ok) {
    return json({ error: "Too many changes at once. Try again in an hour." }, { status: 429 });
  }

  // A Postbox operator changing this as the client is recorded first, or
  // refused (lib/operator-actions.ts).
  const unrecorded = await recordOperatorAction(
    "operator_settings_changed",
    `Website & email: own address at ${address.value.domain}`,
  );
  if (unrecorded) return json({ error: unrecorded }, { status: 503 });

  const set = await setSenderAddress(workspace.id, address.value).catch((err: unknown): SetSenderResult => {
    console.error("[sending-domain] could not add a domain:", err);
    return { ok: false, reason: "unavailable" };
  });
  if (!set.ok) {
    if (set.reason === "taken") {
      // Somebody has to sort this one out by hand, so say so before they ask.
      console.error(
        "[sending-domain] workspace %d was told its domain is taken. DEPLOYMENT.md says how to hand one over",
        workspace.id,
      );
    }
    const { status, error } = REFUSED[set.reason];
    return json({ error }, { status });
  }
  return json({ ok: true, domain: set.domain });
}

/** DELETE /api/workspace/sender  (authed): go back to Postbox's address. */
export async function DELETE() {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }

  const limit = await rateLimitDurable(`sender-remove:${workspace.id}`, { max: 10, windowMs: 60 * 60_000 });
  if (!limit.ok) {
    return json({ error: "Too many changes at once. Try again in an hour." }, { status: 429 });
  }

  const unrecorded = await recordOperatorAction(
    "operator_settings_changed",
    "Website & email: own address removed",
  );
  if (unrecorded) return json({ error: unrecorded }, { status: 503 });

  await removeSendingDomain(workspace.id);
  return json({ ok: true });
}
