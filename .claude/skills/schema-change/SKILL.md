---
name: schema-change
description: The safe way to change the database in this repo. Covers editing db/schema.ts, generating and reading a Drizzle migration, keeping it additive while the old code is still serving, making every writer name a new field, keeping workspace scope, and testing it on the Neon dev branch with npm run test:db. Use it whenever a change adds or alters a table, column, index, constraint, enum or trigger, adds a field to a type that is written to the database, or touches db/migrations, even if the request only says "store X" or "remember Y".
---

# Change the schema safely

Production migrates itself. `vercel.json` runs
`npm run db:migrate && npm run build` on every Vercel build, so a migration
reaches the live database **before** the code that needs it, and the OLD code
keeps serving against the NEW schema while the build runs. Every rule below
follows from that.

## 1. Find every reader and writer first

- **Grep the snake_case table name** (`list_subscribers`) and the Drizzle
  export (`listSubscribers`) across `lib/`, `app/`, `db/` and `tests/`. Half
  the writes here are raw `db.execute(sql…)` CTEs, which a search for
  `insert(table)` never finds. One audit declared a working feature broken
  that way (AGENTS.md).
- Note every INSERT and UPDATE. Each one must handle the change.

## 2. Edit `db/schema.ts`, then generate

```bash
npm run db:generate -- --name short_description   # offline; writes db/migrations/NNNN_short_description.sql + meta
```

Read the SQL it wrote before anything else. Commit the `.sql`, the
`meta/NNNN_snapshot.json` and `meta/_journal.json` together.

**Drizzle cannot model everything.** Hand-write a trigger, a backfill or a
conditional constraint into the generated file, and pin it with a test that
reads the migration (as `tests/consent-backstop.test.ts` and
`tests/email-looks.test.ts` do).

## 3. Keep it additive

The old code runs against this schema for the length of a build:

- **A new column** must be nullable or have a default.
- **A new constraint** must already be satisfied by every current writer and
  every existing row.
- **A rename or drop** takes two deploys. First ship code that stops using the
  old thing, then the migration that removes it.
- **Moving rows to a new value** (as `0038_five_looks` did) means the OLD
  code reads the new value while the build runs. So the code that is live
  now must already tolerate it. 0038 was safe because the old renderer fell
  back on keys it did not know. If the live code would break, ship code that
  accepts the new value first, and the migration after it.

## 4. Make every writer name the new field

A type cannot catch a writer that forgot an optional field: every ignorant
call is still valid. `createCampaign` dropped two fields on first save this
way (AGENTS.md, "A new field reaches the database only where somebody listed
it").

- Build the column list from a function typed
  `satisfies Record<keyof Input, unknown>`, as `draftColumns()` in
  `lib/campaign-send.ts` does. A new field then fails to compile until it is
  written.
- Where a signature must stay permissive, guard the call sites with a test
  that reads them (`tests/render-campaign-callers.test.ts`).

## 5. Tenancy and atomicity

- **Every statement keyed on a row id also carries `workspace_id`** inside the
  same SQL. A new table with no `workspace_id` of its own goes in the list in
  `tests/tenancy-invariants.test.ts`.
- **neon-http has no interactive transactions.** Anything that must happen
  together is one statement with data-modifying CTEs.
- **A table nothing references fails `tests/unused-tables.test.ts`.**

## 6. Apply and test on the dev branch, never production

1. Point `.env.local` at the Neon **dev** branch with
   `DATABASE_ENV=development` (docs/DEV-DATABASE.md). `db/guard.ts` refuses
   anything undeclared.
2. Run `npm run db:migrate`.
   - **It exits 1 with no message** when the branch's migration history does
     not match. DEV-DATABASE.md has the fix.
3. Write a real-SQL test in `tests/db/`, using `throwawayWorkspace()` from
   `tests/db/throwaway-workspace.ts`, and `remove()` it in `afterAll`. Run it
   with `npm run test:db`.
4. Run `npm run check` after the last edit.

**Never run `db:push` against production.** Production gets the migration from
the Vercel build, and from nowhere else.

**Pushing the branch starts a Vercel preview build, which also runs
`db:migrate`.** Until it is confirmed which database Preview uses, treat a
pushed migration as applied to production. That is one more reason it must be
additive.

## 7. The PR

Give the PR a **Deploy notes** section with:

- the migration's name;
- why it is safe while the old code serves;
- any order it must ship in;
- any env var to set first.

If something must be applied by hand, say so in DEPLOYMENT.md or
HUMAN_ACTIONS.md as well.
