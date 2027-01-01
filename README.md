# Postbox

A support inbox and newsletter for small businesses: contact-form enquiries
and customer emails become threaded tickets the business replies to, and the
same workspace runs its mailing list.

[![CI](https://github.com/JordanGrieve/postbox/actions/workflows/ci.yml/badge.svg)](https://github.com/JordanGrieve/postbox/actions/workflows/ci.yml)

**Live:** https://postbox.help

## About

Small businesses get enquiries from a website form, a shared mailbox and
replies to old emails, and they end up in three places. Postbox puts them in
one inbox. Each business gets its own workspace, and many businesses share one
deployment, with their data kept apart.

- **One inbox for every enquiry.** A website contact form posts straight in,
  and email forwarded to the workspace's inbound address becomes a ticket.
  An email that mentions an order number becomes an order ticket, with the
  order number shown on it.
- **Replies are real email.** They go out as `"Business Name"
  <replies@postbox.help>`, or from the business's own address once it has set
  one up, and the customer's answer threads back into the same ticket. Each ticket's reply address carries its own secret, so a
  ticket number alone can't be used to mail into another business's thread.
- **A newsletter in the same place.** A signup form for the business's site,
  a branded welcome email, a composer with an image and products, unsubscribe
  and bounce suppression, and a consent record on every subscriber.
- **A send is claimed before it goes out.** Each recipient row is claimed
  before the email is handed to Resend, so a crash mid-send loses at most one
  email rather than repeating the batch. One gap remains: if Resend accepts
  an email but saving its message ID then fails, the row is marked failed
  even though it was sent, and a retry could send it again.
- **Held to WCAG 2.2 AAA.** CI checks the stylesheets for contrast,
  resizable text and reduced motion, and measures 44px targets in a browser on
  some screens. The rest is measured by hand on the rendered pages.
  [STYLE-GUIDE.md](STYLE-GUIDE.md) has the rules.

It deliberately doesn't write replies with AI, connect to online shops, or
send automated email sequences.

## Tech stack

- **Next.js 16** (App Router, Turbopack), **React 19**, **TypeScript**
- **Neon** Postgres through **Drizzle ORM**
- **Clerk** for sign-in
- **Resend** for all email, sending and inbound parsing
- **Stripe** for billing, **Sentry** for errors
- **Vercel** (London region) for hosting, **GitHub Actions** for CI and the
  scheduled jobs

## Getting started

### Prerequisites

- npm 11, Node 24 (the version in [`.nvmrc`](.nvmrc))
- A Clerk application (development keys are fine)
- A database: a schema-only Neon branch, or Postgres in Docker
- A Resend API key, if you want email to actually send

### 1. Install

The lockfile is written by npm 11. Check your version with `npm -v`.

```bash
npm ci
```

If `npm -v` says 10, run this instead:

```bash
npx npm@11 ci
```

### 2. Configure

Copy the example file, then fill in at least the variables marked
"required" under [Configuration](#configuration).

```bash
cp .env.example .env.local
```

### 3. Set up a development database

`db/guard.ts` refuses to connect from your machine unless
`DATABASE_ENV=development` says the database is a development one, which
makes running against production by accident much less likely. It trusts
that declaration and doesn't inspect the URL, so a production URL labelled
`development` gets through. `ALLOW_PRODUCTION_DB=1` deliberately allows a
production connection for one command.

**Neon:** make a schema-only branch and point `DATABASE_URL` at it. Then apply
the migrations and add fake data:

```bash
npm run db:migrate
```

```bash
npm run db:seed-dev
```

If `npm run db:migrate` exits with no error message, the branch has the
tables but not Drizzle's record of which migrations ran.
[docs/DEV-DATABASE.md](docs/DEV-DATABASE.md) explains how to rebuild the dev
branch from migrations. Do this only on your dev branch, never on production.

**Docker:** with Docker Desktop running, start a local Postgres:

```bash
npm run db:local:up
```

Then use `npm run db:local:migrate` in place of `npm run db:migrate`.
[docs/DEV-DATABASE.md](docs/DEV-DATABASE.md) walks through both options,
including the connection string for the Docker one.

### 4. Run

```bash
npm run dev
```

Open http://localhost:3000. Sign-up is invite-only, so a new account sees a
no-access page. To sign in to the seeded workspace, take your user ID from the
Clerk dashboard and run the command below. It deletes the seeded workspace and
makes it again, so anything you added to it is lost:

```bash
SEED_CLAIM_CLERK_USER_ID=user_xxx npm run db:seed-dev
```

Or set `OPEN_SIGNUP=true` in `.env.local` to start with an empty workspace.

## Configuration

Every variable below is described in [`.env.example`](.env.example), in many
cases with what happens when it's unset. Most features fail closed: a missing secret switches
that feature off with a clear error rather than running unprotected.

| Variable | Required | What it's for |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Postgres connection string |
| `DATABASE_ENV` | Yes, locally | `development` on your machine, `staging` on the staging preview. Production is detected from Vercel |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Yes | Clerk sign-in |
| `NEXT_PUBLIC_APP_URL` | Yes | This app's public URL, used in the install snippets |
| `RESEND_API_KEY` | To send email | Resend. Needs full access for a business to use its own address, because that adds the domain there |
| `EMAIL_FROM_ADDRESS` | To send email | Sender for replies and notifications. Its domain must be verified in Resend |
| `INBOUND_EMAIL_DOMAIN` | For inbound email | Domain with Resend's inbound MX, used for per-ticket reply addresses |
| `INBOUND_WEBHOOK_SECRET`, `RESEND_WEBHOOK_SIGNING_SECRET`, `RESEND_DELIVERY_WEBHOOK_SIGNING_SECRET` | For inbound email and delivery status | Verify Resend's two webhooks |
| `CLERK_WEBHOOK_SIGNING_SECRET` | In production | Verifies Clerk's user webhook |
| `SUBSCRIBE_TOKEN_SECRET` | For confirmed (double opt-in) signups and the welcome email | Signs confirmation links and the welcome email's unsubscribe link. At least 16 characters. Falls back to `INBOUND_WEBHOOK_SECRET`, if that is as long and not the example value. With neither, confirmed signups are refused with a 503 and no welcome email is sent |
| `CAMPAIGN_DELIVERY_MODE`, `CAMPAIGN_FROM_ADDRESS` | For newsletters | Campaigns only send when the mode is exactly `resend` and a sender is set |
| `CRON_SECRET` | For the scheduled jobs | Shared with GitHub Actions, which calls the sweep routes |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_BUSINESS` | No | Billing. Unset, the billing page says payments aren't set up |
| `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_AUTH_TOKEN` | No | Error reporting and source-map upload |
| `OPEN_SIGNUP` | No | `true` allows self-serve sign-up. Default is invite-only |
| `POSTBOX_CONTACT_KEY` | No | Lets Postbox's own `/contact` page post into its workspace |
| `IMPERSONATION_CHAIN_SECRET`, `ADMIN_ACTION_CHAIN_SECRET` | No | Key the audit-log hash chains. Set each before its chain has rows. Setting or changing one later makes the existing rows fail verification until `npm run db:rekey-chains` re-hashes them (see [Scripts](#scripts)) |

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run check` | Typecheck, lint, unit tests and production build, in that order. CI runs this same command, plus `npm run test:db` as a separate job |
| `npm run typecheck` / `lint` / `test` / `build` | One step of `check` |
| `npm run test:db` | Tests against real SQL. Refuses any database that isn't declared development |
| `npm run db:generate` / `db:migrate` | Create a migration from `db/schema.ts` / apply migrations |
| `npm run db:seed-dev` | Fake data for a development database |
| `npm run db:local:up` / `down` / `reset` / `migrate` | Disposable Postgres in Docker |
| `npm run db:seed` / `db:seed-client` / `db:bootstrap` | A demo workspace, a client workspace, the first admin (set `POSTBOX_BOOTSTRAP_ADMIN` to your email) |
| `npm run db:rekey-chains` | Re-hashes both audit chains under a new secret given in `NEW_CHAIN_SECRET`. Without `-- --write` it's a dry run that changes nothing. Against production it also needs `ALLOW_PRODUCTION_DB=1`. Read the top of `db/rekey-chains.ts` first |

[ENGINEERING.md](ENGINEERING.md) says when to use the everyday ones.

## Project structure

```text
app/
  (dashboard)/     Signed-in screens: inbox, tickets, newsletters, subscribers, settings
  (admin)/         The operator console
  (legal)/         Privacy and terms
  s/, u/           Subscribe and unsubscribe pages a business's customers see
  api/             Route handlers. Each one authenticates itself
components/        Shared UI: mail/, newsletter/, marketing/, skeletons/
lib/               Domain logic, one concern per file
db/                Drizzle schema, migrations, the database guard, seed scripts
tests/             Vitest, including render harnesses for every screen
scripts/           check.mjs, and the build script Vercel runs
proxy.ts           Clerk route gating and the list of public routes
```

Imports point one way, `app/` → `components/` → `lib/` → `db/`, and a test
enforces it.

## How it works

```text
Website form ─────▶ POST /api/tickets/:key ──▶ ┐
Forwarded email ──▶ POST /api/inbound ───────▶ ├─▶ tickets + ticket_messages
                                               ┘          │
                    Dashboard (signed in) ◀───────────────┘
                    reply ─▶ Resend ─▶ customer ─▶ Reply-To: per-ticket address
                                                    └─▶ POST /api/inbound threads it back

Signup form ──▶ POST /api/subscribe/:key ──▶ subscribers ──▶ welcome email
Composer ─────▶ campaign_recipients ──▶ hourly sweep or Send now ──▶ Resend
```

**Keeping businesses apart.** Tickets, contacts, subscribers and campaigns
carry a `workspace_id`, and queries on them filter by it inside the
statement. Rows such as ticket messages, ticket labels and campaign recipients have
no `workspace_id` of their own and get their workspace through a parent
row. `tests/tenancy-invariants.test.ts` reads the raw SQL that touches six
of those tables (labels, stars, reads, attachments, list memberships and
campaign recipients) and fails if a statement doesn't constrain the
workspace.
It doesn't check query-builder reads or every table, so it's a safety net,
not proof that every query is scoped. Public
endpoints find the workspace by its key. Signed-in screens take it from the
Clerk session or, for an operator, from the audited session they opened. The contact
form and newsletter signup endpoints are rate-limited per workspace and per IP address in
Postgres, so the limits hold across serverless instances.

**Operators.** Postbox staff can enter a business's workspace only by opening
an audited session. Each session is written to a hash-chained log, and the
business can see the visits in Settings → Team → Access log.

**Connecting a business's website.** Settings → Website & email → Setup steps
offers a prompt the
business can give to whatever AI assistant built their site, which finds the
real form and connects it, or a no-code option that points an existing form's
`action` at Postbox. The main form uses the workspace's key, and each
extra form you add gets its own.

## Testing

```bash
npm test
```

Unit and component tests run with Vitest, and need no database or
`.env.local`. Some of them drive the machine's own Chrome, so Chrome must be
installed. The real-SQL tests (`npm run test:db`) need a development
database. Every signed-in screen can be rendered without a login through the
`tests/*-views-render.test.tsx` harnesses. [AGENTS.md](AGENTS.md) explains
them and the browser accessibility checks.

## Deployment

Postbox runs on Vercel. Only two branches deploy:

| Branch | Deploys to |
| --- | --- |
| `main` | Production, https://postbox.help |
| `staging` | A preview on a separate staging database with fake data |

Changes go into `staging` through pull requests, then reach `main` in one
release pull request, merged with a merge commit. Every deploy runs the
database migrations before the build, so new code never serves against an
old schema, and migrations must be additive. Vercel doesn't wait for CI, so
check the Actions tab after a release. The scheduled jobs (newsletter sweep,
auto-replies, health check) run from GitHub Actions.

[DEPLOYMENT.md](DEPLOYMENT.md) covers the environments, the Resend and Clerk
setup, and the scheduled jobs. [ENGINEERING.md](ENGINEERING.md) covers the
pull request and release flow.

## Further reading

| Document | Read it when |
| --- | --- |
| [ENGINEERING.md](ENGINEERING.md) | Before any change: workflow, standards, definition of done |
| [AGENTS.md](AGENTS.md) | Before any change: rules learned from past breakages |
| [STYLE-GUIDE.md](STYLE-GUIDE.md) | Before touching a screen or a stylesheet |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Setting up or changing an environment |
| [docs/DEV-DATABASE.md](docs/DEV-DATABASE.md) | Setting up a development database |
| [docs/NEWSLETTER.md](docs/NEWSLETTER.md) | Working on newsletters |
| [PROJECT_STATUS.md](PROJECT_STATUS.md) | Checking where things stand |

## License

There's no licence file yet, so the code is not licensed for reuse.
