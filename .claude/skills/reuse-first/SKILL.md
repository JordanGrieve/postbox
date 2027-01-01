---
name: reuse-first
description: Before writing any new helper, query, component, or utility — search for an existing one and use it. Use at the start of every implementation task in this repo.
---

# Reuse first

This repo already has ~100 modules in `lib/` and a component library under
`components/`. Most "new" helpers already exist under a name you didn't guess.
Writing a duplicate is worse than slow — two spellings of the same logic is
how the send path and the sweep path drift apart.

## Before writing new code

1. **Search by the domain noun, not the call you'd write.** This repo writes
   SQL in two styles (Drizzle builder AND raw ``sql`` templates), so searching
   for `insert(lists)` proves nothing. Search for the table or concept name:
   `Grep "list_subscribers"`, `Grep "suppression"`, `Grep "rate.?limit"`.
2. **Scan `lib/` filenames first** — they're kebab-case nouns
   (`email-quota.ts`, `hash-chain.ts`, `sheet-drag.ts`). `Glob lib/*.ts` and
   read the names before concluding something doesn't exist.
3. **For UI, check `components/` and the nearest route folder.** Buttons are
   `components/Button.tsx` — never write a new button style. Skeletons
   have `components/skeletons/`. Mail UI pieces live in `components/mail/`.
4. **For validation / formatting / dates**, check `lib/serialize.ts`,
   `lib/ticket-format.ts`, `lib/email-typo.ts`, `lib/business-hours.ts`
   before adding any formatter.
5. **Constants over copies.** Cadence/config values have a single home
   (e.g. `SWEEP_CADENCE` in `lib/campaign-schedule.ts`). Reference the
   constant; never restate its value elsewhere, even in a comment.

## Known homes — use these, do not write another

