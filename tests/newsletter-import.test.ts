import { describe, it, expect } from "vitest";
import {
  describeIssueImport,
  htmlToNewsletterText,
  issueBatchAddsUp,
  mailchimpDataCentre,
  mailchimpTextToNewsletterText,
  normaliseIssue,
  parseIssueDate,
  readHtmlIssue,
  readSubstackPosts,
} from "../lib/newsletter-import";
import { CAMPAIGN_BODY_MAX, CAMPAIGN_SUBJECT_MAX } from "../lib/newsletter";

/**
 * Past newsletters from another tool, the pure half (lib/newsletter-import.ts).
 * A Postbox body is plain text, so every issue is converted; these pin what
 * survives the conversion and what is thrown away.
 */

describe("an issue's HTML as a Postbox body", () => {
  it("keeps paragraphs as paragraphs, and line breaks as line breaks", () => {
    expect(htmlToNewsletterText("<p>Hello there.</p><p>Second<br>line two</p>")).toBe(
      "Hello there.\n\nSecond\nline two",
    );
  });

  it("puts a link's address after its words, so the rendered email links it", () => {
    expect(htmlToNewsletterText('<p>Read <a href="https://shop.example/new">our new range</a> today.</p>')).toBe(
      "Read our new range (https://shop.example/new) today.",
    );
  });

  it("does not repeat an address that is already the link's words", () => {
    expect(htmlToNewsletterText('<p><a href="https://shop.example/">shop.example</a></p>')).toBe("shop.example");
  });

  it("drops links that go nowhere a reader can follow", () => {
    expect(htmlToNewsletterText('<p><a href="javascript:alert(1)">click</a> <a href="mailto:a@b.c">mail</a></p>')).toBe(
      "click mail",
    );
  });

  it("writes lists as lists, numbered when they were", () => {
    expect(htmlToNewsletterText("<ul><li>Bread</li><li>Cake</li></ul><ol><li>Mix</li><li>Bake</li></ol>")).toBe(
      "- Bread\n- Cake\n\n1. Mix\n2. Bake",
    );
  });

  it("decodes entities, named and numbered", () => {
    expect(htmlToNewsletterText("<p>Fish &amp; chips &mdash; &pound;5 &#8217;til &#x1F35E;</p>")).toBe(
      "Fish & chips — £5 ’til 🍞",
    );
  });

  it("throws away scripts, styles, the head and comments", () => {
    const html =
      "<html><head><title>T</title><style>p{color:red}</style></head><body><!-- x --><script>alert(1)</script><p>Only this.</p></body></html>";
    expect(htmlToNewsletterText(html)).toBe("Only this.");
  });

  it("leaves out Substack's subscribe and share furniture", () => {
    const html = `
      <p>The news.</p>
      <div class="subscription-widget-wrap"><div class="subscription-widget"><p>Subscribe now</p><form><input type="email"></form></div></div>
      <p class="button-wrapper"><a class="button" href="https://x.substack.com/subscribe"><span>Subscribe</span></a></p>
      <p>The end.</p>`;
    expect(htmlToNewsletterText(html)).toBe("The news.\n\nThe end.");
  });

  it("drops pictures and keeps their caption", () => {
    expect(
      htmlToNewsletterText('<figure><img src="https://cdn/x.jpg" alt="A loaf"><figcaption>Our sourdough</figcaption></figure>'),
    ).toBe("Our sourdough");
  });

  it("emits no markup, whatever the input", () => {
    const out = htmlToNewsletterText('<p>a</p><img src=x onerror="alert(1)"><svg><script>1</script></svg><p>b &lt;i&gt;</p>');
    expect(out).toBe("a\n\nb <i>");
    // The one "<" is decoded text, which the renderer escapes again.
    expect(out).not.toMatch(/<(img|svg|script)/i);
  });

  it("drops ruled lines that were only decoration", () => {
    expect(htmlToNewsletterText("<p>One</p><p>* * *</p><p>Two</p>")).toBe("One\n\nTwo");
  });
});

