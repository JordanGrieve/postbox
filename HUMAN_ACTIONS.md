# Human actions — Postbox

**Date:** 11 November 2026 (updates the 11 October version). Things only
Jordan can do; everything code-side is handled.
Ordered by leverage within each group. Tick as you go, and when something is
done, say so here, because nothing in the repo can tell.

Items about Amazon SES are gone: SES was removed from the product on
14 September 2026 after AWS denied production access. There is nothing to set
up, confirm or reply to on the AWS side any more.

## 1 · Do now

- [ ] **Sign in once as a brand-new user** — new on 11 Nov. Since the
  security fixes that day, a first-time sign-in needs a *verified* primary
  email address in Clerk; an unverified one is sent to /no-access. Clerk
  documents Google addresses as verified, but nobody has tried it with a
  real sign-in. Invite a test address from the operator console and sign in
  with it once. Existing users are matched by their Clerk id and are not
  affected. **5 min.**
- [ ] **Rotate the three exposed secrets** — Clerk `sk_live`, the Neon
  database password and the Resend API key all passed through AI chat
  transcripts during setup in August. Open since 3 August and the oldest
  unresolved security item. **How:** regenerate each in its dashboard (Clerk →
  API keys; Neon → Roles → reset password; Resend → API keys), then update the
  value in Vercel (then Redeploy) and in `.env.local`. **15 min.**
- [ ] **Turn on 2FA for your Google account** — you sign into Postbox only
  through Google OAuth, so Google's second factor gates the sign-in before
  Clerk is reached. myaccount.google.com → Security → 2-Step Verification.
  **2 min.**
- [ ] **Turn on 2FA for the Clerk dashboard account** — a different account
  and the bigger blast radius: it administers the whole instance.
  dashboard.clerk.com → avatar → Account → Security. **2 min.**
- [ ] **Tidy the Resend inbound webhook URL** — the `?secret=` query form was
  removed from the code on 13 Oct 2026; deliveries are authorised by their
  Svix signature (`RESEND_WEBHOOK_SIGNING_SECRET` is set in Vercel). If the
  endpoint URL in Resend → Webhooks still ends in `?secret=...`, edit it off
  so the old value stops being written to logs. Harmless either way.
  **2 min.**
- [ ] **Connect the Clerk webhook** — new on 28 Nov 2026. Without it a
  deleted Clerk user keeps their agent row (and keeps getting new-ticket
  emails), and an address changed in Clerk never reaches Postbox. The
  endpoint answers 503 to everything until its secret is set. **How:**
  dashboard.clerk.com → the production instance → Configure → Webhooks →
  Add Endpoint. URL `https://postbox.help/api/webhooks/clerk`; subscribe to
  `user.deleted` and `user.updated` only. Copy the endpoint's Signing Secret
  (`whsec_…`) into Vercel as `CLERK_WEBHOOK_SIGNING_SECRET` (Production),
  then Redeploy. In Clerk, "Testing" → send a `user.updated` example: it
  should show 200. **10 min.**
- [ ] **Migrations 0034 and 0035 reach production before the new code** —
  28 Nov 2026. Both are applied by the deploy's own build
  (`scripts/vercel-build.mjs`: `db:migrate`, then `build`; see `DEPLOYMENT.md`), so nothing
  to run by hand; just do not deploy this code any other way. 0035 also
  deletes bug reports and access requests left behind by workspaces deleted
  before it (the privacy policy says those went with the workspace), and
  adds a consent CHECK that stays NOT VALID if any old subscribed row has
  no consent recorded (check `SELECT convalidated FROM pg_constraint WHERE
  conname = 'subscribers_subscribed_has_consent'` afterwards; false means
  such rows exist and should be looked at, not backfilled). **2 min.**
- [ ] **Resend the January client's invite when they are ready** — updated 28 Nov 2026.
  Invites now need the secret link in their email as well as the address,
  and an invite sent before that has no link, so migration 0035 marks every
  pending invite expired. Workspace 27 (live in January) will show
  "Invite expired": press **Resend invite** when they are ready to sign up —
  the new email's link works for 48 hours, on the device it is opened on.
  The same applies to every other client "Awaiting sign-in", and to
  teammates still pending in a client's Settings → Team (their owner presses
  Resend invite there). **1 min.**
