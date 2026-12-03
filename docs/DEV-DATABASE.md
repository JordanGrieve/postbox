# The development database

**Until 23 August 2026 there wasn't one.** `.env.local` held the production
connection string, so `next dev`, every `tsx db/*.ts` script and every ad-hoc
diagnostic ran against a live client's customer records — real names, real
email addresses, real support conversations. Nothing sat between a mistyped
`WHERE` clause and a real business's data.

It never went wrong, which is not the same as being safe.

`db/guard.ts` now refuses to connect from a laptop unless the database is
declared. This page is how you declare one.

---

## Set it up once (about two minutes)

Neon branches are copy-on-write clones: instant, and included on the free plan.
A schema-only branch gives you the real schema with none of the real rows.

1. **Neon console → your project → Branches → New branch.**
   - Name: `dev`
   - Parent branch: `production`
   - **Auto-delete: Never.** It defaults to *After 1 day*, which would silently
     destroy your dev branch tomorrow and start failing local dev for no
     visible reason.
   - **Branch schema only** — NOT “Branch data and schema”.

   Schema-only is the important one, and it is the opposite of what the first
   version of this page recommended. A branch *with data* is a copy of real
   customer names, addresses and support conversations sitting on a laptop.
   Schema-only gives you the real schema and no personal data at all, and
   `db:seed-dev` fills it with believable fakes — so you lose nothing except
   the risk.
2. Open the new branch → **Connection string** → copy it.
3. In `.env.local`, replace the connection string and add the declaration:

   ```
   DATABASE_URL="<the dev branch connection string>"
   DATABASE_ENV=development
   ```

4. Bring the schema up to date and put some data in it:

   ```bash
   npm run db:migrate
   npm run db:seed-dev
   ```

   **If `db:migrate` exits 1 with no error message, this is why.** A
   schema-only branch copies the `public` tables but NOT drizzle’s
   `__drizzle_migrations` records. Drizzle therefore believes nothing has been
   applied, tries to run 0000 from the top, hits "relation already exists" —
   and swallows the error behind its spinner, exiting non-zero and silent.

   The fix is to build the branch purely from migrations, which is better
   anyway: it is the only thing that ever proves the migration chain works from
   zero, and a dev database whose history matches the repo exactly cannot drift
   from it.

   ```sql
   -- On the DEV branch only. Check the hostname twice.
   DROP SCHEMA public CASCADE; CREATE SCHEMA public;
   DROP SCHEMA IF EXISTS drizzle CASCADE;
   ```

   Then `npm run db:migrate` again. It should report
   `migrations applied successfully!`.

That's it. `npm run dev` and every script now work exactly as before, against a
database you are free to break.

---

## Or: a throwaway database in Docker

Added 2 December 2026. A Postgres on your own machine that you can delete and
recreate in seconds, offline, with no Neon account and no Neon branch. Docker
Desktop has to be running.

1. Start it. The first run pulls two images, about 1.5 GB on disk; after
   that it takes about 6 seconds.

   ```bash
   npm run db:local:up
   ```

2. Point `.env.local` at it. The password is the same for everyone, so the
   port is published on 127.0.0.1 only, and the proxy refuses any request a
   web page could send (anything carrying an `Origin` header). Without that,
   any site open in your browser could query it while it runs.

   ```
   DATABASE_URL="postgres://postgres:postgres@db.localtest.me:4444/postbox"
   DATABASE_ENV=development
   ```

3. Build the schema and put some data in it:

   ```bash
   npm run db:local:migrate
   npm run db:seed-dev
   ```

`npm run dev`, every `tsx db/*.ts` script and `npm run test:db` now run
against it. On 2 Dec 2026 the database suite passed here as it does in CI:
6 files, 53 tests, about 30 seconds.

| Command | What it does |
|---|---|
| `npm run db:local:up` | Starts Postgres and the proxy. Returns once a query has gone through the proxy and back |
| `npm run db:local:migrate` | Applies `db/migrations` to it. Refuses any other database |
| `npm run db:local:down` | Stops both containers. The data is kept |
| `npm run db:local:reset` | Deletes the data and starts again empty. Run `db:local:migrate` after it |

To go back to the Neon dev branch, put its connection string back in
`.env.local`.

**There is one of these per machine, not per checkout.** Every worktree uses
the same port and the same data, so `db:local:reset` in one worktree empties
it under a `test:db` running in another, and `db:local:down` stops it for all
of them.

### Use `db:local:migrate` here, not `db:migrate`

**`npm run db:migrate` against this URL exits 1 with no error message**,
"applying migrations..." still on the screen, the same silence as the
schema-only trap above. drizzle-kit connects over a WebSocket using its own
copy of the driver, which `db/index.ts` cannot configure, so it looks for
Neon's hosted endpoint and finds nothing. `db:push` fails the same way.

`db:local:migrate` runs the same drizzle-kit with the same
`drizzle.config.ts`, so the guard still runs, after a preload
(`db/local-proxy-preload.mts`) that points drizzle-kit's copy at the proxy.
`db:migrate` is left alone because the production and staging builds run it
(`scripts/vercel-build.mjs`).

