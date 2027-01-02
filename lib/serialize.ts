import type {
  Ticket,
  TicketMessage,
  TicketSource,
  TicketStatus,
  MessageDirection,
  DeliveryStatus,
} from "@/db/schema";
// "./ticket-format", not "./tickets": this module is reachable from client
// components (components/mail/Thread.tsx), and lib/tickets imports the
// server-only lib/config. See the header of lib/ticket-format.ts.
import { relativeTime, formatTicketRef } from "./ticket-format";
import type { FileDTO } from "./attachments";

export type TicketDTO = {
  id: number;
  ref: string;
  source: TicketSource;
  orderId: string | null;
  customerName: string;
  customerEmail: string;
  subject: string;
  status: TicketStatus;
  timeShort: string;
};

export type MessageDTO = {
  id: number;
  direction: MessageDirection;
  body: string;
  /** ISO timestamp — formatted in the BROWSER so it shows the viewer's
   * timezone (server-side formatting rendered UTC for everyone). */
  sentAtIso: string;
  /**
   * Outbound only, and null means "not applicable" rather than "unknown".
   *
   * Advanced by the Resend webhook. Before 23 Aug 2026 this column was never
   * populated, so the thread said "Sent" for everything — including replies
   * that had bounced hours earlier.
   */
  deliveryStatus: DeliveryStatus | null;
  /** What came with it, or went with it. */
  files: FileDTO[];
};

export function toTicketDTO(t: Ticket, now: Date = new Date()): TicketDTO {
  return {
    id: t.id,
    ref: formatTicketRef(t.id),
    source: t.source,
    orderId: t.orderId,
    customerName: t.customerName,
    customerEmail: t.customerEmail,
    subject: t.subject,
    status: t.status,
    timeShort: relativeTime(t.updatedAt, now),
  };
}

/** `files` has to be given, so a screen cannot leave them out unnoticed. */
export function toMessageDTO(m: TicketMessage, files: FileDTO[]): MessageDTO {
  return {
    id: m.id,
    direction: m.direction,
    body: m.body,
    sentAtIso:
      m.sentAt instanceof Date ? m.sentAt.toISOString() : String(m.sentAt),
    deliveryStatus: m.deliveryStatus,
    files,
  };
}

/**
 * Human timestamp like "Today, 9:24 AM" / "Yesterday, 5:02 PM" / "3 Jul, 4:12 PM".
 *
 * Relative and local-time, for a conversation thread. Deliberately different
 * from lib/utc-time.ts's formatDateTime (absolute, UTC, for audit records);
 * same name, different question, so check which one you import.
 */
export function formatDateTime(input: Date | string, now: Date = new Date()): string {
  const d = typeof input === "string" ? new Date(input) : input;
  const time = d.toLocaleTimeString("en-GB", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const startOf = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((startOf(now) - startOf(d)) / 86_400_000);

  if (dayDiff === 0) return `Today, ${time}`;
  if (dayDiff === 1) return `Yesterday, ${time}`;
  if (dayDiff > 1 && dayDiff < 7) return `${dayDiff} days ago, ${time}`;
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${date}, ${time}`;
}
