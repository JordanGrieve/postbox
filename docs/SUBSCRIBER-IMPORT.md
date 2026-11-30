# Importing and exporting subscribers

How a business brings an existing newsletter list into Postbox, and takes it
out again. **Current as of 28 November 2026.** Read beside
`docs/NEWSLETTER.md`; the rules that decide who is imported are in
`lib/subscriber-import.ts`, and the tests in `tests/subscriber-import*.test.ts`
use the header rows below.

## 1. What each tool's export looks like

Researched 28 Nov 2026. **Verified** means the header text was seen in a real
export file or an official page; **unverified** means it is inferred and the
importer's guess may need correcting by the client (they can choose every
column). Encoding and byte-order mark were confirmed only for Shopify (UTF-8,
no BOM); the reader detects encoding from the bytes, so this matters less.

| Tool | Email | Names | Status | Opt-in date | Notes |
| --- | --- | --- | --- | --- | --- |
| Mailchimp (verified) | `Email Address` | `First Name`, `Last Name` | **No column.** A ZIP of one CSV per status: subscribed, unsubscribed (adds `UNSUB_TIME`, `UNSUB_REASON`…), non-subscribed, cleaned (adds `CLEAN_TIME`…) | `CONFIRM_TIME`, `OPTIN_TIME`, `2023-04-21 11:16:57` UTC | Headers are the audience's own field labels and can be renamed or localised. Merged audiences have no `OPTIN_TIME`. |
| Substack (verified) | `email` | none | **No column.** `email_disabled` true/false; `active_subscription` means PAID, not opted in | `created_at`, ISO 8601 with ms | Arrives in a ZIP as `email_list.<pub>.csv`. Unknown whether unsubscribed people appear. |
| Shopify customers (verified) | `Email` | `First Name`, `Last Name` | `Accepts Email Marketing` yes/no | **None** | `no` cannot tell "never subscribed" from "unsubscribed". `Customer ID` starts with an apostrophe. |
| Wix contacts (verified) | `Email 1` | `First Name`, `Last Name` | `Email subscriber status`: Subscribed / Unsubscribed / Never subscribed | none; closest is `Created At (UTC+0)`, `2024-09-28 04:28` | Also offers Google/Outlook formats with other headers. |
| Beehiiv (verified, may lag) | `email` | `First Name`, `Last Name` | `status`: active / inactive (UI also has paused, pending, needs approval) | `created_at`, `2023-03-24 10:23:10 UTC` | `unsubscribed_at`; `Subscription Date (Substack)` for lists that came from Substack. Emailed link. |
| Brevo (verified) | `EMAIL` | `FIRSTNAME`, `LASTNAME` | **No column** by default; people export unsubscribed/blocklisted separately | `ADDED_TIME`, account time zone unless UTC chosen | Delimiter is the user's choice of `;` or `,`. |
| MailerLite (partly verified) | `Subscriber` (verified) | `Name`, `Last name` (unverified) | **No column.** One export per status view | `Subscribed` (unverified) | Only visible columns export; "CSV" may be tab-separated. |
| Kit / ConvertKit (unverified) | likely `email_address` or `email` | first name only | status column exists; default flow exports Confirmed only | "created date and time" | CSV by emailed link, expires in 5 days. |
| Klaviyo (unverified) | `Email` | `First Name`, `Last Name` | `Email Marketing Consent`; values disputed (`SUBSCRIBED`/`NEVER_SUBSCRIBED` or `true`/`false`) | `Email Marketing Consent Timestamp`, `Date added` | Columns are chosen by the user. |
| Squarespace Email Campaigns (partly verified) | unverified | unverified | ZIP of three CSVs: subscribed, unsubscribed, cleaned (verified) | unverified | |

