# Deployment & environments

Current as of 11 October 2026; the production deploy, CI and Staging
sections as of 2 December 2026. The earlier version described an Amazon SES
configuration that was removed on 14 September; none of it applies.

## How production deploys work

- Push to `main` → GitHub Actions CI runs → Vercel builds and deploys. The
  two are independent: Vercel does not wait for CI, so a red CI run with a
  green deploy is possible and has happened. Read the Actions tab.
- **Only `main` and `staging` deploy.** `git.deploymentEnabled` in
  `vercel.json` turns automatic deploys off for every other branch. Changes
  reach `main` through one release PR from `staging` (ENGINEERING.md §3).
- **Migrations run on deploy**: `vercel.json` runs
  `scripts/vercel-build.mjs`, which runs `npm run db:migrate` and then
  `npm run build` for a production build, so the schema lands before the
  code that depends on it. A failed migration fails the deploy and the
  previous one keeps serving. A deploy with no new migrations is a no-op.
  **Migrations 0034 and 0035 (28 Nov 2026) must be applied to
  production before the code from the same day serves**: the invite claim,
  the console and the workspace deletion read their columns and keys. The
  build order above does that; never ship that code by a path that skips
  `db:migrate`. While the build runs, the old code serves against the new
  schema, which is safe: 0035 only adds nullable columns, constraints every
  current writer satisfies, and a trigger the current send path satisfies.
  An invite created by the old code in that window has no link secret and
  needs **Resend invite** once the new code is live.
- Functions are pinned to `lhr1` (London) next to the Neon database. Keep the
  region pin; it roughly halves request latency.
