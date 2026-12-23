---
name: verify-ui
description: How to prove a UI change in this repo works and meets the AAA bar before calling it done. Renders the view with no login through the tests/*-views-render harnesses, runs the browser probes from tests/audit-probes.js (contrast, targets, overflow, names, headings) at 375 and 1280 in light and dark with agent-browser, then uses the feature for real. Use it after ANY change to a .tsx screen, a component, or a .css file, before saying a UI change is finished, before a screenshot for a PR, and whenever someone asks to check, QA, audit or look at a screen, even if they never say "verify".
---

# Verify a UI change

Almost every screen here is behind Clerk and needs a workspace with data, so
for months nobody could look at them, and layout bugs lived there. The render
harnesses fix that: each one renders real components from typed fixtures and
can write a standalone page per view, dressed in the real stylesheets and
carrying the probes. AGENTS.md ("Every screen can be rendered without a
login") has the full history. This is the ordered procedure.

## 1. Find the harness that renders your view

| Harness | Env var | Covers |
| --- | --- | --- |
| `tests/mail-views-render.test.tsx` | `MAIL_HARNESS_OUT` | inbox, conversation, contact rail, onboarding, the phone setup strip, report-a-bug |
| `tests/dashboard-views-render.test.tsx` | `DASHBOARD_HARNESS_OUT` | MailNav, /search, billing, team, forms, access log, /getting-started and other signed-in pages |
| `tests/settings-views-render.test.tsx` | `SETTINGS_HARNESS_OUT` | themes, sender, brand, auto-reply, install |
| `tests/newsletter-views-render.test.tsx` | `NEWSLETTER_HARNESS_OUT` | the composer |
| `tests/subscribers-views-render.test.tsx` | `SUBSCRIBERS_HARNESS_OUT` | the people list |
| `tests/public-views-render.test.tsx` | `PUBLIC_HARNESS_OUT` | home, pricing, contact, legal, /no-access, 404, subscribe/unsubscribe |
| `tests/admin-sections-render.test.tsx` | `ADMIN_HARNESS_OUT` | the operator console panes |

Grep the component's name in `tests/*-views-render.test.tsx` to be sure. **If
no harness renders it, add a fixture first.** Check the harnesses against
`find app -name page.tsx`, not against themselves. Fixtures use `satisfies T`,
never a cast: a wrong fixture renders a page with no text, which every probe
passes.

## 2. Write the pages somewhere disposable

```bash
MAIL_HARNESS_OUT="<scratch dir>/mh" npx vitest run tests/mail-views-render
```

Use your scratchpad (or `public/_mh` etc., which are gitignored; delete them
when you are done). Each page loads its stylesheets relatively, so it opens
straight from `file://` with no dev server. On Windows Git Bash, `pwd -W`
gives the `C:/…` form a file URL needs.

## 3. Probe each page: 375 and 1280, light and dark

```bash
agent-browser set viewport 375 812
agent-browser open "file:///C:/…/mh/inbox.html?theme=light"
agent-browser eval '(() => JSON.stringify({ self: __selftest(), overflow: __overflow(), targets: __targets(44), contrast: __contrast("AAA") }))()'
agent-browser screenshot "<scratch dir>/inbox-light-375.png"
```

Then repeat with `?theme=dark`, and with `agent-browser set viewport 1280 900`.

- **Always pass `?theme=` by name.** A page with no theme renders in whatever
  the browser pane prefers (dark, here), and an hour once went into tuning
  the wrong palette.
- **Run `__selftest()` first.** Trust a clean result only when every self-test
  fired. Probes have been found that could not report anything.
- **At 44px read `failing`, `exemptButSmall` and `unreachable`.** AAA has no
  spacing exception, so both lists are failures; and a control counted
  unreachable was never measured, so on a screen with nothing hidden it
  should be 0. Only `inline` (a link in a sentence) is exempt.
- **Wrap each eval in an IIFE.** Successive evals share one page, and a second
  top-level `const` throws.
- Also run `__minText()` (nothing under 12px), `__names()`, `__headings()`
  (one h1), `__structure()`, `__links()`, `__textBlocks()`, `__textSpacing()` and `__textZoom()` on the
  views you changed.
- **Never call `__audit()` in a driven pane.** It waits on
  `requestAnimationFrame`, which does not fire in a hidden document, and
  hangs. `__focusVisible()` refuses to answer there for the same reason. The
  focus ring is guarded from the stylesheet instead.
- To sweep many pages in one go, copy `tests/audit-runner.html` to
  `public/_runner/index.html` on a running dev server and call
  `await __runAll(urls, 375)`. It needs same-origin iframes, so it does not
  work over `file://`.

## 4. Read the results honestly

- **A skeleton passes every check.** Make sure the page had text and controls
  (`__ready()` says what it waited for). "Could not measure" is not "clean".
- **On a live public page, scroll to the end before probing**, or emulate
  reduced motion. Blocks below the window wait at opacity 0
  (`ScrollReveal.tsx`), and `__contrast` skips text that faint. The harness
  pages run no script, so nothing waits there.
- **Known exemptions, which are not failures:**
  - a disabled control (contrast `exempt`);
  - an inline link in a sentence (`__targets` reports it as `inline`);
  - the client-chosen brand colour sample on /settings;
  - a closed off-canvas drawer.
- **A probe that seems wrong is a bug in the probe.** Say so and fix the probe
  with a self-test case. Never work around a product defect inside a probe.

## 5. Use it for real

The harness cannot run a gesture, a drag, or a hit test against a fixed
element painted over it (the impersonation pill once covered Save draft).

1. Open the dev server (`npm run dev`, which needs `.env.local` on the dev
   branch or the Docker database). Feature branches get no Vercel preview;
   once the PR merges into `staging`, use it again on the staging URL.
2. At phone width, touch what a thumb would touch.
3. Tab through the changed screen: every control should be reachable,
   operable and escapable.
4. Run `agent-browser snapshot` to read the accessibility tree: names and
   roles.

For a screen with a key path worth keeping, write that sweep down as a test
that runs in CI: `tests/welcome-email-keyboard.test.ts` presses each key in
headless Chrome and, after every one, checks what Chrome's accessibility tree
says has focus (role, name, state, its group), that a ring is drawn, and that
the spoken name starts with the words on screen. It also runs axe-core and
checks 320px, 200% zoom, forced colours and reduced motion.
`KEYBOARD_REPORT_OUT=<file>` writes the key | expected | observed table for
the PR. The project-structure skill says where its page goes.

If you could not do this step, say so in the PR under "Not checked".

## 6. Before you finish

- After a CSS edit, `npm run check` runs `tests/css-parses` and typecheck.
  Run it after the LAST edit.
- `agent-browser close`, and delete any `public/_*` folders you made.
- Put the screenshots and the probe results in the PR, both themes and both
  widths.
