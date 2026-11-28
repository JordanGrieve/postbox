import "server-only";
import { and, eq, inArray, max } from "drizzle-orm";
import { db } from "@/db";
import { subscribers, tickets } from "@/db/schema";

/**
 * The facts Settings → Website & email states about the connections: when
 * the website's contact form last delivered something, when an email last
 * did, and when the newsletter sign-up last did. Null means never.
 *
 * Trashed tickets count: the question is "is the form arriving", and a message
 * that arrived and was then deleted did arrive.
 *
 * `email` (28 Nov 2026) is the newest conversation opened by an email to the
 * workspace's Postbox address: sources "email" and "order", which only
 * app/api/inbound writes (the form route always writes "contact_form"). It
 * cannot tell forwarded mail from mail sent straight to the address, so the
 * page says an email arrived, not that forwarding works.
 */
export async function lastArrivals(workspaceId: number): Promise<{
  contactForm: Date | null;
  email: Date | null;
  signup: Date | null;
}> {
  const [[form], [email], [signup]] = await Promise.all([
    db
      .select({ at: max(tickets.createdAt) })
      .from(tickets)
      .where(and(eq(tickets.workspaceId, workspaceId), eq(tickets.source, "contact_form"))),
    db
      .select({ at: max(tickets.createdAt) })
      .from(tickets)
      .where(
        and(
          eq(tickets.workspaceId, workspaceId),
          inArray(tickets.source, ["email", "order"]),
        ),
      ),
    db
      .select({ at: max(subscribers.consentAt) })
      .from(subscribers)
      .where(
        and(
          eq(subscribers.workspaceId, workspaceId),
          eq(subscribers.consentMethod, "signup_form"),
        ),
      ),
  ]);
  return {
    contactForm: form?.at ?? null,
    email: email?.at ?? null,
    signup: signup?.at ?? null,
  };
}