- The lockfile is written with **npm 11**, and CI installs npm 11 before
  `npm ci` (Jordan's call, 21 Nov 2026; `.github/workflows/ci.yml` says why).
  npm 10's `npm ci` rejects an npm 11 lockfile. This line said npm 10 until
  2 Dec 2026. Which npm Vercel installs with is not recorded; if an install
  fails there, its build log says.

## CI

`.github/workflows/ci.yml` runs on every pull request, whatever its base,
and every push to `main` or `staging`. Its required job, `test-and-build`, runs `npm run check`
(`scripts/check.mjs`, since 2 Dec 2026), the same command ENGINEERING.md has
every change run locally. That command runs these steps in this order, on
purpose, and stops at the first failure:

1. `npm run typecheck`, which runs `next typegen` first because route types
   are generated.
2. `npm run lint`, which fails on any warning.
3. `npm test` (Vitest).
4. `npm run build`.

Typecheck is first because both build breakages this repo has had were parse
errors no linter can see; `AGENTS.md` has the story.

The build uses dummy env values declared in the workflow. Every page is
dynamic, so nothing contacts a real service at build time; a page that runs
queries during static generation would start failing CI and should be kept
dynamic.

### The database suite (`npm run test:db`)

The unit suite stubs `@/db`, so it proves no SQL. `tests/db/` runs real
`lib/` functions against real Postgres with its own config
(`vitest.db.config.mts`); the unit config excludes it. Each file makes a
throwaway workspace with `provisionWorkspace` and deletes it afterwards.
`tests/db/setup.ts` deletes `RESEND_API_KEY`, stands in for the Resend SDK
and Clerk with modules that throw, and refuses any database not declared
with `DATABASE_ENV=development` (so never on Vercel, never under
`ALLOW_PRODUCTION_DB`).

- **Locally** it runs against the dev branch in `.env.local`. Run
  `npm run db:migrate` first if the branch is behind.
- **In CI** the `db-tests` job creates a Neon branch from `dev` for the run
  (`neondatabase/create-branch-action`, named `ci-db-<run>-<attempt>`,
  expiring after two hours), applies the migrations, runs the suite and
  deletes the branch whatever happened (`neondatabase/delete-branch-action`,
  `if: always()`). It refuses to start if the parent is the project's default
  (production) branch. It needs the `POSTBOX_NEON_DB` secret (the Neon API key) and the
  `NEON_PROJECT_ID` variable (`NEON_DEV_BRANCH` if dev is not called `dev`),
  and fails, naming what is missing, without them. A Postgres container
  would not do: the app talks to Neon over HTTP.

## Scheduled jobs

All scheduling is **GitHub Actions**, not Vercel Cron: it was set up while the
project was on Vercel's Hobby plan, which rejects sub-daily cron expressions, and
Actions schedules are free. Three workflows, each with `workflow_dispatch` for a manual run:

| Workflow | Calls | Cadence | Why that cadence |
| --- | --- | --- | --- |
| `campaign-sweep.yml` | `GET /api/cron/campaigns` | hourly | Each tick wakes the Neon compute. Five-minute sweeps ran at roughly 180 CU-hours against a 100-hour free allowance, and Neon answers an overage by suspending the compute. "Send now" sends inside the request, so the hour only governs scheduled campaigns and the safety-net pass. |
| `auto-reply-sweep.yml` | `GET /api/cron/auto-replies` | hourly, same tick as the campaign sweep | Sends the replies held outside business hours once the workspace opens. It ran every fifteen minutes in December 2026 and used most of that month's Neon compute (`PRICING.md` §4); sharing the campaign sweep's tick means one wake serves both. |
| `health-check.yml` | `GET /api/cron/health` | daily, 09:00 UTC | Quiet workspaces, stalled campaigns, rejected ingestion, the daily email quota, all pushed to Sentry. It also tidies files (below). |

`SWEEPS_PER_DAY` in `lib/campaign-schedule.ts` is 24 and every on-screen
estimate derives from it; `SWEEP_CADENCE` turns it into words so prose cannot
drift from the schedule. If you change the cron line, change the constant.

Things to know:

- **Two secrets stores, one value.** The workflows read the repository secret
  `CRON_SECRET`; the routes read the Vercel env var `CRON_SECRET`. They must be
  byte-identical. The workflows also need a repository **variable** `APP_URL`
  holding the deployed origin.
- **Schedules are best effort.** GitHub delays runs under load, drops them
  with no backfill, and **disables a scheduled workflow after 60 days without
  a commit to the repository**. If campaigns or held auto-replies stop
  draining, look at the Actions tab before suspecting the code.
- **A failed tick is a red run.** The curl uses `--fail-with-body`, so a
  non-2xx fails the job and logs the status and body. A cron that silently
  401s for weeks is the failure mode that cost five weeks on `/api/inbound`.
- **A missing tick is a Sentry alert.** Each cron route checks in with a
  Sentry Cron Monitor (`withCronMonitor` in `lib/cron-monitor.ts`) after its
  secret check, in production only. Sentry creates the three monitors from
  the config each check-in carries and alerts when a run is missed, fails
  (a non-2xx or a throw) or overruns. Their schedules must equal the
  workflows' cron lines; `tests/cron-monitor.test.ts` fails if they differ.
  A check-in never changes a job's response: with no DSN it does nothing,
  and the flush runs after the response.
- **Every cron route fails closed.** `authorizeCronRequest` returns 503 to
  every caller while `CRON_SECRET` is unset; 401 means the two copies differ.
  The campaign sweep 503s again, separately, without `CAMPAIGN_FROM_ADDRESS`.
- `maxDuration = 60` on the campaign route must stay in step with
  `FUNCTION_BUDGET_MS` in `lib/campaign-cron.ts`, which the batch size is
  derived from. The inline "Send now" pass uses a shorter twelve-second budget.
- Delayed auto-replies (5 minutes, 1 hour) are still unsupported;
  `SUPPORTED_DELAYS` is immediate only. The auto-reply sweep drains the
  out-of-hours queue, not arbitrary jobs.

## Staging (since 2 Dec 2026)

`staging` is a long-lived branch and the integrated test environment. Every
change is squash-merged into it first; when it is right, one release PR
takes it into `main` with a merge commit (ENGINEERING.md §3).

Until that day, `DATABASE_URL` was one Vercel variable shared by Production
and Preview, and the build command was `npm run db:migrate && npm run build`.
Every preview build of every pushed branch therefore migrated the
**production** database.

### Where it runs

Vercel builds the `staging` branch as a preview. Its stable address is the
branch URL,
`https://ticket-system-git-staging-grievejordan-7631s-projects.vercel.app`;
each build also gets its own. No other branch deploys.

Opening it asks for a Vercel sign-in first, then a Postbox one. Postbox's is
the Clerk **development** instance, as on a laptop, so a postbox.help account
does not exist there. Clerk takes sessions only from the addresses in
`lib/authorized-parties.ts`; a preview adds its own from Vercel. Until
2 Jan 2027 it did not, and nobody could sign in to staging.

### Preview's environment variables

Set in Vercel → Settings → Environment Variables, scoped to **Preview**.
Production's values are unchanged.

| Variable | Preview value | Why |
| --- | --- | --- |
| `DATABASE_URL` | The Neon `staging` branch (project Ticket-System, branched from `dev`, fake data) | So nothing a preview does can reach production |
| `DATABASE_ENV` | `staging` | `db/guard.ts` refuses a non-production Vercel deployment that does not declare `staging` or `development`. A Preview set up as it was before is refused, not trusted |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | The Clerk **development** instance's `pk_test` / `sk_test` | The production instance is locked to postbox.help, so sign-in on a preview URL fails with it |
| `RESEND_API_KEY` | `re_placeholder` | `lib/email.ts` reads the placeholder as "not configured" and skips sending. No mail leaves staging |
| `NEXT_PUBLIC_APP_URL` | The staging branch URL above | Links the app builds point at staging, not postbox.help. A `NEXT_PUBLIC_` value is baked in at build time, so a change needs a redeploy |
| `CAMPAIGN_DELIVERY_MODE` | Not set (Production only) | Campaign sends use the log deliverer: recorded, never sent |
| `BLOB_STORE_ID` | Its own private Blob store, never production's | Set by Vercel when a store is connected to Preview ("File storage", below) |
| Stripe keys, the Sentry DSN, `CRON_SECRET` | Not set (Production only) | Billing says it is not set up; Sentry sends nothing; the cron routes answer 503, and no scheduled job calls staging anyway |

Shared by both environments: the Clerk sign-in URL variables,
`INBOUND_WEBHOOK_SECRET`, `INBOUND_EMAIL_DOMAIN` and
`RESEND_WEBHOOK_SIGNING_SECRET`.

### When migrations run

`scripts/vercel-build.mjs` decides, and `tests/vercel-build-script.test.ts`
pins it:

| Build | Runs |
| --- | --- |
| Production (`VERCEL_ENV=production`) | `db:migrate`, then `build` |
| The `staging` branch's preview | `db:migrate`, then `build` |
| Any other build (none deploy automatically) | `build` only |
| No `VERCEL_ENV` at all | Nothing: it refuses rather than guess, since a guess of "not production" would serve new code on an old schema |

So a migration reaches the staging database when its PR merges into
`staging`, and production at the release. A failed migration fails that
deploy, and the previous one keeps serving. A migration still has to be
additive: the old code serves against the new schema while each build runs
(the `schema-change` skill).

### Resetting the staging database from dev

When staging's data has become a mess, reset the branch to its parent,
`dev`. A reset keeps the branch and its connection string, so Vercel's
`DATABASE_URL` stays right. It throws away everything written on staging
since. The project id is in Neon → project → Settings (the same value as
the `NEON_PROJECT_ID` repository variable).

```bash
npx neonctl auth                       # once; signs in through the browser
npx neonctl branches list --project-id <project-id>
npx neonctl branches reset staging --parent --project-id <project-id>
# Or keep the old state under another name, to look at it first:
npx neonctl branches reset staging --parent --preserve-under-name staging-before-reset --project-id <project-id>
```

Then Vercel → Deployments → the latest `staging` deployment → **Redeploy**.
Its build runs `db:migrate`, which applies anything merged into staging that
dev had not run yet.

Reset only from a dev that carries **no migration staging lacks**. Dev runs
a feature branch's migration while it is being built; a reset copies it to
staging, and Drizzle then skips any merged migration that is older than it,
silently. If dev is ahead, rebuild dev from migrations first
(`docs/DEV-DATABASE.md`), from a checkout of `origin/staging`.

## Environment variables

Source of truth is Vercel → Settings. `.env.example` lists every variable with
the reasoning beside it. Gotchas learned the hard way:

- Env edits do **nothing** until the next deploy, and "Redeploy" on an old
  deployment rebuilds the *old commit*.
- Values go in **without quotes**.
- `INBOUND_EMAIL_DOMAIN` is the **root** domain; Resend requires the MX at
  the apex.
- Rotating any secret means updating the provider, Vercel, **and** `.env.local`.

### Campaign sending

Two gates, both unset by default, both failing closed on their own. The
pipeline is complete and inert until both are opened deliberately.

| Variable | Effect when unset |
| --- | --- |
| `CRON_SECRET` | The sweep route 503s to every caller, the scheduler included. Set it in **both** Vercel and the GitHub repository secrets. |
| `CAMPAIGN_FROM_ADDRESS` | The sweep 503s before constructing a deliverer. No fallback to `replies@`: a marketing complaint against the primary domain would degrade the reputation carrying every tenant's ticket replies. Must be on a domain verified with Resend. The workspace's name is put in front of it per send. |
| `CAMPAIGN_DELIVERY_MODE` | The log deliverer: records what would have been sent, mints a synthetic message id, contacts nobody. Only the exact string `resend` selects the real provider. `ses`, left over from the Amazon experiment, now means log too, by design: a stale variable must not turn into a failing sweep or a surprise send. |

Nothing else is needed for campaigns: Resend is already configured for
transactional mail and campaigns spend the same monthly allowance. That is
also why `RESEND_API_KEY` being present is deliberately **not** read as
permission to mail a subscriber list.

### A client's own address

Settings, Website & email lets a client send from its own domain. Postbox adds
the domain at Resend, shows the client the DNS records, and starts using the
address once Resend has found them: when they press Check now, or by itself at
the next hourly sweep. Resend stops looking after three days. From then on the
daily health check has it look again. If Resend ever refuses the address, the
email goes from ours and Sentry gets a `[sending-domain]` error.

- **`RESEND_API_KEY` needs full access.** A sending-only key cannot add a domain.
- **Resend's plan limits how many domains the account holds.** Once it is full,
  the next client is told to get in touch and Sentry gets "our Resend plan has
  no room for another domain". Upgrade the plan there; nothing here changes.
- **A Resend account holds a domain once.** One added from a laptop, or by hand
  in Resend, stops a client adding it on the live site, so remove it afterwards.
  Staging has no real key, so it cannot add one at all. Never add a client's by
  hand because Postbox could not: Postbox would not use it, and may take it for
  one of its own that went missing and remove it.
- **An address nobody finishes setting up is dropped after 30 days,** to give its
  place back.
- **A domain stays with the first workspace that was given its records**
  (`sending_domain_owners`), even after that workspace is deleted. One that
  never worked is forgotten after 90 days, and a workspace keeps only its last
  three of those. Resend hands out the same key every time, so the next workspace
  to add it could pass the check without touching the DNS. For the same reason, a
  domain whose DNS already holds the key is refused unless it is known to be
  theirs. Anybody refused is told to get in touch, Sentry gets "was told its
  domain is taken", and nothing in the console gets round it.
- **Refused only because the key is in the DNS?** When no other workspace has the
  domain, its owner can show it is theirs without us: take the
  `resend._domainkey` record out, add the address once that has reached the DNS,
  and put back the records Postbox then shows.
- **To hand a domain over,** have them prove it is theirs: make up a code, and
  look for it in a TXT record they add to the domain. An email from an address on
  it is not proof, because that can be forged. If another workspace still has it
  (`SELECT workspace_id FROM sending_domains WHERE domain = '…'`), remove it in
  that workspace's settings. Then run this on the production database, in Neon's
  console, and they can add it themselves:

  ```sql
  INSERT INTO sending_domain_owners (domain, workspace_id, proven_at) VALUES ('shop.com', 123, now())
  ON CONFLICT (domain) DO UPDATE SET workspace_id = excluded.workspace_id, proven_at = now();
  ```
- **A domain left behind at Resend** takes one of the plan's places. Sentry gets
  `… is still at Resend` when one would not go, and `Resend would not take a new
  domain` when there was no answer, which can leave one too. The daily health
  check clears it out, so look the next day, and remove it by hand if it is there.

### File storage

The pictures and documents on conversations are in **Vercel Blob**
(`lib/file-store.ts`, 2 Jan 2027). Only their names and where they are go in the
database.

There are two stores, one connected to **Production** only and one to
**Preview** only. Make each in Vercel → the project → **Storage** → **Create** →
**Blob**, with access **Private** and region **London (lhr1)**. Neither can be
changed afterwards, `lib/file-store.ts` opens only a private store, and the
privacy policy says the files are in London. Connecting a store sets
`BLOB_STORE_ID`, and like any variable it does nothing until the next deploy. A
read-write token is not needed.

- **With no store** the reply box has no button for files. A customer's files
  are still listed on their message and wait at Resend, which keeps an email for
  30 days. Once a store is connected, one is copied when somebody opens it, and
  the daily tidy copies the rest for about 15 seconds a day, which is a few dozen.
  So connect the store before the release that brings this, not weeks after.
- **On a laptop** they go in the computer's temporary folder, so none of this is
  needed to work on it.
- **The daily health check tidies up**: it deletes files whose message has gone,
  marks what Resend no longer has, and copies what was missed. It answers with
  three counts under `files`, or `null` when there is no store.
- `[attachments] workspace … has no room for more files` means one workspace has
  reached `WORKSPACE_BYTES_MAX` (5 GB). Its new files wait, so there are 30 days
  to raise the limit or talk to the client.

### Everything else that fails closed

`STRIPE_WEBHOOK_SECRET` (every webhook refused), `SUBSCRIBE_TOKEN_SECRET`
(signups refused with a 503, falling back to the inbound secret so the
feature is not dead on arrival), `RESEND_WEBHOOK_SIGNING_SECRET` or
`INBOUND_WEBHOOK_SECRET` (inbound mail refused), `CLERK_WEBHOOK_SIGNING_SECRET`
(the Clerk webhook refused with a 503; see below). `STRIPE_SECRET_KEY` unset
simply means billing says it is not set up; a missing billing key cannot take
the inbox down.

### The Clerk webhook

`/api/webhooks/clerk` keeps the agents table in step with Clerk: on
`user.deleted` it removes that user's agent row (so they stop getting
new-ticket emails and the address is free to invite elsewhere; their
workspace and its data are kept, and the console marks a workspace nobody
can sign in to), and on `user.updated` it copies a changed, verified primary
address onto the row. An operator's admin row is unlinked, never deleted.