| Need | Use | Not |
| --- | --- | --- |
| Escape text into HTML | `escapeHtml` in `lib/newsletter.ts` (the only copy since 21 Nov 2026; `lib/email.ts` imports it) | a private copy |
| Is this an email address | `looksLikeEmail` in `lib/email-address.ts` (pinned by `tests/email-address.test.ts`) | restating the pattern. `isValidEmail` in `lib/http.ts` delegates to it. `lib/contact-notes.ts` only checks for "@" on purpose: it normalises a lookup key, it does not validate |
| Postgres unique_violation | `isUniqueViolation` in `lib/pg-errors.ts` | reading `err.code` directly — drizzle wraps it, the code is on `err.cause` |
| Client IP for rate limits | `clientIp` in `lib/http.ts` | parsing `x-forwarded-for` yourself |
| Durable rate limit | `rateLimitDurable` in `lib/rate-limit-store.ts` | the in-memory `lib/rate-limit.ts` (it is the fallback) |
| Record a rejected public post | `recordIngestionFailure` / `recordInvalidKey` in `lib/ingestion-log.ts` | a new log table |
| Live (not trashed) tickets | `notDeleted` / `folderWhere` in `app/(dashboard)/queries.ts`; in raw SQL, `t.deleted_at IS NULL` | forgetting it in a count — badges must match their folder |
| Merge-field rendering | `renderTemplate` / `firstNameFrom` / `UNKNOWN_FIRST_NAME` in `lib/merge-tags.ts` (re-exported by `lib/newsletter.ts` and `lib/auto-reply.ts`) | a copy in either file — there were two until 21 Nov 2026 |
| Which look a stored `template_key` renders as | `lookFor` / `DEFAULT_TEMPLATE_KEY` / `isTemplateKey` in `lib/newsletter.ts` (five looks since 2 Dec 2026; Plain and Branded are gone) | a `"plain"` or `"branded"` fallback, or a ternary over the keys — `isTemplateKey(x) ? x : DEFAULT_TEMPLATE_KEY` is the spelling |
| A sample photograph, or sample products for a preview | `PREVIEW_SAMPLE_HERO` / `PREVIEW_SAMPLE_PRODUCTS` / `isSampleImage` / `SAMPLE_IMAGE_URLS` in `lib/campaign-templates.ts`. The Look picker's drawings in `app/newsletter.css` reuse these by photo id, at their own crop (`tests/email-looks.test.ts` checks the hero and both products) | a new stock-photo URL somewhere else — the readiness checklist only knows these |
| Read a public form POST (JSON or form, never a 500) | `readFields` / `wantsHtml` / `isJsonRequest` in `lib/request-fields.ts` | a copy in a route. `app/api/subscribe-confirm` keeps a form-only reader on purpose |
| The inbox list while a conversation route loads | `HeldMessageList` (`components/mail/`) as the Suspense fallback; it draws `MailListSkeleton` when nothing is held. `parseInboxView` lives in `components/mail/types.ts` (client-safe; `queries.ts` re-exports it) | a skeleton fallback that replaces the list just clicked in |
| Show an audit timestamp | `formatDateTime` / `formatDate` / `formatDuration` in `lib/utc-time.ts` (absolute, UTC) | `lib/serialize.ts`'s `formatDateTime`, which is the RELATIVE local "Today, 9:24 AM" for threads — same name, different question |
| Signed-token encode/decode | `b64url` / `fromB64url` / `signBody` / `verifySignedBody` in `lib/signed-token.ts` (shared by `lib/subscribe.ts` and `lib/welcome.ts` since 21 Nov 2026) | copying `b64url`/`sign` again |
| Standalone HTML a customer sees | `lib/form-response-pages.ts` | inline HTML in a `route.ts` |
| Metadata for a public page (title, description, canonical, full share preview) | `pageMetadata` in `lib/page-metadata.ts` | a partial `openGraph` object — it replaces the root's whole one and drops the image |
| Structured data (JSON-LD) | `JsonLd` in `components/marketing/JsonLd.tsx` with builders in `lib/structured-data.ts` | another `dangerouslySetInnerHTML`; `JsonLd` is the one place it is escaped |
| The public site's call to action | `TRIAL_CTA` / `TRIAL_HREF` / `TRIAL_NOTE` in `lib/marketing-copy.ts` | a per-page button reading `OPEN_SIGNUP` |
| Public footer (who runs Postbox, contact) | `components/marketing/MarketingFooter.tsx`; the facts are `OPERATOR_*` and `PUBLIC_CONTACT_EMAIL` in `lib/config.ts` | a footer per page |
| Clean up an inbound email's text | `stripQuotedReply` then `unwrapHardWrappedText` in `lib/tickets.ts` (quoted history out, the client's ~72-column wrapping undone) | joining or splitting lines in a route |
| Which workspace an inbound address belongs to | `workspaceForInboundAddress` in `lib/inbound-address.ts` (routes hello@ to Postbox's own workspace) | calling `getWorkspaceByInboundEmail` directly from a route |
| A competitor's price, or "about £N" from dollars | `INBOX_RIVALS`, `teamMonthlyUsd`, `aboutGbp` and `COMPETITORS_CHECKED` in `lib/competitor-prices.ts` (the pricing page and the guides both read it) | typing a rival's price into a page or guide |
| Whether Postbox charges VAT | `VAT_REGISTERED` in `lib/pricing.ts` (false; `tests/pricing-comparison.test.tsx` fails if checkout adds tax) | writing "no VAT" or "+VAT" into copy directly |
| Keep a signed-in screen up to date | `useInboxLive` in `lib/use-inbox-live.ts` (asks `GET /api/inbox/live` for `inboxStamp`, refreshes only on a change, stops when idle) | a `setInterval` calling `router.refresh()`: that re-rendered the whole page every 30s and got postbox.help paused for using up Vercel's CPU allowance (24 Nov 2026) |
| A `<Link>` | always `prefetch={false}` (`tests/link-prefetch.test.ts`) | a bare `<Link>`: each one in view is a server render of its page, before anyone clicks |
| Can /contact deliver (key set AND its workspace exists) | `contactFormState` / `contactFormAlert` in `lib/forms.ts` (the admin overview and the daily health check both ask it) | `Boolean(POSTBOX_CONTACT_KEY)`: it stayed true while the key named a deleted workspace (25 Nov 2026) |
| Which conversation a reply belongs to when it has no ticket+ address | `findTicketByReferencedMessageIds` in `lib/data.ts` (In-Reply-To / References; one match or none) | matching on sender + subject, which a forged From could use |
| Read or write a CSV file | `decodeCsvBytes` / `parseCsv` / `toCsv` in `lib/csv.ts` (BOM, UTF-16, Windows-1252, `;`/tab, quoted newlines; `toCsv` defuses spreadsheet formulas) | `split(",")`, or a CSV writer that lets `=HYPERLINK(…)` through to Excel |
| Take a file out of a ZIP upload | `listZip` / `zipEntryData` in `lib/zip.ts` (pure); inflate with `readZipEntry` in `lib/zip-inflate.ts` on the server or `readZipEntryInBrowser` in `lib/zip-browser.ts` in the browser, both capped; which file an export's ZIP holds the list in is `chooseZipEntry` in `lib/subscriber-import.ts` (30 Nov 2026) | a zip dependency, or trusting an entry's declared size |
| Turn an email's HTML into a Postbox body (plain text, links in brackets) | `htmlToNewsletterText` in `lib/newsletter-import.ts`; Mailchimp's plain text is `mailchimpTextToNewsletterText` | a second converter, or storing HTML in `campaigns.body` |
| Bring past newsletters in as campaigns | `importIssueBatch` in `lib/newsletter-import-store.ts` (status `imported`, never sendable, counted before and after); Mailchimp pages from `readMailchimpPage` in `lib/mailchimp-import.ts` (30 Nov 2026) | an INSERT INTO campaigns with status `sent` for something Postbox never sent |
| Add subscribers in bulk | `analyseImport` / `runImport` in `lib/subscriber-import-store.ts` (rules in `lib/subscriber-import.ts`: never touches an existing subscriber, re-checks suppression in the INSERT, records the batch; since 30 Nov 2026 it holds rows in `subscriber_import_rows` and must pass `stagingCheckIn` and `promotionCheckIn`, or the batch is taken back out) | another `INSERT INTO subscribers`; the only other writer is `confirmSubscription` in `lib/subscribe-store.ts`, for one signup |
| May this workspace send mail it authors right now (operator pause, billing, allowance, a trial's daily cap) | `checkOutbound(workspaceId, kind)` in `lib/outbound-gate-store.ts`, immediately before the provider; `outboundStatus` to show it without spending a slot. Rules in `lib/outbound-gate.ts` (28 Nov 2026) | reading `maySendCampaigns`, `usedThisMonth` or `sending_paused_at` in a send path. A new send path adds a kind to `OUTBOUND_POLICY` |
| Pause / resume one workspace's sending | `pauseWorkspaceSending` / `resumeWorkspaceSending` / `isSendingPaused` in `lib/sending-pause.ts`; only the console's actions write it, recorded in `admin_actions` | an UPDATE of `sending_paused_at` anywhere else |
| Extend a trial, comp a plan, make a beta tester, end either | `extendedTrialStart` / `isTrialExtension` in `lib/trial.ts` (pure), `setTrialStart` / `compPlan` / `returnToTrial` in `lib/trial-controls.ts` (conditional writes). A new workspace starts as a beta tester through `provisionWorkspace`'s `plan` (29 Dec 2026) | setting `plan` or `trial_started_at` by hand in SQL |
| Is an invite still claimable; is an agent row a placeholder | `INVITE_TTL_HOURS` / `inviteExpiry` / `isInviteExpired` / `isPlaceholderClerkId` in `lib/invite-expiry.ts` (pure; `lib/workspace.ts` re-exports the last). In SQL: `invite_expires_at > now()` on an `INVITE_` row (28 Nov 2026) | a second 48, or `startsWith("INVITE_")` alone, which ignores expiry |
| Is this email address taken (one address, one workspace) | `getAgentByEmail` in `lib/data.ts`: a member, a seed or an invite that has NOT expired; `except` leaves out the row being renewed or the user being synced | "any agent row with this email": an expired invite holds nothing |
| Send an invite again with a fresh 48 hours | `renewInvite` in `lib/workspace.ts` (workspace predicate in the UPDATE; returns a NEW link secret for the email, the old link dies); Settings → Team renews through `checkInvite`'s `renew` | inserting a second row for the address |
| An invite's link secret (create, hash, check, carry) | `newInviteSecret` / `hashInviteSecret` / `inviteSecretMatches` (constant time) / `inviteLinkUrl` / `INVITE_COOKIE` in `lib/invite-link.ts`; the raw secret from `generateInviteSecret` in `lib/tokens.ts`. A new teammate invite row from `freshInvite()` in `lib/workspace.ts`; an owner's from `provisionWorkspace` (returns `inviteSecret`). The email builds the button from `secret` (`InviteEmail` in `lib/email.ts`); `app/invite/[secret]/route.ts` puts it in the cookie; `claimInviteForEmail(email, id, { secret })` checks it (28 Nov 2026) | storing the secret, comparing with `===`, an invite email with a bare `/sign-up` link, or an INVITE_ row written without `inviteTokenHash` |
| What /no-access says about an invite to this address | `findInviteFor` in `lib/workspace.ts` (`open_link`: open the newest email's link on this device; `expired`: ask for a new one, which includes hashless pre-link invites) | `findExpiredInviteFor`, which it replaced |
| Let the operator overrule a tenant's invite to an address | `freeAddressForOperator` in `app/(admin)/admin/actions.ts` (records `invite_withdrawn` first), rule `isWithdrawableInvite` in `lib/invite-expiry.ts` (teammate invites only, never an owner's), write `withdrawTeammateInvite` in `lib/workspace.ts` | refusing on any `getAgentByEmail` hit, which let a tenant block the console |
| Delete a workspace | `deleteWorkspace` in `lib/data.ts` (one statement: also deletes its people's access requests by Clerk id; bug reports and its approved request cascade, migration 0035) | `db.delete(workspaces)` outside the seed scripts |
| How many newsletters a beta tester may send this month | `takeNewsletterSlot` (decides, inside the arming statement) and `newsletterUsage` (to show it) in `lib/newsletter-cap-store.ts`; what counts and the words are in `lib/newsletter-cap.ts` (10 Dec 2026) | a count of `campaigns` read before the write, which two sends at once both pass |
| Is a workspace on no plan (trial or beta tester) | `isUnpaid` in `lib/pricing.ts`; beta's numbers are `BETA_LIMITS` beside `TRIAL_LIMITS` | `plan === "trial"`, which misses a beta tester, or "no subscription means comped" |
| Add a teammate's invite without going over the plan's seats | `addInviteWithinSeats` in `lib/team-store.ts` (counts and inserts in one statement, so two invites at once cannot share the last seat or put one address on the team twice; limit from `seatLimit(seatsForPlan(...).allowed)`) (23 Dec 2026) | `db.insert(agents)` after a separate count |
| How many people a plan (or the trial) allows | `seatsForPlan` / `TRIAL_SEATS` in `lib/pricing.ts` (the Team page and its action both ask it) | reading a trial as Starter, as both did until 28 Nov 2026 |
| Verify a Svix-signed webhook (Resend, Clerk) | `verifySvixSignature` in `lib/svix.ts` | Clerk's `verifyWebhook`, a second verifier for the same scheme |
| Open a Stripe checkout | `openOnlyCheckout` in `lib/checkout-session.ts` (expires the customer's other open checkouts, then asks Stripe for a live subscription, before the URL is handed over) (23 Dec 2026) | `stripe.checkout.sessions.create` in a route, or trusting `stripe_subscription_id` alone: the webhook sets it seconds after the payment |
| Apply a Stripe event once | `claimStripeEvent` / `markStripeEventDone` / `releaseStripeEvent` in `lib/stripe-events.ts` | checking processed ids in the route |
| Get a caught failure to Sentry | `console.error("[area] …", err)`: in production `lib/sentry-console.ts` sends `[area]` lines (errors only) to Sentry, scrubbed, grouped per call site (3 Dec 2026). Expected, frequent refusals go at `console.warn`. Log or rethrow, never both (`tests/console-calls.test.ts`) | `Sentry.captureException` scattered through `lib/`, or Sentry's stock `captureConsoleIntegration`, which marks every request error as handled and drops its route |
| Strip personal data from text bound for Sentry | `scrubText` in `lib/sentry-scrub.ts` (email addresses, literal or percent-encoded, and everything after a failed query's `params:`) | a second email regex |
| Keep an error's message out of its Sentry stack frames | Nothing to call: `errorFramesIntegrations` in `lib/sentry-stacks.ts` reads every exception's frames, logged or thrown, from `sentryCopyOf(error)` (3 Dec 2026), and copies the SDK's synthetic exception for a capture that holds no error. Report the error itself | passing `sentryCopyOf(err)` to the SDK yourself: the SDK then marks the copy, not the error, and reports the error again when it is rethrown |
| Tell Sentry a scheduled job ran (so a missed run alerts) | `withCronMonitor(job, run)` with the job's entry in `CRON_MONITORS`, `lib/cron-monitor.ts` (28 Nov 2026; production only, after the secret check, never changes the response) | `Sentry.withMonitor` or `captureCheckIn` in a route, or a schedule typed twice |
| A workspace for a test that runs real SQL | `throwawayWorkspace` / `testEmail` / `testClerkId` in `tests/db/throwaway-workspace.ts` (`remove()` cascades, and clears its outbound rate-limit buckets) | an INSERT into workspaces, or a fixed address that collides with the dev branch |
| May this person ask for access again | `mayFileAccessRequest` in `lib/access-requests.ts` (pending, or declined within `DECLINED_REQUEST_COOLDOWN_DAYS`; the page and the action both ask it) | reading `status` on its own |
| Is a typed picture or product link usable in an email | `unusableLink` in `lib/unusable-link.ts` (empty is "none", not unusable; otherwise `safeImageUrl`, so it agrees with what a save refuses; moved out of ProductsHeroEditor 5 Dec 2026) | a check in a component, or `safeImageUrl` alone, which calls an empty box unusable |
| A workspace's logo, for an email or a screen | `emailLogos(workspace.brandLogo, appUrl)` in `lib/brand-logo.ts` (an address and a drawn size for each background, or null; 1 Jan 2027). Saved through `lib/brand-logo-store.ts`; `lib/logo-file.ts` turns a chosen file into the PNG, in the browser; `logoRow` in `lib/newsletter.ts` picks the one an email shows | building a `/logo/<key>.png` address by hand, or storing a file as it was uploaded |
| A box for a picture or shop link, with its "That link can't be used" warning | `components/newsletter/LinkInput.tsx` (owns `type="url"`, the 2000 cap, `aria-invalid`/`aria-describedby` and both regions: polite while typed, an alert once `refused`). The welcome picture and every link in `ProductsHeroEditor` use it; a product row's field ids come from `productFieldId` there | a fifth copy of the warning, or an id like `nl-p-url-${id}` written outside the editor |
| Say a result or an error to a screen reader ("Saved", "Reply sent", a refusal) | `components/LiveRegion.tsx` (always mounted; `kind="alert"` for errors, `as="span"` in a row, `ref` + `focusable` to move focus to it) | a `<p role="status">` rendered only once it has text — often not announced (28 Nov 2026) |
| Keep what somebody typed through a reload, a closed tab, a server error or a dropped connection | `useLocalDraft` in `lib/use-local-draft.ts`: localStorage keyed by workspace + user + record, put back on return (the editor says so in its LiveRegion), a record changed on the server since is asked about through `components/DraftConflict.tsx`, `online` and `onReconnect` for a retry, a 7-day TTL, `clearLocalDrafts(signOut)` for sign-out (it also stops the open editors writing again). The page passes `draftScope`, and the editor takes no typing while `checking` (a kept draft not yet looked at; 3 Dec 2026): `tests/local-draft-callers.test.ts` checks the page passes `draftScope`, and that `tests/local-draft-lookup.test.tsx` renders the editor, which is where typing during the lookup is tested. With nothing kept, a failed save or send ends by saying to keep the page open. It also reads `keeping` when an answer arrives, not when the request left (nothing checks that). Wired into the reply box and the newsletter composer (2 Dec 2026) | a `localStorage` copy inside one editor, or a `beforeunload` prompt in its place |
| A text button, or a link drawn as one | `Button` / `ButtonLink` in `components/Button.tsx` (10 Dec 2026): `variant` primary, secondary or tertiary, `tone="danger"`, `wide`. `ButtonLink` sets `prefetch={false}` and is a plain `<a>` for a download, an API route or a mailto. A component that wraps one (`ConfirmButton`, `ModalButton`, `CopyButton`, `AuditedSignOutButton`) takes the same `variant` | a `<button className="stg-button">`, or a new button class (`tests/button-component.test.tsx`) |
| Ask before an act that cannot be undone | `components/ConfirmButton.tsx` (the shared Modal; trigger and yes in the danger ink unless `destructive={false}`; `action` + `fields` for a server action, `onConfirm` for a client callback; focus starts on Cancel) | `window.confirm`, or a one-click destructive button |
| Tie a settings editor's error to its field, and focus it on a refusal | `useFieldError` + `EditorActions` `errorId` in `app/(dashboard)/settings/SettingRow.tsx` | a role="alert" paragraph no field points at |
| Focus in / page inert / focus back for an overlay that is not a `<dialog>` | `firstFocusable` / `inertOutside` in `lib/modal-focus.ts` (the phone nav drawer and the contact sheet) | a private copy in the component (MailNavShell had one until 28 Nov 2026) |
| A conversation's tab title | `conversationTitle` in `lib/page-metadata.ts`, read with the request-cached `ticketForView` in `app/(dashboard)/queries.ts` | "Conversation" for every tab |
| An email's `<html lang>` and its contrast bar | `EMAIL_LANG` in `lib/newsletter.ts`; `AAA_CONTRAST` in `lib/email-colour.ts` (every email, 7:1; `MIN_CONTRAST` is the app token guard's AA floor) | a literal `lang`, or `MIN_CONTRAST` for email ink |
| An email Postbox sends its OWN client (invite, trial notice) | `clientEmailHtml` in `lib/email.ts` (one layout, colours pinned by `tests/email-colour.test.ts`); invites by `InviteKind` (`client` / `approved` / `teammate`); trial terms from `trialTermsLine` (28 Nov 2026); a client invite passes the workspace's `plan`, which picks its terms (29 Dec 2026) | a second hand-written email layout, or a typed "30 days" / "48 hours" (`tests/client-emails.test.ts` fails on both) |
| Who a new inbound conversation is with (From, or a form builder's single Reply-To) | `customerForNewConversation` / `isFormNotificationSender` / `parseAddressList` in `lib/inbound-sender.ts` (28 Nov 2026) | reading `data.from` alone for a new ticket, or splitting an address list on commas |
| Steps to connect a Wix / Squarespace / Shopify / WordPress / Webflow form | `FORM_PLATFORMS` in `lib/form-platforms.ts` (the setup page renders it) | copy typed into `InstallView.tsx` |
| Send a "once per X" notice durably | a claimed row in `usage_counters` (unique on workspace, metric, period), as `claimTrialReminder` in `lib/trial-reminder-store.ts` does with the trial's end date as the period | a `rate_limits` key: the daily job prunes them after 24 hours |
| The setup checklist outside the inbox pane | `/getting-started` (always shown, `OnboardingRestore` undoes "Don't show this again"); `OnboardingNext` is the phone's swipeable strip of the steps left, at the top of the list; `StepAddress` for the Postbox address with a copy button | a second checklist component |

## If a near-match exists

Prefer extending it (a parameter, an overload) over writing a sibling.
If the existing one is wrong, fix it where it lives — all callers get the
fix — rather than forking a corrected copy.

## If nothing exists

Only then write new code, in the location `project-structure` prescribes,
and give it the name you just searched for — so the next search finds it.