- [ ] **Upgrade Vercel to Pro (~$20/mo)** — Hobby's terms prohibit commercial
  use, and Postbox has real business clients and a pricing page. This has
  nothing to do with cron any more (scheduling runs on GitHub Actions); it is
  a licensing matter. Vercel → Settings → Billing → Pro.
- [ ] **Resend paid tier before the first active client** — the free plan is
  3,000 emails a month capped at **100 a day**, and every tenant's
  acknowledgements, replies, welcome emails and campaigns leave through the
  one account. The daily health check warns at 80% and errors at the cap, but
  nothing can unblock it except the plan. Watch resend.com/metrics.
- [ ] **Give CI a Neon API key for the database tests** — new on 28 Nov 2026.
  The `db-tests` job in CI runs real SQL on a throwaway Neon branch made from
  `dev`, and FAILS on every push until these exist (it names the missing
  one). **How:** (1) console.neon.tech → your organization → Settings → API
  keys → Create new → Project-scoped → the Postbox project (a personal key
  from the profile menu → Settings → API keys also works, but reaches every
  project you can). (2) GitHub → this repo → Settings → Secrets and variables →
  Actions → New repository secret: `POSTBOX_NEON_DB`, the key (done 28 Nov 2026). (3) Same page,
  Variables tab → New repository variable: `NEON_PROJECT_ID`, from Neon →
  the project → Settings → Project ID. (4) Only if the dev branch is not
  called `dev`: a variable `NEON_DEV_BRANCH` with its name. Each run's branch
  is `ci-db-<run>-<attempt>`, deleted when the job ends and set to expire
  after two hours anyway; one still in Neon's branch list later than that
  means a delete failed. **10 min.**