Set up once per Clerk instance (production; the development instance only if
previews need it):

1. dashboard.clerk.com → the instance → Configure → **Webhooks** → Add
   Endpoint.
2. URL: `https://postbox.help/api/webhooks/clerk` (a preview's own URL for
   the development instance).
3. Subscribe to **`user.deleted`** and **`user.updated`** only.
4. Copy the endpoint's **Signing Secret** (`whsec_…`) into Vercel as
   `CLERK_WEBHOOK_SIGNING_SECRET`, scoped to the matching environment, then
   redeploy.
5. Clerk → the endpoint → Testing → send `user.updated`: expect 200. A 503
   means the variable is not in the running deployment; a 400 means it is
   the wrong endpoint's secret.

Verification uses `lib/svix.ts`, the same verifier as the Resend webhooks.

### Stripe webhook events

The Stripe endpoint records the id of each event it applies in
`stripe_events`, so a redelivery is applied once. Active claims also serialize
different events for the same subscription while the endpoint re-reads and
applies Stripe's current state, so delivery order does not matter.
It acts on `checkout.session.completed` and `customer.subscription.created`,
`.updated`, `.deleted`, `.paused` and `.resumed`; anything else it is
subscribed to is acknowledged and ignored. No invoice events are needed.
Tick all six on the endpoint in the Stripe dashboard, in test and live
mode. Without `.paused` and `.resumed`, a subscription paused by the pause
endpoint, a trial ending with no card, or a failed payment may never reach
Postbox, because Stripe documents an accompanying `.updated` only for a
pause or resume in the customer portal (since 5 Dec 2026, when a paused
subscription stopped keeping its plan).