describe("Mailchimp's plain text as a Postbox body", () => {
  const plain = [
    "View this email in your browser (*|ARCHIVE|*)",
    "",
    "** Spring is here",
    "------------------------------------------------------------",
    "",
    "Hello *|FNAME|*, our spring loaves are back.",
    "",
    "Order online (https://bakery.example/order)",
    "",
    "",
    "============================================================",
    "Copyright © 2024 Open Door Bakery, All rights reserved.",
    "Our mailing address is:",
    "*|HTML:LIST_ADDRESS_HTML|*",
    "unsubscribe from this list (*|UNSUB|*)",
  ].join("\n");
  const out = mailchimpTextToNewsletterText(plain);

  it("keeps the words and the links", () => {
    expect(out).toContain("Spring is here");
    // Mailchimp's first-name tag becomes Postbox's, so a duplicate still greets.
    expect(out).toContain("Hello {first_name}, our spring loaves are back.");
    expect(out).toContain("Order online (https://bakery.example/order)");
  });

  it("removes merge tags, the browser link and the heading marks", () => {
    expect(out).not.toContain("*|");
    expect(out).not.toMatch(/View this email/);
    expect(out).not.toMatch(/^\*\* /m);
  });

  it("cuts the footer", () => {
    expect(out).not.toMatch(/Copyright|mailing address|unsubscribe/i);
  });
});

describe("Substack's posts.csv", () => {
  // The header row of a real export, as Ghost's Substack fixtures and a
  // writer's report give it (docs/NEWSLETTER-IMPORT.md).
  const csv = [
    "post_id,post_date,is_published,email_sent_at,inbox_sent_at,type,audience,title,subtitle,podcast_url",
    "101.first-post,2023-01-03T09:00:00.000Z,true,2023-01-03T09:05:00.000Z,,newsletter,everyone,First post,A beginning,",
    "102.a-draft,2023-02-01T09:00:00.000Z,false,,,newsletter,everyone,A draft,,",
    '103.second-post,2024-06-10T08:00:00.000Z,true,,,newsletter,only_paid,"Second, with a comma",,',
    "../evil,2024-06-10T08:00:00.000Z,true,,,newsletter,everyone,Escape,,",
  ].join("\n");

  it("reads published posts, newest first, and leaves drafts out", () => {
    const posts = readSubstackPosts(csv);
    expect(posts?.map((p) => p.postId)).toEqual(["103.second-post", "101.first-post"]);
  });

  it("takes the emailed time, else the published time", () => {
    const [second, first] = readSubstackPosts(csv)!;
    expect(first!.sentAt).toBe("2023-01-03T09:05:00.000Z");
    expect(second!.sentAt).toBe("2024-06-10T08:00:00.000Z");
  });

  it("points at the post's HTML file, and never outside posts/", () => {
    const posts = readSubstackPosts(csv)!;
    expect(posts.find((p) => p.postId === "101.first-post")?.htmlPath).toBe("posts/101.first-post.html");
    expect(posts.some((p) => p.postId.includes(".."))).toBe(false);
  });

  it("reads quoted titles and the subtitle", () => {
    const posts = readSubstackPosts(csv)!;
    expect(posts[0]!.title).toBe("Second, with a comma");
    expect(posts[1]!.subtitle).toBe("A beginning");
  });

  it("finds columns by name, whatever their order", () => {
    const reordered = "title,post_id,is_published,post_date\nHi,9.hi,true,2025-05-05";
    expect(readSubstackPosts(reordered)?.[0]).toMatchObject({ postId: "9.hi", title: "Hi" });
  });

  it("says when the file is not a posts.csv at all", () => {
    expect(readSubstackPosts("email,active_subscription\na@b.c,false")).toBeNull();
  });
});

describe("an uploaded HTML file", () => {
  it("takes the title from <title>, and the date from the page when it has one", () => {
    const html =
      '<html><head><title>Spring &amp; summer</title><meta property="article:published_time" content="2025-03-14T10:00:00Z"></head><body><p>x</p></body></html>';
    expect(readHtmlIssue("spring.html", html)).toEqual({ title: "Spring & summer", sentAt: "2025-03-14T10:00:00.000Z" });
  });

  it("falls back to the first heading, then the file name, and invents no date", () => {
    expect(readHtmlIssue("x.html", "<h1>Big <em>news</em></h1>")).toEqual({ title: "Big news", sentAt: null });
    expect(readHtmlIssue("summer-sale_2024.html", "<p>hi</p>")).toEqual({ title: "summer sale 2024", sentAt: null });
  });
});

