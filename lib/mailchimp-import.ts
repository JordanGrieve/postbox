import "server-only";
import {
  finishIssue,
  htmlToNewsletterText,
  mailchimpDataCentre,
  mailchimpTextToNewsletterText,
  type IssueVerdict,
} from "./newsletter-import";

/**
 * Reading a client's sent Mailchimp campaigns, a page at a time
 * (lib/newsletter-import.ts has the why).
 *
 * ── THE KEY ──
 * Pasted by the client, used for the requests of one page, never stored or
 * logged. The host is built from the key's data-centre suffix, and only a
 * suffix mailchimpDataCentre accepts gets that far, so a pasted value cannot
 * point this server at anything but *.api.mailchimp.com.
 *
 * ── A PAGE IS SMALL ──
 * One list request plus one content request per campaign, so a page is
 * MAILCHIMP_PAGE campaigns: comfortably inside a function's time limit even
 * when Mailchimp is slow. The browser asks for the next page until there is
 * none.
 */

export const MAILCHIMP_PAGE = 10;
const TIMEOUT_MS = 12_000;

export type MailchimpPage =
  | { ok: true; total: number; verdicts: IssueVerdict[]; nextOffset: number | null }
  | { ok: false; error: string; status: number };

type Fetch = typeof fetch;

type CampaignListJson = {
  total_items?: number;
  campaigns?: {
    id?: string;
    send_time?: string;
    settings?: { subject_line?: string; title?: string; preview_text?: string };
  }[];
};

export async function readMailchimpPage(
  apiKey: string,
  offset: number,
  fetchImpl: Fetch = fetch,
): Promise<MailchimpPage> {
  const dc = mailchimpDataCentre(apiKey);
  if (!dc) {
    return {
      ok: false,
      status: 400,
      error: "That does not look like a Mailchimp API key. It ends in a dash and a few letters and numbers, like -us21.",
    };
  }
  const base = `https://${dc}.api.mailchimp.com/3.0`;
  const headers = { Authorization: `Basic ${btoa(`postbox:${apiKey.trim()}`)}` };
  const get = (path: string) =>
    fetchImpl(`${base}${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });

  let list: CampaignListJson;
  try {
    const params = new URLSearchParams({
      status: "sent",
      sort_field: "send_time",
      sort_dir: "DESC",
      count: String(MAILCHIMP_PAGE),
      offset: String(offset),
      fields:
        "total_items,campaigns.id,campaigns.send_time,campaigns.settings.subject_line,campaigns.settings.title,campaigns.settings.preview_text",
    });
    const res = await get(`/campaigns?${params}`);
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 400, error: "Mailchimp did not accept that API key. Check it, or create a new one." };
    }
    if (!res.ok) {
      return { ok: false, status: 502, error: "Mailchimp did not answer properly. Try again in a minute." };
    }
    list = (await res.json()) as CampaignListJson;
  } catch {
    return { ok: false, status: 502, error: "We could not reach Mailchimp. Try again in a minute." };
  }

  const campaigns = (list.campaigns ?? []).filter((c) => typeof c.id === "string" && /^[a-z0-9]+$/i.test(c.id));
  const total = Number(list.total_items ?? 0);

  const verdicts = await Promise.all(
    campaigns.map(async (c): Promise<IssueVerdict> => {
      const sourceId = c.id!;
      try {
        const res = await get(`/campaigns/${sourceId}/content?fields=plain_text,html`);
        if (!res.ok) return { skip: "invalid", sourceId };
        const content = (await res.json()) as { plain_text?: string; html?: string };
        const body = content.plain_text?.trim()
          ? mailchimpTextToNewsletterText(content.plain_text)
          : htmlToNewsletterText(content.html ?? "");
        return finishIssue({
          sourceId,
          title: c.settings?.subject_line || c.settings?.title || "",
          subtitle: c.settings?.preview_text ?? null,
          sentAt: c.send_time ?? null,
          body,
        });
      } catch {
        return { skip: "invalid", sourceId };
      }
    }),
  );

  const next = offset + MAILCHIMP_PAGE;
  return { ok: true, total, verdicts, nextOffset: campaigns.length === MAILCHIMP_PAGE && next < total ? next : null };
}
