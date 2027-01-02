import type { BusinessHours, SiteBuilder } from "@/db/schema";
import { BUSINESS_HOURS_RULE, isValidTimeZone, parseBusinessHours } from "./business-hours";
import { FORM_PLATFORMS } from "./form-platforms";
import type { Viewer } from "./viewer";
import { cleanPostalAddress, cleanWorkspaceName } from "./workspace-fields";

/**
 * The setup questions at /getting-started/business — the rules half. Pure, so
 * the form checks an answer with the same function the server does.
 *
 * ── WHY QUESTIONS (2 Jan 2027) ──
 * Jordan: setup "should almost be intuitive and automatic". Until then a new
 * owner landed in an empty inbox beside a checklist, and each step sent them
 * to a different settings page to find the thing to change. One page of
 * questions fills those in together.
 *
 * Nothing is read from the client's website. Eight real homepages were tried
 * first: the name was on all that loaded, which we already have, and the
 * address and opening hours were on none.
 */

export type SetupAnswers = {
  name: string;
  /** Null is "didn't say". */
  siteBuilder: SiteBuilder | null;
  hours: BusinessHours;
  timezone: string;
  autoReply: boolean;
  /** Undefined when it was not asked (a plan with no newsletters); null clears it. */
  postalAddress?: string | null;
};

/** The answer a refusal is about, for the form to point at. Null is the whole form. */
export type SetupField = "name" | "hours";

export type SetupRefusal = { ok: false; field: SetupField | null; error: string };

export function parseSetupAnswers(raw: unknown): { ok: true; answers: SetupAnswers } | SetupRefusal {
  if (!raw || typeof raw !== "object") return refuse(null, "Those answers didn’t arrive. Try again.");
  const o = raw as Record<string, unknown>;

  const name = typeof o.name === "string" ? cleanWorkspaceName(o.name) : null;
  if (!name) return refuse("name", "Your business needs a name.");

  const siteBuilder = o.siteBuilder === null ? null : FORM_PLATFORMS.find((p) => p.id === o.siteBuilder)?.id;
  if (siteBuilder === undefined) return refuse(null, "Pick your website builder from the list.");

  const hours = parseBusinessHours(o.hours);
  if (!hours) return refuse("hours", BUSINESS_HOURS_RULE);
  if (typeof o.timezone !== "string" || !isValidTimeZone(o.timezone)) {
    return refuse(null, "Pick your time zone from the list.");
  }

  if (typeof o.autoReply !== "boolean") return refuse(null, "Choose whether to send the automatic reply.");

  const answers: SetupAnswers = { name, siteBuilder, hours, timezone: o.timezone, autoReply: o.autoReply };
  if (typeof o.postalAddress === "string") answers.postalAddress = cleanPostalAddress(o.postalAddress);
  return { ok: true, answers };
}

function refuse(field: SetupField | null, error: string): SetupRefusal {
  return { ok: false, field, error };
}

/**
 * Should the inbox open the questions first?
 *
 * Only for the owner, and only until somebody has answered or skipped them. A
 * teammate did not come to set the business up, and a Postbox operator looking
 * around inside a client's workspace is not the one being asked.
 */
export function needsSetupQuestions(viewer: Viewer): boolean {
  return (
    !viewer.isAdmin &&
    viewer.workspace !== null &&
    viewer.agentRole === "owner" &&
    viewer.workspace.setupAskedAt === null
  );
}