describe("dates", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  it("reads the forms exports use", () => {
    expect(parseIssueDate("2023-04-21 11:16:57", now)?.toISOString()).toBe(new Date("2023-04-21T11:16:57").toISOString());
    expect(parseIssueDate("2023-04-21T11:16:57+00:00", now)?.toISOString()).toBe("2023-04-21T11:16:57.000Z");
    expect(parseIssueDate("2023-04-21", now)?.toISOString()).toBe("2023-04-21T00:00:00.000Z");
  });
  it("refuses placeholders, the future and anything else", () => {
    expect(parseIssueDate("1970-01-01T00:00:00Z", now)).toBeNull();
    expect(parseIssueDate("2027-06-01", now)).toBeNull();
    expect(parseIssueDate("21/04/2023", now)).toBeNull();
    expect(parseIssueDate("", now)).toBeNull();
  });
});

describe("what the server accepts", () => {
  it("makes a campaign's subject, preheader, body and date from an issue", () => {
    const v = normaliseIssue({
      sourceId: "101.first",
      title: "  First   post ",
      subtitle: "A beginning",
      sentAt: "2023-01-03T09:05:00.000Z",
      html: "<p>Hello.</p>",
    });
    expect(v).toEqual({
      ok: {
        sourceId: "101.first",
        subject: "First post",
        preheader: "A beginning",
        body: "Hello.",
        sentAt: new Date("2023-01-03T09:05:00.000Z"),
      },
    });
  });

  it("counts an issue with no words as empty, not as imported", () => {
    expect(normaliseIssue({ sourceId: "p", title: "Episode 4", html: "<img src=x>" })).toEqual({ skip: "empty", sourceId: "p" });
  });

  it("refuses the wrong shapes as invalid", () => {
    expect(normaliseIssue({ title: "x", html: "<p>x</p>" })).toMatchObject({ skip: "invalid" });
    expect(normaliseIssue({ sourceId: "a", title: 5, html: "<p>x</p>" })).toMatchObject({ skip: "invalid" });
    expect(normaliseIssue({ sourceId: "a", title: "x", html: "x".repeat(1024 * 1024 + 1) })).toMatchObject({ skip: "invalid" });
    expect(normaliseIssue(null)).toMatchObject({ skip: "invalid" });
  });

  it("holds to the campaign limits", () => {
    const v = normaliseIssue({ sourceId: "a", title: "T".repeat(500), html: `<p>${"w ".repeat(40_000)}</p>` });
    if (!("ok" in v)) throw new Error("expected an issue");
    expect(v.ok.subject.length).toBe(CAMPAIGN_SUBJECT_MAX);
    expect(v.ok.body.length).toBeLessThanOrEqual(CAMPAIGN_BODY_MAX);
  });

  it("uses the opening line when there is no title", () => {
    const v = normaliseIssue({ sourceId: "a", title: "", html: "<p>Our big news</p><p>More</p>" });
    expect("ok" in v && v.ok.subject).toBe("Our big news");
  });
});

describe("the count check", () => {
  it("adds up when every issue sent is accounted for once", () => {
    expect(issueBatchAddsUp(20, { imported: 15, alreadyHere: 3, empty: 1, invalid: 1 })).toBe(true);
  });
  it("does not when one is missing or extra", () => {
    expect(issueBatchAddsUp(20, { imported: 15, alreadyHere: 3, empty: 1, invalid: 0 })).toBe(false);
    expect(issueBatchAddsUp(20, { imported: 16, alreadyHere: 3, empty: 1, invalid: 1 })).toBe(false);
    expect(issueBatchAddsUp(1, { imported: 2, alreadyHere: -1, empty: 0, invalid: 0 })).toBe(false);
  });
  it("says each part in words", () => {
    expect(describeIssueImport({ imported: 15, alreadyHere: 3, empty: 1, invalid: 0 })).toBe(
      "15 imported, 3 already here, 1 with no text to bring across.",
    );
  });
});

describe("a Mailchimp key", () => {
  // Assembled at runtime so no key-shaped literal trips push protection.
  const key = "0123456789abcdef".repeat(2);
  it("gives its data centre", () => {
    expect(mailchimpDataCentre(`${key}-us21`)).toBe("us21");
    expect(mailchimpDataCentre(` ${key}-us6 `)).toBe("us6");
  });
  it("cannot choose the host the request goes to", () => {
    for (const bad of [
      `${key}-us21.evil.example`,
      `${key}-evil.example/`,
      `${key}-us21@evil`,
      `${key}-us21#`,
      "us21",
      `${key}`,
      `${key.slice(1)}-us21`,
    ]) {
      expect(mailchimpDataCentre(bad), bad).toBeNull();
    }
  });
});