Expect failed deliveries in the Stripe dashboard after an ordinary checkout.
Stripe sends the checkout and the subscription's `.created` and `.updated`
within moments of each other; one is applied and the others are answered 409
until it finishes, then succeed on Stripe's retry. The cost is that a pause
or cancellation which collides with another event is applied at that retry,
not at once. A handler that dies holds its subscription's claim for fifteen
minutes before another event can take it over.

Before the production release, compare every workspace with a non-null
`stripe_subscription_id` against its current subscription in Stripe and note
any that are already paused. The old handler could leave those on a paid plan.
Immediately after the new production deployment is Ready, update a
support-owned reconciliation key in each affected subscription's Stripe
metadata to emit a fresh `customer.subscription.updated`; the new webhook
re-fetches the current state and applies the same rules as any other event.
Do not emit these updates before the new handler is live, or resend an
already-processed event id: the current handler would restore the old state,
and the event ledger intentionally treats old ids as duplicates.

Confirm that each paused subscription has `plan = 'trial'`, retains its
`stripe_subscription_id`, and has `subscription_status = 'paused'`. Active
subscriptions with a recognized price should have the matching paid plan. If
Stripe reports a price Postbox does not recognize, leave it ungranted, map the
price first, then emit a fresh update event and verify the row again. Never
grant a plan by hand based on an unknown price.