### How it works

The app never speaks the Postgres wire protocol. It sends each query as an
HTTP request (`@neondatabase/serverless` with `drizzle-orm/neon-http`), so a
bare Postgres container would not answer it. `docker-compose.yml` runs two
containers:

- **`postgres`**: Postgres 17, with no port on your machine. For `psql`, use
  `docker compose exec postgres psql -U postgres postbox`.
- **`neon-proxy`**: Neon's own proxy, built from Neon's source, in front of
  that Postgres ([local-neon-http-proxy](https://github.com/TimoWilhelm/local-neon-http-proxy),
  the image Neon's [local development guide](https://neon.com/guides/local-development-with-neon)
  uses). The driver sends it the same request it sends to Neon. It keeps one
  small table of its own, `neon_control_plane.endpoints`, in the `postgres`
  database, not in `postbox`.

`db/local-proxy.ts` tells the driver where the proxy is. It changes the
driver's settings **only** when the connection string's host is exactly
`db.localtest.me`; for every other URL, production's included, it assigns
nothing. `tests/local-proxy.test.ts` holds it to that.

`db.localtest.me` is a label, not an address. The proxy reads it from the
connection string to find the database, but the driver is sent straight to
`127.0.0.1`. The name is public DNS for 127.0.0.1, but home routers with
DNS-rebinding protection refuse to resolve it (Jordan's did), so nothing
depends on looking it up.

Both images are pinned by digest. The proxy publishes no version tags, only a
moving `main`, so to update it, pull `main`, read the new digest
(`docker image inspect ghcr.io/timowilhelm/local-neon-http-proxy:main`) and
change it in `docker-compose.yml`.

### What it does not test that a Neon branch does

- **Hosted Neon.** The proxy image is a build of Neon's proxy from 27 March
  2026. Neon's hosted proxy, its TLS, its connection pooler and its compute
  (scale-to-zero, cold starts) are newer or absent here.
- **Production's Postgres version.** 17 was chosen without reading
  production's. Check the Neon project's settings before trusting a
  version-specific result.
- **Permissions.** The app connects as the superuser `postgres`, not as
  `neondb_owner`. A permission error that Neon would raise will not appear
  here.
- **Data.** Migrations run against empty tables. A migration that only fails
  when rows exist, such as a `NOT NULL` column with no default, passes here and
  fails on production. The dev branch, with seeded rows, catches more of these.

---

## When you genuinely need production

Reading a real row to diagnose something is legitimate. Do it per command, so
the decision is visible in your shell history rather than sitting permanently
in a file:

```bash
ALLOW_PRODUCTION_DB=1 npx tsx db/some-script.ts
```

Only `1` works — not `true`, not `yes`. It has to be typed deliberately.

**Never put `ALLOW_PRODUCTION_DB` in `.env.local`.** That converts a decision
into a default and puts you back exactly where this started.

---

## What is and isn't guarded

| Path | Guarded | How |
|---|---|---|
| `next dev`, any app query | ✅ | `db/index.ts` — the single chokepoint every query passes through |
| `npm run db:seed`, `db:seed-dev`, `db:bootstrap` | ✅ | They import `db/index.ts` |
| `npm run db:migrate`, `db:push`, `db:studio` | ✅ | `drizzle.config.ts` repeats the check — drizzle-kit doesn't import `db/index.ts` and connects on its own |
| `npm run db:local:migrate` | ✅ | The same `drizzle.config.ts` check, after a preload that refuses any database but the Docker one |
| `npm run db:generate` | — not guarded | It diffs schema files and writes SQL without ever opening a connection. Guarding it would be a false positive, and a false positive teaches you to type the production override for harmless commands until it stops meaning anything |
| Production on Vercel | ✅ allowed | `VERCEL_ENV=production` (or `VERCEL=1` alone); production is the correct database there |
| Staging (any non-production Vercel deployment) | ✅ only when declared | `VERCEL_ENV` is set but not `production`: `DATABASE_ENV` must be `staging` or `development`, or it is refused. `ALLOW_PRODUCTION_DB` does not apply on Vercel. Since 2 Dec 2026, when Preview stopped sharing production's `DATABASE_URL` |
| `psql`, the Neon SQL editor, a GUI client | ❌ | Nothing in this repo can guard a tool that doesn't run this code |

`db:push` is the sharp one. It diffs the schema and applies the difference
directly, which against production means dropping columns to match whatever
your working tree happens to say.

---

## Why declaration rather than detection

The guard could have tried to *recognise* the production URL — hostname
patterns, a `dev` substring, a branch id. That would be a guard that fails open
on exactly the case it exists for: a production URL that doesn't match the
pattern gets waved through, silently, and you'd never know the protection had
stopped working.

A developer stating which database they're pointing at can't fail that way. It
costs one line, once.

---

## Two things this does not solve

**Nothing guards a tool that doesn't run this code.** `psql`, the Neon SQL
editor and any GUI client connect with whatever string you paste into them. The
guard protects the repo, not your hands.

**There is still no staging.** A dev branch protects the database; it does not
give you a place to test a deploy before production sees it. That is a separate
task on the board.
