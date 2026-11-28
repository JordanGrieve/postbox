import "server-only";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  subscribers,
  suppressions,
  type ConsentMethod,
  type SubscriberStatus,
  type SuppressionReason,
} from "@/db/schema";
import { toCsv } from "./csv";
import { normaliseEmail } from "./newsletter";

/**
 * "Export subscribers" on the People tab: the whole audience as a CSV, so
 * nobody is locked in.
 *
 * Every subscriber in every status, and every suppressed address too —
 * including ones with no subscriber row (an address deleted and still
 * blocked). Whoever takes this list to another tool needs to know who must
 * NOT be mailed as much as who may, and a list that silently dropped the
 * unsubscribed is how a migration mails them.
 *
 * The columns are named so this file comes back in through our own import
 * (lib/subscriber-import.ts reads "Status", "Suppressed" and "Consent date")
 * without anybody choosing columns, and without the blocked coming back as
 * subscribed. tests/subscriber-export.test.ts round-trips it.
 */

export const EXPORT_HEADERS = [
  "Email",
  "Name",
  "Status",
  "Suppressed",
  "Consent method",
  "Consent date",
  "Consent evidence",
  "Source",
  "Subscribed at",
  "Unsubscribed at",
] as const;

export type ExportSubscriber = {
  email: string;
  name: string | null;
  status: SubscriberStatus;
  consentMethod: ConsentMethod | null;
  consentAt: Date | null;
  consentSource: string | null;
  source: string | null;
  subscribedAt: Date;
  unsubscribedAt: Date | null;
};

export type ExportSuppression = { email: string; reason: SuppressionReason };

/** Machine words, the same ones a status column elsewhere would carry. */
const SUPPRESSION_WORD: Record<SuppressionReason, string> = {
  hard_bounce: "bounced",
  complaint: "complained",
  manual: "unsubscribed",
};

const iso = (d: Date | null) => (d ? d.toISOString() : "");

/** The rows of the file, header first. Pure; the route adds nothing. */
export function subscriberExportRows(
  people: readonly ExportSubscriber[],
  blocked: readonly ExportSuppression[],
): string[][] {
  const blockedBy = new Map(blocked.map((b) => [normaliseEmail(b.email), b.reason]));
  const listed = new Set<string>();
  const rows: string[][] = [[...EXPORT_HEADERS]];
  for (const p of people) {
    const key = normaliseEmail(p.email);
    listed.add(key);
    const reason = blockedBy.get(key);
    rows.push([
      p.email,
      p.name ?? "",
      p.status,
      reason ? SUPPRESSION_WORD[reason] : "",
      p.consentMethod ?? "",
      iso(p.consentAt),
      p.consentSource ?? "",
      p.source ?? "",
      iso(p.subscribedAt),
      iso(p.unsubscribedAt),
    ]);
  }
  for (const b of blocked) {
    const key = normaliseEmail(b.email);
    if (listed.has(key)) continue;
    listed.add(key);
    // Blocked with no subscriber row: the status is the block itself.
    rows.push([b.email, "", SUPPRESSION_WORD[b.reason], SUPPRESSION_WORD[b.reason], "", "", "", "", "", ""]);
  }
  return rows;
}

/** The CSV text for one workspace. Scoped by the caller's own workspace id. */
export async function subscriberExportCsv(workspaceId: number): Promise<string> {
  const [people, blocked] = await Promise.all([
    db
      .select({
        email: subscribers.email,
        name: subscribers.name,
        status: subscribers.status,
        consentMethod: subscribers.consentMethod,
        consentAt: subscribers.consentAt,
        consentSource: subscribers.consentSource,
        source: subscribers.source,
        subscribedAt: subscribers.subscribedAt,
        unsubscribedAt: subscribers.unsubscribedAt,
      })
      .from(subscribers)
      .where(eq(subscribers.workspaceId, workspaceId))
      .orderBy(asc(subscribers.id)),
    db
      .select({ email: suppressions.email, reason: suppressions.reason })
      .from(suppressions)
      .where(eq(suppressions.workspaceId, workspaceId))
      .orderBy(asc(suppressions.id)),
  ]);
  return toCsv(subscriberExportRows(people, blocked), { bom: true });
}
