<!--
  The base is `staging`, unless this is the release PR from staging into main.

  ENGINEERING.md section 3 says how a PR here is written; section 11 is the
  checklist below. Delete a section that does not apply rather than leaving
  it empty, and never tick a box you did not do: say so under "Not checked".
-->

## What and why

<!-- One paragraph: what changed for the person using Postbox, and why now. -->

## Deploy notes

<!--
  Migrations (additive? safe while the old code still serves?), env vars to
  set in Vercel BEFORE merge, the order things must ship in. Delete if none.
-->

## Checks

<!--
  What ran and what it found. Name the guards you broke on purpose to see
  them fail. For UI: screenshots at 375 and 1280, light and dark, and which
  verify-ui probes ran.
-->

## Not checked

<!-- What you could not verify, and why. "Nothing" is a claim; make it carefully. -->

## Definition of done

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