- [ ] **Check the scheduled-job alerts reach you** — new on 28 Nov 2026. The
  campaign sweep, auto-reply sweep and daily health check now check in with
  Sentry, which alerts when one is missed or fails. The monitors
  (`postbox-campaign-sweep`, `postbox-auto-reply-sweep`,
  `postbox-health-check`) create themselves on each job's first production
  run after the next deploy; the health check's can be forced from GitHub →
  Actions → Health check → Run workflow. **How:** Sentry → Crons: confirm
  all three are listed with the right schedules, then open one → its alert
  settings and make sure a missed check-in notifies you (email, or wherever
  Sentry's other alerts already reach you). Needs `SENTRY_DSN` on Vercel
  Production, which error reporting already uses. **10 min.**

## 2 · Do soon

- [x] **Set up staging** — done 2 Dec 2026. A Neon `staging` branch (from
  dev, fake data); Vercel Preview has its own `DATABASE_URL` for it,
  `DATABASE_ENV=staging`, Clerk test keys, a placeholder Resend key and the
  staging URL; only `main` and `staging` deploy; a long-lived `staging` branch
  that everything merges into, released to `main` in one reviewed PR.
  `DEPLOYMENT.md`, "Staging", has the details. Until that day Preview shared
  production's `DATABASE_URL`, so every pushed branch migrated production.
- [x] **Read your Neon CU-hours for last month** — done 31 Dec 2026
  (`PRICING.md` §4 says where they go): most of it was the auto-reply sweep
  waking the database every fifteen minutes. It goes hourly with the first
  release after that date, because GitHub runs schedules from `main`.
- [ ] **Move Neon to the Launch plan** — decided 31 Dec 2026. Launch has no
  minimum fee: $0.106 a CU-hour and $0.35 a GB-month. Do it at once if Neon
  emails a usage warning. **How:** Neon Console → Billing → Change plan →
  Launch. Then Spending limit → Set spending limit, and under "When limit is
  reached" choose **Only send email alerts**; the default suspends the
  database. **5 min.**
- [ ] **Decide on backups** — Neon Free has limited point-in-time recovery.
  Options: Neon paid; a nightly `pg_dump` from GitHub Actions to private
  storage (needs a bucket and keys from you, in secrets, not chat); accept
  the risk. Recommendation: the dump.
- [ ] **Have the Terms and Privacy pages reviewed by a human** — honest and
  tailored, written by an AI, and rewritten again on 11 Nov 2026 because the
  live privacy policy still said campaign sending was off and named Amazon
  SES as a sub-processor. It now lists Neon, Clerk, Resend, Vercel,
  Cloudflare, Sentry and Stripe, describes single opt-in as the default, and
  describes operator access and the access log; check it matches what you
  run. The terms lost a sentence saying nothing in them was "an offer of a
  working send today", which was a contractual statement, not only a fact.
- [ ] **Write the acceptable-use warranty** — the clause where each client
  warrants that their subscriber list was consented. Under PECR, Postbox is
  liable as the party that transmits or instigates a marketing email; the
  consent evidence the product captures is the technical half and this is
  the contractual half.
- [ ] **Decide the Sentry plan** — the free Developer tier (5,000 errors a
  month) is enough. Let the trial lapse rather than upgrading; nothing in the
  code depends on paid features.
- [ ] **Keep the repository active** — GitHub switches off scheduled
  workflows in a repository with no commits for 60 days, and the auto-reply
  sweep, the campaign sweep and the daily health check are all scheduled
  workflows. Sentry's cron monitors now alert when they stop (see "Check the
  scheduled-job alerts reach you"), but only once they have. The project went
  29 days without a commit before 11 Nov 2026. Next deadline, if nothing is
  committed: about 10 January 2027. Any commit resets it.
- [ ] **Check the `.help` renewal** — year one was £1.99; renewal is roughly
  £20–30. Confirm auto-renew and a valid card at the registrar. Everything
  dies with the domain.

## 3 · Verify, because the repo cannot

These may already be done. Each is a Vercel or dashboard setting the code
reads but cannot report on.

- [ ] `CRON_SECRET` set in Vercel **and** as a GitHub Actions repository
  secret, with `APP_URL` as a repository variable. Marked done on 23 August.
  A 503 in a sweep run means it is unset on Vercel; a 401 means the two copies
  differ.
- [ ] `CAMPAIGN_DELIVERY_MODE=resend` and `CAMPAIGN_FROM_ADDRESS` set in
  Vercel. The 14 September campaign proves they were then.
- [ ] `POSTBOX_CONTACT_KEY` set, so `/contact` posts into Postbox's own
  workspace. Until it is, the page says it is not connected rather than
  dropping messages.
- [ ] `SUBSCRIBE_TOKEN_SECRET` set as its own value rather than falling back
  to the inbound secret.
- [ ] `IMPERSONATION_CHAIN_SECRET` and `ADMIN_ACTION_CHAIN_SECRET` chosen once
  and stored somewhere the holder of `DATABASE_URL` is not. They cannot be
  rotated later.
- [ ] `RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET` set for the second Resend
  endpoint (`/api/webhooks/resend`), which is what writes "Delivered" under a
  reply and suppresses an address on a campaign bounce.

## 4 · Decisions

- [ ] **Product name** — "Postbox" is an existing email client. No issue at
  this scale; decide before spending on marketing or SEO.
- [ ] **Per-tenant sending domains, or one shared marketing address** — today
  every client's campaign leaves from one verified address with their name in
  front of it. Per-tenant domains isolate reputation and solve PECR's sender
  identification, and get harder to retrofit every week.
- [ ] **Ask the pilot clients for structured feedback** — what is confusing,
  what is missing, would they pay. Only you can have that conversation.

## 5 · Done, kept for the record

- Sentry error monitoring, browser and server, verified in production (3 Aug).
- DMARC report address fixed (3 Aug). Orphan Clerk user deleted (3 Aug).
- Privacy policy lists Sentry and (later) Stripe as sub-processors.
- `CRON_SECRET` and `APP_URL` set (23 Aug).
- Prices signed off at £12 / £29 / £59 (11 Sep).
- Amazon SES removed, campaigns sending through Resend (14 Sep).
- Contact page and the Postbox workspace it posts into (30 Aug; key status
  unverified, see §3).
- Branch protection on `main` (11 Nov): the CI check must pass before a
  merge; force-pushes and deleting `main` are blocked. No approval is
  required, since GitHub will not let you approve your own PR, and as admin
  you can still override with `gh pr merge --admin` in an emergency.
- Next.js 16.4.6 (11 Nov), which closed a critical advisory published while
  the project was idle.
