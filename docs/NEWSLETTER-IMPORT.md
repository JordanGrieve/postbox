# Importing past newsletters

How a business brings its back catalogue across from the tool it used
before. **Current as of 30 November 2026.** The subscriber list is a separate
import: docs/SUBSCRIBER-IMPORT.md.

## What it does

`/newsletters/import/issues`, from the Newsletters overview and the composer's
rail ("Import past newsletters").

Each past issue becomes a campaign with status **`imported`**:

- It appears in the Newsletters list and the composer's rail marked
  "Imported", dated "Sent 14 Mar 2024, before Postbox".
- It opens read-only, with no recipients or schedule panels, and can be
  **duplicated** into an ordinary draft (the copy carries no import fields).
- It can **never be sent**. Every send path acts only on `draft` and
  `scheduled` (`isEditableStatus`), so the status is inert by construction.
- Its `created_at` is the original send date, so a back catalogue sorts into
  the history below the campaigns written in Postbox.
- `import_source` and `import_source_id` record where it came from. A unique
  index on (workspace, source, source id) means running an import again adds
  only what is new.

A Postbox body is plain text, so every issue is converted
(`htmlToNewsletterText`): paragraphs, line breaks, lists, and each link's
address in brackets after its words. Pictures and formatting do not come
across; a caption stays. Substack's subscribe and share widgets and other
tools' footers are left out.

## The sources

| Tool | What it gives | How it is read |
| --- | --- | --- |
| Substack | Export ZIP: `posts.csv` (post_id, post_date, is_published, email_sent_at, inbox_sent_at, type, audience, title, subtitle, podcast_url) and `posts/<post_id>.html` | In the **browser** (`lib/zip-browser.ts`): the same ZIP holds the subscriber list and is often over the 4 MB request limit. Only published posts; the date is `email_sent_at`, else `post_date`. Sent to the server 20 at a time |
| Mailchimp | No export of past campaigns | The client pastes an **API key**. The server lists sent campaigns newest first, ten a page, and reads each one's `plain_text` (its `html` when that is empty). `*|FNAME|*` becomes `{first_name}`; other merge tags, system links and the footer go. The key is used for that request only: not stored, not logged, cleared from the page when the run ends |
| Beehiiv | Its posts export is **metadata only**, no content | The client uses each post's "Download HTML" and uploads the files ("HTML files"), which works for any tool. Title from `<title>`, else the first `<h1>`, else the file name; date from `article:published_time` or `<time datetime>` when present, otherwise none |

Sources for the formats: Substack's posts.csv header from a writer's report
and Ghost's Substack migrator; Beehiiv's help article on exporting post
content ("metadata from all of your published posts"); Mailchimp's Marketing
API reference for `GET /campaigns/{id}/content`. The list endpoint's
`status`, `sort_field` and `sort_dir` parameters were not confirmed from
Mailchimp's own reference, so check them against a real account before
relying on the order.

## Safety

- **The Mailchimp host cannot be chosen by the key.** The request goes to
  `https://<dc>.api.mailchimp.com`, and `mailchimpDataCentre` only lets a
  short letters-and-digits suffix through. Campaign ids are checked before
  they go in a path.
- **Nothing from an issue is emitted as markup.** The converter outputs plain
  text, which is escaped again when rendered.
- **Every batch is counted** (Jordan, 30 Nov 2026, the same principle as the
  subscriber import): written + already here + no text + unreadable must
  equal the issues sent, before and after the one-statement write, counted
  back from the table. A mismatch deletes that batch's rows by id and the
  client is told nothing from it was added. Batches before it stand, and a
  re-run adds only what is missing.
- An operator importing inside a client's workspace is recorded first
  (`operator_newsletters_imported`, in the client's Access log), or refused.
- Rate limited per workspace: 120 requests per 10 minutes per route.

## Code

- `lib/newsletter-import.ts`: pure (conversion, Substack CSV, HTML files,
  Mailchimp text, validation, the count rule).
- `lib/newsletter-import-store.ts`: the write and the count.
- `lib/mailchimp-import.ts`: the Mailchimp API reader.
- `app/api/campaigns/import/route.ts` (Substack, HTML files) and
  `app/api/campaigns/import/mailchimp/route.ts`.
- `lib/zip.ts` (pure listing), `lib/zip-inflate.ts` (server),
  `lib/zip-browser.ts` (browser).
- Migration `0037_newsletter_import`.

## Not built

- A public archive page of past issues.
- Keeping pictures and formatting.
- Kit / ConvertKit (API only).
- Beehiiv's API (would avoid one download per post).
