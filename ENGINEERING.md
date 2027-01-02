# Engineering at Postbox

How every change here is planned, built, checked, reviewed and merged, and
what the code must look like when it lands. Read it before any change,
review, PR or merge.

This file is the entry point. Two older files hold the detail it summarises:
**AGENTS.md** (rules each learned from an incident) and **STYLE-GUIDE.md**
(the design system). Where a rule here points at them, the longer text there
is the rule. If two of the three disagree, stop and say so, and fix the stale
one in the same PR. AGENTS.md wins over STYLE-GUIDE.md, as both already say.

## 1. Project at a glance

A multi-tenant support inbox and newsletter for small businesses, live at
`postbox.help` (README.md explains the product).

**Stack:** Next.js 16 (App Router, Turbopack), React 19, TypeScript (strict),
Neon Postgres via Drizzle ORM, Clerk, Resend, Stripe, Sentry, Vercel (`lhr1`),
GitHub Actions.

- **Next 16 is not the Next.js in your training data.** Read
  `node_modules/next/dist/docs/` before writing Next code. Middleware is
  `proxy.ts`.
- **The driver is neon-http, with no interactive transactions.** Anything
  atomic is ONE statement, using CTEs.

| Path | What lives there |
| --- | --- |
| `app/(dashboard)/` | Signed-in screens: `page.tsx`, `loading.tsx`, `actions.ts`, `queries.ts` per feature |
| `app/(admin)/` | The operator console |
| `app/(legal)/`, `app/<name>/` | Public pages |
| `app/api/` | Route handlers. `/api/(.*)` is public in `proxy.ts`, so **every route authenticates itself** |
| `components/` | Shared UI: `mail/`, `marketing/`, `newsletter/`, `skeletons/` |
| `lib/` | Domain logic, kebab-case, one concern per file. Pure rules (`outbound-gate.ts`) apart from DB writers (`outbound-gate-store.ts`) |
| `db/` | `schema.ts`, `migrations/`, `guard.ts` (refuses an undeclared database), seed scripts |
| `tests/` | Flat `<thing>.test.ts(x)`; real SQL in `tests/db/`; stubs in `tests/stubs/`; browser probes in `audit-probes.js` |
| `scripts/` | Tooling: `check.mjs`, `generate-icons.mjs`, and `vercel-build.mjs`, which every Vercel build runs |
| `.claude/` | Project skills, the `researcher` and `reviewer` agents, and a hook that blocks shell-authored code |

The `project-structure` skill says where a new file goes. Imports point one
way: `app/` → `components/` → `lib/` → `db/`, stylesheets included
(`tests/import-direction.test.ts`).

### Commands