Sources: Mailchimp — [help](https://mailchimp.com/help/view-export-contacts/)
and Ghost's importer fixtures
([mg-mailchimp-members](https://github.com/TryGhost/migrate/tree/main/packages/mg-mailchimp-members/src/test/fixtures));
Substack — [Ghost fixture](https://github.com/TryGhost/migrate/tree/main/packages/mg-substack-members-csv/test/fixtures),
[Buttondown](https://docs.buttondown.com/substack); Shopify —
[help](https://help.shopify.com/en/manual/customers/import-export-customers);
Wix — [help](https://support.wix.com/en/article/contacts-vs-subscribers);
Beehiiv — [Ghost fixture](https://github.com/TryGhost/migrate/blob/main/packages/mg-beehiiv-members/src/test/fixtures/members.csv);
Brevo — [API](https://developers.brevo.com/reference/request-contact-export);
MailerLite — [help](https://www.mailerlite.com/help/how-to-export-subscribers),
[beehiiv's migration guide](https://www.beehiiv.com/support/article/22433810156311-how-to-migrate-from-mailerlite-to-beehiiv);
Kit — [help](https://help.kit.com/en/articles/2502489-how-to-export-subscribers);
Klaviyo — [help](https://help.klaviyo.com/hc/en-us/articles/115005078687);
Squarespace — [help](https://support.squarespace.com/hc/en-us/articles/360001280708-Build-mailing-lists).
Some public sample files contain real people's addresses; the test fixtures
copy only their header rows.

What this means for the importer:

- **Status is usually a file, not a column.** Mailchimp, Squarespace,
  MailerLite and Brevo split people by status into separate files. The client
  uploads the subscribed one; if they upload Mailchimp's unsubscribed or
  cleaned file, `UNSUB_TIME` / `CLEAN_TIME` mark every row as gone.
- **A ZIP is read as it is** (since 30 Nov 2026). `lib/zip.ts` lists the
  archive and inflates one entry, stopping at `IMPORT_MAX_UNZIPPED_BYTES`
  whatever the archive claims. `chooseZipEntry` picks the file: the one whose
  name has the word "subscribed" on its own (never "unsubscribed" or
  "nonsubscribed"), else Substack's `email_list…`, else the only CSV. When
  it cannot tell, it refuses and names the files. The batch's file name is
  `export.zip / subscribed_….csv`; the hash is the upload's.
- **Several tools have no opt-in date.** Then the consent date is the moment
  the client attested, and the evidence says so (§2).

## 2. The import

`/newsletters/import`, from the People tab and from the setup checklist's
optional "Bring your list from your old tool" step (`import_list`, ticked by
a completed import). Upload → preview → confirm.

1. **Check.** The file goes to `POST /api/subscribers/import`. The server
   reads it (`lib/csv.ts`: BOM, UTF-16, Windows-1252, comma/semicolon/tab,
   quoted newlines), finds the columns, and classifies every row as one of:
   new · already a subscriber (left exactly as it is, whatever its status) ·
   suppressed in Postbox · unsubscribed/cleaned/bounced/not opted in at the
   source · not an address · listed twice. Nothing is stored.
2. **Preview.** Counts per class, a few example rows, and a select per column
   so the client can correct the guess (each change re-checks on the server).
3. **Confirm.** The client says where the list came from and ticks "Everyone
   in this file agreed to receive marketing emails from {business}, and I can
   show how and when they agreed if asked." The browser sends the same file
   again with the preview's SHA-256; the server re-reads, re-classifies and
   re-judges every limit, then imports.

### Held, counted, moved, counted (30 Nov 2026)

Nothing goes straight into `subscribers`. `runImport`:

1. Writes the batch row.
2. Writes every new person to the holding table, `subscriber_import_rows`.
3. **Check-in 1** (`stagingCheckIn`): counts the holding table back. It must
   equal the preview's "new" count and the rows handed over. If not, the batch
   is stopped and `subscribers` was never touched.
4. Moves the held rows into `subscribers` in ONE statement
   (`promoteStatement`): all of them or none.
5. **Check-in 2** (`promotionCheckIn`): counts `subscribers` back. Rows
   carrying the batch id must equal what the move reported. Every held person
   must now be a subscriber or suppressed. Fewer added than held is fine: that
   is somebody who signed up or unsubscribed in between, left alone on
   purpose. A mismatch, or an error while checking, takes the batch's rows
   back out (`stopBatchStatement`). Only rows carrying its id are deleted, so
   nobody who was there before is touched.
6. Marks the batch complete and deletes its held rows.

A stopped batch has `failed_at` and `failure_reason` (with both numbers),
shows as "None: stopped by the count check" in the console, and keeps its
held rows for 30 days (`STAGING_RETENTION_DAYS`, pruned by the daily health
job). The client is told nobody was added and nothing changed.

Imported rows: `status = subscribed`, `consent_method = import`,
`consent_at` = the file's opt-in date if readable, otherwise the attestation
time; `consent_source` says which, with the raw date, the tool, the file and
who attested; `source = <tool>_import`; `import_batch_id` → the batch row in
`subscriber_imports` (who, the exact sentence, tool, file name and hash,
counts per class, when, whether it finished). **No welcome email**, no mail
of any kind. The INSERT itself re-checks suppression and existing
subscribers (case-insensitive) and never updates an existing row, so nobody
who unsubscribed in Postbox is resubscribed.

### Limits (all enforced by the server)

| Limit | Value | Where |
| --- | --- | --- |
| File size | 4 MB (Vercel refuses request bodies over 4.5 MB) | `IMPORT_MAX_FILE_BYTES` |
| Rows | 10,000 | `IMPORT_MAX_ROWS` |
| Checks | 30 per workspace per 10 minutes | route, `rateLimitDurable` |
| Imports | 5 per workspace per day | route, `rateLimitDurable` |
| Starter plan | refused: no newsletters | `importRefusal` |
| Trial | refused if it would reach `TRIAL_LIMITS.subscribers` (sending stops there); points at a plan or at us | `importRefusal` |
| Paid plans | refused past the plan's subscriber limit | `importRefusal` |
| Beta: client imports | more than 1,000 new people → refused, "email us"; an operator inside the workspace can import it | `SELF_SERVE_IMPORT_MAX` |

The last row is the beta's operator approval: a big list goes through a
Postbox operator who has looked at it, rather than through a queue. Comping a
workspace to a larger plan from the console raises the plan limit.

### Operators

An import or export by an operator inside a client's workspace is recorded
first through `recordOperatorAction` (`operator_subscribers_imported`,
`operator_subscribers_exported`) and refused if the record cannot be written;
both appear in the client's Access log. The console's Deliverability pane
lists the 25 newest imports across all workspaces ("Imported lists").

## 3. The export

"Export subscribers" on the People tab → `GET /api/subscribers/export`: every
subscriber in every status, plus every suppressed address (including ones
with no subscriber row), as UTF-8 CSV with a BOM. Columns: Email, Name,
Status, Suppressed, Consent method, Consent date, Consent evidence, Source,
Subscribed at, Unsubscribed at. Formulas are defused (a cell starting with
`=`, `+`, `-` or `@` gets an apostrophe). The file comes back in through the
import with only the mailable as new; `tests/subscriber-export.test.ts`
round-trips it.

## 4. Not built

- Importing into a named list. Lists are not on the send path.
- An approval queue for large imports (see Limits).
- Pre-send list hygiene (an email-verification service). The first campaign
  to an imported list is still the riskiest send a workspace makes.
