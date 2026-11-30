import { describe, it, expect } from "vitest";
import { MAILCHIMP_PAGE, readMailchimpPage } from "../lib/mailchimp-import";

/**
 * Reading sent Mailchimp campaigns (lib/mailchimp-import.ts), against a
 * stand-in for Mailchimp's API. What matters: the request only ever goes to
 * Mailchimp, the key travels in a header and nowhere else, pages chain, and
 * each campaign becomes an issue or a counted skip.
 */

// A made-up key, assembled at runtime: written out whole it is shaped like a
// real one, and GitHub's push protection refuses the commit (30 Nov 2026).
const FAKE_HEX = "0123456789abcdef".repeat(2);
const KEY = [FAKE_HEX, "us21"].join("-");

type Call = { url: string; auth: string | null };

function fakeMailchimp(total: number, opts: { status?: number; brokenContent?: string } = {}) {
  const calls: Call[] = [];
  const campaigns = Array.from({ length: total }, (_, i) => ({
    id: `c${i}`,
    send_time: `2025-0${(i % 9) + 1}-01T10:00:00+00:00`,
    settings: { subject_line: `Issue ${i}`, title: `internal ${i}`, preview_text: i === 0 ? "Hello" : "" },
  }));
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (opts.status) return new Response("{}", { status: opts.status });
    const u = new URL(url);
    if (u.pathname === "/3.0/campaigns") {
      const offset = Number(u.searchParams.get("offset"));
      const count = Number(u.searchParams.get("count"));
      return Response.json({ total_items: total, campaigns: campaigns.slice(offset, offset + count) });
    }
    const id = u.pathname.split("/")[3];
    if (id === opts.brokenContent) return new Response("nope", { status: 500 });
    return Response.json({
      plain_text: `Hello *|FNAME|*,\n\nThis is issue ${id}.\n\n============\nCopyright © 2025\nunsubscribe (*|UNSUB|*)`,
      html: "<p>ignored when there is plain text</p>",
    });
  }) as typeof fetch;
  return { impl, calls };
}

describe("one page", () => {
  it("goes only to the key's own Mailchimp data centre, with the key in a header", async () => {
    const mc = fakeMailchimp(3);
    const page = await readMailchimpPage(KEY, 0, mc.impl);
    expect(page.ok).toBe(true);
    for (const c of mc.calls) {
      expect(new URL(c.url).host).toBe("us21.api.mailchimp.com");
      expect(c.url).not.toContain(KEY);
      expect(c.auth).toBe(`Basic ${btoa(`postbox:${KEY}`)}`);
    }
  });

  it("asks for sent campaigns, newest first", async () => {
    const mc = fakeMailchimp(3);
    await readMailchimpPage(KEY, 0, mc.impl);
    const list = new URL(mc.calls[0]!.url);
    expect(list.searchParams.get("status")).toBe("sent");
    expect(list.searchParams.get("sort_field")).toBe("send_time");
    expect(list.searchParams.get("sort_dir")).toBe("DESC");
  });

  it("makes each campaign an issue: subject line, preview text, send time, cleaned text", async () => {
    const page = await readMailchimpPage(KEY, 0, fakeMailchimp(1).impl);
    if (!page.ok) throw new Error(page.error);
    expect(page.verdicts).toEqual([
      {
        ok: {
          sourceId: "c0",
          subject: "Issue 0",
          preheader: "Hello",
          body: "Hello {first_name},\n\nThis is issue c0.",
          sentAt: new Date("2025-01-01T10:00:00Z"),
        },
      },
    ]);
  });

  it("counts a campaign whose content will not load, rather than losing it", async () => {
    const page = await readMailchimpPage(KEY, 0, fakeMailchimp(2, { brokenContent: "c1" }).impl);
    if (!page.ok) throw new Error(page.error);
    expect(page.verdicts[1]).toEqual({ skip: "invalid", sourceId: "c1" });
  });
});

describe("pages", () => {
  it("chains until the last page, then stops", async () => {
    const total = MAILCHIMP_PAGE * 2 + 3;
    const mc = fakeMailchimp(total);
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = await readMailchimpPage(KEY, offset, mc.impl);
      if (!page.ok) throw new Error(page.error);
      expect(page.total).toBe(total);
      for (const v of page.verdicts) seen.push("ok" in v ? v.ok.sourceId : v.sourceId);
      offset = page.nextOffset;
    }
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
  });
});

describe("refusals", () => {
  it("refuses a key that is not shaped like one, without calling anybody", async () => {
    const mc = fakeMailchimp(1);
    const page = await readMailchimpPage(`${KEY}.evil.example`, 0, mc.impl);
    expect(page).toMatchObject({ ok: false, status: 400 });
    expect(mc.calls).toHaveLength(0);
  });

  it("says when Mailchimp does not accept the key", async () => {
    const page = await readMailchimpPage(KEY, 0, fakeMailchimp(1, { status: 401 }).impl);
    expect(page).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/did not accept that API key/) });
  });

  it("says when Mailchimp cannot be reached", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await readMailchimpPage(KEY, 0, down)).toMatchObject({ ok: false, status: 502 });
  });
});