| Do | Run |
| --- | --- |
| Install | `npm ci` with **npm 11** and **Node 24** (`.nvmrc`, which CI reads; Vercel's Node setting is in its dashboard and must match). If `npm -v` says 10: `npx npm@11 ci` |
| Run locally | `npm run dev`. Needs `.env.local` on the Neon **dev** branch with `DATABASE_ENV=development` (docs/DEV-DATABASE.md) |
| **Check everything** | `npm run check`: typecheck, lint (zero warnings), unit tests, production build. Exactly what CI runs |
| One step | `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` |
| One test | `npx vitest run tests/onboarding.test.ts`, plus `-t "name"` for one case |
| Real-SQL tests | `npm run test:db` (a declared development database only; `tests/db/setup.ts` refuses anything else) |
| Schema change | Edit `db/schema.ts`, `npm run db:generate`, `npm run db:migrate` on dev (`schema-change` skill) |
| Fake data on dev | `npm run db:seed-dev` |
| Disposable local database | `npm run db:local:up` (Postgres in Docker behind Neon's local proxy), then `db:local:migrate` (not `db:migrate`), `db:local:reset`, `db:local:down`. One per machine, shared by every worktree (docs/DEV-DATABASE.md) |

`check` builds with the same throwaway env values CI uses, so it needs no
`.env.local`. Those values win over `.env.local`, so run `npm run build`
again before `npm start`. `test:db` is not in `check`: it needs Neon, and CI
runs it as its own job.

### Branches and where they deploy

| Branch | On push |
| --- | --- |
| `main` | Vercel deploys **production** on the production database, migrating it first. **Vercel does not wait for CI**: a red commit on main is live |
| `staging` | A Vercel **preview** on the Neon `staging` database (fake data, branched from dev), migrating it first, plus CI. The integrated test environment (DEPLOYMENT.md, "Staging") |
| any other branch | **No Vercel deploy** (`git.deploymentEnabled` in `vercel.json`). CI on its PR |

**Only production and staging migrate.** `vercel.json` runs
`scripts/vercel-build.mjs`: `npm run db:migrate` then `npm run build` for a
production build and for the `staging` branch's preview, `npm run build`
alone for anything else. A failed migration fails the deploy. Migrations
apply **before** the new code serves, so they must be additive: on staging
when the PR merges into it, on production at the release. A non-production
Vercel deployment must declare `DATABASE_ENV=staging` or `development`, or
`db/guard.ts` refuses to connect. Until 2 Dec 2026 every pushed branch
migrated production.

**A branch cut before that still deploys and migrates when pushed.** Vercel
reads `vercel.json` and `db/guard.ts` from the commit it builds, so a branch
without this change carries the old build command: its preview runs its
migrations against the staging database. Merge `origin/staging` into it
before pushing it.

- **CI** is `.github/workflows/ci.yml`, on every PR whatever its base, and
  every push to `main` or `staging`.
  - `test-and-build` runs `npm run check`. It is the **required** check;
    never rename it, because branch protection names it.
  - `db-tests` runs the real-SQL suite on a throwaway Neon branch.
- **Scheduled jobs** curl the cron routes: `campaign-sweep.yml` and
  `auto-reply-sweep.yml` (hourly, on the same tick so one database wake serves
  both), `health-check.yml` (daily). `tests/cron-monitor.test.ts` pins each to
  a Sentry monitor. **Never write a cron expression inside a block comment**
  (AGENTS.md).

## 2. Workflow for every change

### Before

1. Read this file, then the code you will touch **and its callers**. For the
   database, grep the **table name** (`list_subscribers`), not the call
   (`insert(lists)`): half the writes are raw `sql` templates (AGENTS.md).
2. Run `reuse-first` before writing any helper, query or component, and
   `project-structure` before creating a file.
3. Plan anything non-trivial: what changes, which files, which tests, what
   could break. The `researcher` agent writes the brief on unfamiliar ground.
4. Read STYLE-GUIDE.md before touching a `.css` file or a screen.

### During

- **Small, focused commits**, one reason each, following the nearest existing
  feature. No drive-by edits.
- **Write anything containing a backslash with the file-editing tools**:
  every regex, `\n` and escaped quote. Never `node -e`, `sed -i` or a
  heredoc; `.claude/hooks/no-shell-authored-code.js` blocks the common forms.
- **Never a backtick inside a tagged `sql` template**, and never a cron
  expression in a block comment.
- **A new field that crosses into the database must reach every writer.**
  Make each writer fail to compile without it
  (`satisfies Record<keyof T, unknown>`, as `draftColumns()` in
  `lib/campaign-send.ts` does).

### Self-check loop (after every step)

Re-read your own diff as a hostile reviewer, and answer these:

- **What breaks?** Who else calls this? Did the type stay the same while the
  meaning changed?
- **Which edge cases did I miss?** A brand-new workspace (no tickets; no
  list until the first signup). Loading (`loading.tsx`) and errors
  (`LiveRegion`, tied to the field). Long text (a 60-character name, an
  address with no display name). A slow network (busy control
  `aria-disabled`). 320 and 375px, ≤1024px (burger) and 1280px, in **light
  and dark**. Signed out; no workspace (`/no-access`); an operator
  impersonating (the pill is fixed top right, under drawers and sheets, and has
  covered real controls). A Starter plan (no newsletter steps), and a trial.
- **What did I assume without checking?** Prove it with a test, a grep or a
  browser, or write it down as unverified.

Fix what you find, then run the loop again.

### Verify

1. Run `npm run check` **after your final edit**. A green run from three
   edits ago proves nothing.
2. For UI, run the `verify-ui` skill: render harness, probes at 375 and 1280
   in both themes, then the feature used for real in a browser.
3. For a bug fix, add a regression test, **revert the fix and watch it go
   red**, then restore. A test that cannot fail is worse than none.

### Done means

Checks green, the behaviour seen working in a browser, §6 accessibility
checks done, and docs or skills updated where behaviour changed. Anything not
done is stated in the PR. The checklist is §11.

## 3. Pull requests and merging

### The flow (since 2 Dec 2026)

1. **Branch from `origin/staging`** as `claude/<slug>` (agent work),
   `t3/<slug>` (T3 worktrees) or `chore/<slug>` (tooling and docs).
2. **PR into `staging`, squash-merged.** Staging then deploys a Vercel
   preview on the staging database, migrating it first. Test the change
   there, alongside everything else merged since the last release.
3. **When Jordan is happy, ONE release PR from `staging` into `main`,**
   merged with a **merge commit, not a squash**. Main then holds the same
   commits as staging, so the next release PR shows only what is new.
   Squashed, main would get a commit staging never has, and every later
   release PR would carry the earlier changes again. Each merge into main is
   a production deploy plus about ten minutes of CI, which is why releases
   are batched.
4. **The release PR gets two independent reviews before it merges**: two
   reviewers who did not write the changes, each given only
   `git diff origin/main...origin/staging` and neither shown the other's
   findings (the `reviewer` agent plus `code-review` or
   `pr-review-toolkit:review-pr`; add `security-review` when the release
   touches auth, input or data).

Nothing else goes into `main`. If a fix ever has to, merge `main` back into
`staging` straight after, so the next release PR stays clean.

**Branch protection** (GitHub settings, not this repo):

| | `main` | `staging` |
| --- | --- | --- |
| Pull request required | yes, 0 approvals | yes, 0 approvals |
| Required checks | `test-and-build` and `db-tests` | `test-and-build` |
| Enforced for admins | yes | no |
| Conversations must be resolved | yes | no |
| Force-push, deletion | blocked | blocked |
| Must be up to date before merging | no | no |

"Automatically delete head branches" is on. `staging` survives being the
head of the release PR because its protection blocks deletion; never lift
that while auto-delete is on.

- **Never commit to `main` or `staging`.** Main deploys straight to
  production; staging is what every other change is tested against.
- **Check the PR's base.** It is `staging`, unless this is the release PR.
  GitHub offers `main`, the default branch, so pass `--base staging`. A
  worktree can also start from a stale branch, and the PR's base then
  defaults to it (PR 44 opened against an already-merged branch).
- **Commit subjects**: sentence case, no `feat:` prefix, no trailing period,
  about 70 characters at most, saying what changed for the user ("Tablets get
  the burger menu"). The body says why. Agent commits end with their
  `Co-Authored-By` trailer.
- **The PR description** follows `.github/pull_request_template.md`: what and
  why, deploy notes (migrations, env, order), checks (what ran, which guards
  were broken on purpose, screenshots, accessibility), and what was **not**
  checked.

**Before opening:**

1. Merge `origin/staging` into the branch if it has moved, then run
   `npm run check`.
2. Get the `reviewer` agent's independent pass on `git fetch origin` then
   `git diff origin/staging...HEAD`. Never use a bare `staging` or `main`:
   in a worktree the local copy can be weeks old, and the diff then includes
   merged PRs. Give the reviewer the diff, not your reasoning.
3. Wide change: add `pr-review-toolkit:review-pr` or `code-review`.
4. Auth, input or data: add `security-review`.

**Merging.** Agents merge only when somebody asked for the merge, and only
when `test-and-build` **and** `db-tests` are green on the current head, every
review comment (CodeRabbit, reviewer agent, people) is resolved or answered,
and the branch contains current `staging` (protection does not enforce
that, and on staging only `test-and-build` is required, so check `db-tests`
yourself). **Squash-merge** into staging, which gives a ` (#NN)` subject.
The release PR into main is a **merge commit**, after its two reviews.

**Dependabot's PRs into staging** skip `db-tests` (since 3 Dec 2026): a run
Dependabot triggers gets no Actions secrets, so the job could only fail, and
the Neon key is not given to Dependabot. Merge on `test-and-build`; `db-tests`
runs on the push to staging that the merge makes, and is checked there like
any other "after a merge" step. That only works if a **person** merges: never
comment `@dependabot merge`. Then the push is Dependabot's too, it gets no
secrets either, and `db-tests` fails on staging.

**After a merge into staging:** CI on `staging` is green (it runs on every
push there, and catches two PRs that were green apart and red together);
the staging preview for the merge commit is Ready, with any migration
applied in its build log; the change is used once on the staging URL.

**After the release deploys:** the Vercel production deployment for the
merge commit is Ready and CI on `main` is green; a migration shows as
applied in the build log; the changed features are used once on
postbox.help, at phone width too; Sentry shows no new issues since the
deploy (search it if you have Sentry access; otherwise say in the hand-back
that someone should look); a cron change has its monitor checked.

## 4. Code standards (as practised here)

- **Server components by default.** `"use client"` goes on interactive leaves
  only. No state library and no context: local `useState`, and
  `router.refresh()` after an action.
- **Reads:** the page calls `resolveViewer()`, then a `queries.ts` function
  with `workspace.id` first. `cache()` dedupes repeats within a request;
  independent reads share one `Promise.all` (each neon-http statement is a
  round trip).
- **Writes:** a server action in `actions.ts` for `<form action>`, or an
  `app/api/**/route.ts` for a client `fetch`.
- **Thin handlers**, in this order: authenticate (`auth()`, a signature, or
  `authorizeCronRequest`), parse, resolve the workspace, call `lib/`, answer
  with `json()` from `lib/http.ts`. The model is
  `app/api/tickets/[id]/status/route.ts`.
- **Tenancy is enforced at the call site, inside the statement.** Anything
  keyed on a ticket, contact, subscriber or campaign id also carries
  `workspace_id = ${workspaceId}` in the same SQL. A test guards only part of
  this: `tests/tenancy-invariants.test.ts` checks raw SQL on the six tables
  with no `workspace_id` column of their own. Everything else is the
  reviewer's to catch.
- **Hand-written validation at the boundary**, no zod. A parser takes
  `unknown` and returns `{ ok: true, value } | { ok: false, error }`. Ids go
  through `parseId` (`lib/ids.ts`). Strings are trimmed and length-capped.
- **Errors.** Expected: a returned value (`NoteResult`), logged as
  `console.error("[area] …")`. In production that line also reaches Sentry,
  scrubbed (`lib/sentry-console.ts`, since 3 Dec 2026), so a frequent
  expected refusal (a rate limit, a bad public key) goes at `console.warn`
  instead. Log an error or rethrow it, never both, or `onRequestError`
  loses it (`tests/console-calls.test.ts`). Unexpected: thrown to
  `app/error.tsx`, which reports to Sentry. Must-act alerts:
  `Sentry.captureMessage` with a fixed fingerprint
  (`lib/outbound-gate-store.ts`).
- **Types.** Strict; no `any`, `@ts-ignore` or `@ts-expect-error`.
  `satisfies` where a new field must break the build until handled. Fixtures
  use `satisfies T`, never `as never` or `as unknown as T`.
- **Naming.** `lib/` files and hooks are kebab-case
  (`lib/use-inbox-live.ts`); components are PascalCase.
- **Comments say why**, with dated decisions in `── HEADING ──` blocks. A
  comment must never close its container.
- **No dead code.** Delete rather than comment out; no unowned TODO.
- **No secrets in code** (§8).
- **Styling:** tokens and rem. Every text button is `<Button>` or
  `<ButtonLink>` from `components/Button.tsx`: primary, secondary or tertiary
  (`tests/button-component.test.tsx`). The rest is STYLE-GUIDE.md.

## 5. Semantic HTML (no div soup)

- **Landmarks.** The skip link comes first and targets `#main`
  (`tests/skip-link.test.ts`). One `main` per page; `header`, `nav`, `aside`
  and `footer` for what they are.
- **Headings.** Exactly **one `h1` per page, phone included**, where panes
  hide. A page whose top is a control gets a visually hidden `.pbm-sr` h1.
  Never skip a level.
- **Buttons do things, links go places.** Navigation is a
  `<Link prefetch={false}>` (`tests/link-prefetch.test.ts`), never a button
  calling `router.push`. An action is a `<button type="button">`.
- **Never a click handler on a `div` or `span`.** Five `jsx-a11y` keyboard
  rules are errors in `eslint.config.mjs`, and nothing disables them (since
  3 Dec 2026). Never disable one without a written justification beside it.
  A click handler that only has to close something (a scrim, a drawer) goes
  on `document` while it is open, not as an `onClick` prop: React gives every
  element with one a no-op `onclick`, and Chrome then announces it to screen
  readers as "clickable" (`components/Modal.tsx`, `MailNavShell.tsx`).
- **Lists and tables.** A list is a `ul`/`ol`, with `role="list"` when it has
  `list-style: none` (WebKit drops the semantics). Tabular data is a `table`
  with `th`.
- **Forms.** Every input has a **visible** `<label>` (a placeholder is not
  one). Radio and checkbox groups go in a `fieldset` with a `legend`. Errors
  are tied to their field with `aria-invalid` and `aria-describedby`
  (`useFieldError` in `app/(dashboard)/settings/SettingRow.tsx`).
- **Dialogs** use `components/Modal.tsx`, a native `<dialog>`. Other overlays
  use `firstFocusable` and `inertOutside` from `lib/modal-focus.ts`.

## 6. Accessibility

WCAG 2.2 AA is the minimum. **Postbox is held to AAA** (STYLE-GUIDE.md §1,
Jordan's call), so the numbers below are AAA's.

- **Keyboard.** Everything works with Tab, Shift+Tab, Enter, Space, Escape
  and arrows, in visual order, with no trap. The focus ring (`--focus-ring`,
  `tests/focus-ring-coverage.test.ts`) is always visible; never remove an
  outline without a replacement. Dialogs keep focus inside, close on Escape
  and return focus. Nothing works by hover or gesture alone: a swipe has
  buttons beside it (2.5.7).
- **Screen readers.** Every control has a name, and a repeated one is named
  for its target ("Do it: Add your postal address", 2.4.9). SVG icons are
  `aria-hidden`; decorative images `alt=""`. Every result and refusal goes
  through `components/LiveRegion.tsx`, mounted before it has anything to say
  (a `role="status"` that mounts with its text is often never announced). A
  busy control is `aria-disabled`, keeping the focus that pressed it. ARIA
  only where native HTML cannot do the job.
- **Visual.** Text **7:1**, large text **4.5:1**, icons, borders and focus
  rings **3:1** (`tests/contrast-tokens.test.ts`). Never colour alone. Font
  sizes in rem (`tests/type-scale.test.ts`); 200% zoom and 320px with no
  sideways scroll. Targets **44×44px** (`--tap-min`), hit areas grown by a
  square pseudo-element; only an inline link in a sentence is exempt.
  Reading width ≤ 46ch (`tests/reading-width.test.ts`). Reduced motion is one
  blanket rule at the end of `app/globals.css`; never pass
  `behavior: "smooth"` from JS, which bypasses it.
- **Testing: automated checks are the floor, not proof.** Lint and the guard
  tests run in `npm run check`. The rendered-page probes (`__contrast("AAA")`,
  `__targets(44)`, `__overflow()`, `__names()`, `__headings()`,
  `__structure()`, `__links()`, `__textBlocks()`) run through `verify-ui`,
  after `__selftest()`, on the real page (a skeleton passes every probe).
  Agents also do a keyboard sweep (Tab through the changed screen and
  operate every control) and read the accessibility tree
  (`agent-browser snapshot`).

**Before a release, a person runs these on the changed screens:**

- **VoiceOver, macOS (Safari):** (1) Cmd+F5. (2) VO+U: Headings shows one
  h1, Landmarks shows main and nav. (3) Tab through: each control says a name
  and a role. (4) An action's result is spoken without moving focus. (5) A
  refused form speaks the error and focuses the field. (6) Escape closes a
  dialog and focus returns to the opener.
- **VoiceOver, iOS (Safari):** (1) Swipe right through the screen: nothing
  skipped or read twice. (2) Double-tap every control, including the setup
  strip's arrows and the sheet grip. (3) The rotor's Headings works. (4) Every
  sheet and drawer closes without a gesture.
- **NVDA, Windows (Firefox or Chrome):** (1) Ctrl+Alt+N. (2) H and Shift+H
  walk headings; D walks landmarks. (3) Tab reads every form label. (4) Enter
  activates links, Space activates buttons. (5) Results and errors are
  announced. (6) Dialogs trap focus; Escape closes them.

## 7. Testing

**What must be tested**

- Every rule in `lib/`: pure, with inputs and outputs.
- Every bug fix: a regression test that fails without the fix.
- Every new route: an entry in its render harness
  (`tests/*-views-render.test.tsx`), and a `loading.tsx` if it waits
  (`tests/skeletons.test.tsx`). A prerendered public page gets none and goes
  in `STATIC_ROUTES` instead (STYLE-GUIDE.md §6).
- Client behaviour: happy-dom, with the `// @vitest-environment happy-dom`
  docblock on line 1 and `@testing-library/react`
  (`tests/onboarding-next.test.tsx`).
- SQL behaviour: `tests/db/` with `throwawayWorkspace`. A new table with no
  `workspace_id` of its own joins the list in `tests/tenancy-invariants.test.ts`.

**Rules (AGENTS.md has why):** never `if (!x) return` in a test; assert on
the value. A guard that scans files asserts its discovery found something,
and scans `.css` and `.tsx` when the pattern can live in either. Break what a
new test guards and watch it go red. `satisfies` on every fixture and mocked
return value (a bare `vi.fn().mockResolvedValue` accepts anything). A CSS
edit that moved blocks goes through the parser (`tests/css-parses`).

**Enough** means the new behaviour has a test that would fail if it broke,
the applicable §2 edge cases are covered or written down, and `npm run check`
is green after the final edit. Nothing measures coverage yet (a known gap).

**A UI change in a browser:** run `verify-ui` (renders with no login, runs
the probes), then use the change on the dev server, and on the staging URL
once it has merged into `staging` (feature branches get no Vercel preview).

## 8. Security and privacy

- **Secrets only in env** (`.env.local` locally, Vercel env in production).
  `.env.example` lists the names. Never commit or print a value. A secret is
  read from `process.env` where it is used, and the code refuses to work
  without it (`app/api/webhooks/stripe/route.ts`,
  `app/api/cron/campaigns/route.ts`). Non-secret settings
  with defaults go through `lib/config.ts` (`server-only`). `NEXT_PUBLIC_` is
  only for values safe in a browser.
- **Every `route.ts` authenticates before any work** (`proxy.ts` leaves `/api`
  public): `auth()` or `resolveViewer`; for webhooks `verifySvixSignature`
  (`lib/svix.ts`) or Stripe's `constructEvent` on the raw body; for cron
  `authorizeCronRequest`.
  `tests/api-route-auth.test.ts` checks `app/api`; exceptions go in its `PUBLIC`.
- **Public endpoints** use `rateLimitDurable`, `readFields`, and
  `recordInvalidKey` for bad keys.
- **Escape output.** HTML strings only from `lib/newsletter.ts`,
  `lib/email.ts` and `lib/form-response-pages.ts`, via `escapeHtml`. `JsonLd`
  is the one `dangerouslySetInnerHTML`. Previews are `sandbox=""` iframes.
  URLs go through `safeImageUrl` or `formReturnUrl`.
- **Laptops never touch production data.** `db/guard.ts` refuses an
  undeclared database. Only when Jordan asks for a production read, it takes
  `ALLOW_PRODUCTION_DB=1` on that one command (docs/DEV-DATABASE.md).
- **Never log personal data** (emails, bodies, names). Sentry collects no PII
  (`lib/sentry-data-collection.ts`) and scrubs events (`lib/sentry-scrub.ts`).
- **Operator acts inside a client's workspace** are recorded in
  `admin_actions`; impersonation needs an audit row
  (`tests/impersonation-invariants.test.ts`).
- **Dependencies:** run releases one to three months old, never the newest:
  Dependabot (`.github/dependabot.yml`) waits 30 days before proposing one, and
  a hand-made bump installs with `--before` a month back so what it pulls in
  has settled too. `npm audit --omit=dev` before a release. Add a dependency
  only when nothing in `lib/` or the platform does the job, and say why in
  the PR. Three are held back on purpose, each with its reason and its way
  out in that file: `@types/node` stays on the Node major the code runs on,
  TypeScript stays below 6.1 until typescript-eslint and two guard tests can
  take it, and ESLint stays on 9 until the plugins eslint-config-next uses
  accept 10. `package.json`'s ranges hold the last two for npm as well;
  `tests/dependency-holds.test.ts` keeps each pair in step.

## 9. Performance

Vercel paused postbox.help on 24 Nov 2026 when CPU ran out. These rules come
from that.

- **Every `<Link>` is `prefetch={false}`.** Each visible link was a server
  render.
- **No `setInterval` + `router.refresh()`.** Live screens use `useInboxLive`
  (`lib/use-inbox-live.ts`), which refreshes only on change and stops when
  idle.
- **Static public pages stay static**: no `loading.tsx` above them, and listed
  in `STATIC_ROUTES` in `tests/skeletons.test.tsx`. `proxy.ts` skips the
  marketing pages.
- **One round trip where possible**: `Promise.all` for independent reads,
  `cache()` for repeats, one CTE over several writes.
- **Client JS only for interactive leaves.** When a client component grows,
  check the route table `npm run build` prints.
- **Images**: the app UI has two, the logo in Settings (`LogoRow.tsx`) and the
  pictures on a conversation (`MessageFiles.tsx`), both through `next/image`. A
  new one needs explicit dimensions or `next/image`.

No numeric bundle budget is enforced yet; that is a known gap.

## 10. Skills and agents map

If a skill is not in your session, say so and follow its steps by hand.

| Doing | Use |
| --- | --- |
| Starting any non-trivial task | `researcher` agent (read-only brief) |
| Writing a helper, query or component | `reuse-first` skill |
| Creating any file | `project-structure` skill |
| Schema, migration, or a field that reaches the DB | `schema-change` skill; `neon:neon-postgres` for Neon specifics |
| Any UI change, before calling it done | `verify-ui` skill (`agent-browser` drives the browser) |
| Designing a screen | `frontend-design:frontend-design`. Tokens, rem, 44px and AAA from STYLE-GUIDE.md override it |
| An accessibility pass | `accessibility` or `accessibility-review` as a second opinion. Their bar is AA; ours is AAA |
| Seeing the app run | `run` skill or `npm run dev` |
| Before opening or merging a PR | `reviewer` agent; wide changes add `pr-review-toolkit:review-pr` or `code-review` |
| Auth, input, webhooks or data | `security-review`; `owasp-security` or `secure-code-review` to go deeper |
| After a feature works | `simplify`. Keep the dated "why" comments: they are deliberate |
| Reshaping a module's interface | `codebase-design` |

**Use 2–4 parallel subagents** when the work splits into independent parts: a
wide audit (tooling / UI / security / docs), a change across unrelated areas,
or independent reviews of one diff. Never split one tightly coupled change.

Brief each one with:

- the goal, and what is already ruled out;
- the exact paths to read;
- whether it is read-only, and where scratch output goes (the scratchpad,
  or a gitignored `public/_*` folder that it deletes afterwards);
- "findings with file:line, ranked";
- "say what you could not verify".

Merge the results yourself, and spot-check any claim before repeating it.

## 11. Definition of done

The same list is in `.github/pull_request_template.md`.

- [ ] `npm run check` is green after the final edit.
- [ ] `test-and-build` and `db-tests` are green on the PR's head (a
      Dependabot PR into staging skips `db-tests`: §3), and the branch
      contains its current base (`staging`, or `main` for a release).
- [ ] New behaviour has tests. Each new guard or regression test was seen
      failing with the fix reverted.
- [ ] UI: `verify-ui` was run in light and dark at 375 and 1280. Probes are
      clean or the exemptions are named. Screenshots are in the PR.
- [ ] UI: keyboard sweep done, results announced via `LiveRegion`, one h1.
- [ ] The feature was used once in a browser (dev, staging or live).
- [ ] A schema change is additive and safe while the old code still serves.
      Deploy notes are in the PR.
- [ ] No secrets, no personal data in logs, and every new route
      authenticates.
- [ ] Docs, skills (`reuse-first` rows) and product shots are updated where
      the behaviour changed.
- [ ] The PR says what was **not** checked.
