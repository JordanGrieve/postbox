# Postbox style guide

How a screen in Postbox is built, so the next page and the next feature come
out looking like the last one and pass the same checks. Started 9 Sep 2026
while QA-ing the inbox and thread on a phone; every rule here was measured on
the live site before it was written down.

This is the document to read before touching any `.css` file or adding a
route. AGENTS.md is the engineering rulebook (harnesses, probes, guards);
this is the design rulebook. When they disagree, AGENTS.md wins and this file
is wrong — fix it.

## 1. The bar

Postbox is held to **WCAG 2.2 AAA**, Jordan's call ("it has to comply with
AAA"). That is not a target for later; it is the acceptance test for every
change. The criteria that decide most of what follows:

| Criterion | What it means here |
| --- | --- |
| 1.4.6 Contrast (Enhanced) | Text 7:1 on its ground; large text (≥ 24px, or ≥ 18.66px bold) 4.5:1 |
| 1.4.11 Non-text contrast | Icons, focus rings, borders that carry meaning: 3:1 |
| 1.4.4 / 1.4.12 | Every font-size in `rem`; nothing breaks at 200% or with spacing overrides |
| 1.4.8 Visual presentation | Body text line-height 1.5, lines ≤ 80 characters, never justified |
| 1.4.10 Reflow | Nothing scrolls sideways at 320px except a strip that is MEANT to |
| 2.5.5 Target size (Enhanced) | Every control 44×44 CSS px, no spacing exception — inline links in a sentence are the only exemption |
| 2.4.7 / 2.4.9 | A visible focus ring on everything; every link's purpose readable from its name alone |
| 2.3.3 Animation from interactions | One blanket reduced-motion rule at the END of globals.css |

`tests/contrast-tokens.test.ts`, `tests/type-scale.test.ts`,
`tests/reduced-motion.test.ts` and `tests/focus-ring-coverage.test.ts` pin the
parts a stylesheet can be checked for. The browser probes in
`tests/audit-probes.js` (`__contrast("AAA")`, `__targets(44)`, `__links()`,
`__textBlocks()`, `__overflow()`, …) measure the rest on a rendered page.

## 2. Themes: light and dark

Two palettes, since 9 Sep 2026. Light is `:root` / `[data-theme="light"]`;
dark is `[data-theme="dark"]`. A signed-in workspace ALWAYS carries one of
the two on `<html>` (`components/ThemeApplier.tsx`, `lib/theme.ts`). Pages
with no workspace — marketing, `/contact`, subscribe/unsubscribe — carry
neither and follow `prefers-color-scheme` through the media block that
mirrors dark.

Rules:

- **Never write a value that has a token** (10 Dec 2026): a colour, font
  size, weight, spacing, corner, transition time or `z-index`, in a stylesheet
  or an inline style. `tests/design-tokens.test.ts` fails on one, on a token
  nobody uses, and on a `var()` nothing declares.
- **A colour is written down only in `app/globals.css`**, plus the console's
  own inks on `.pba-root`. Things that look the same in both themes have
  fixed tokens there: `--pill-*` (the impersonation pill), `--email-*`,
  `--mac-*`, `--scrim-*`. Written out on purpose: `ErrorShell.tsx` (it may
  have no stylesheet), `opengraph-image.tsx`, emails, and a client's own
  brand colour.
- **A token that reads another goes in the `:root, [data-theme]` block**, not
  on `:root` alone, or it keeps the page's palette inside the console.
- **Forced colours are the one place to name a colour (4 Dec 2026).**
  Windows' contrast themes replace every colour with the system's own and
  drop `box-shadow`. So a state shown only by a colour or a shadow, such as
  a chosen card or a selected segment, looks like everything else.
  - Inside `@media (forced-colors: active)`, use only the system keywords
    (`Highlight`, `HighlightText`, `CanvasText`). Tokens are overridden
    there anyway; these are the colours the browser keeps.
  - Pair the colour with a change of shape, such as a thicker border, so
    the state isn't shown by colour alone.
  - The chosen look and preview segment in `app/newsletter.css` are the
    model. `tests/welcome-email-keyboard.test.ts` checks them.
  - A focus ring must be an `outline`, which forced colours keeps.
- **A surface that paints its own background sets its own ink.** `--nav` is
  dark in both themes, so it has `--nav-fg` / `--nav-muted` and never uses
  `--text`. Any new fixed-colour surface needs its own pair, and a test
  pairing them.
- **Retune against the ground the ink is painted on.** The chips on the
  thread header sit on `--surface-2`, not `--surface`, and were 6.9:1 until
  measured there. `__contrast` composites every translucent layer; trust it
  over the token sheet.
- **Set `data-theme` before first paint, never flip it at runtime** in a
  harness or a probe. The product only sets it once, on mount.

### Tokens you will actually use

| Token | Use |
| --- | --- |
| `--surface`, `--surface-2`, `--surface-3` | Card, page ground, inset ground (inputs, chips) |
| `--text`, `--text-2`, `--text-3`, `--text-4` | Ink, from headline to the palest AAA-passing label |
| `--muted`, `--muted-2` | Secondary text. Already AAA on `--surface-3`; do not lighten them |
| `--accent`, `--accent-grad` | The accent: dark green `#174a33` in light, light green `#8fd4ac` in dark (from Jordan's mockup, 19 Nov 2026; it was monochrome from 11 Nov). Light's grounds are the mockup's warm greys (`#f3f2ee` page, `#ecebe6` inset) with white cards. `--accent-grad` is a flat one-colour gradient; a gradient cannot fade, so anything that changes colour on hover (every `.stg-button`) is filled with `--accent` |
| `--on-accent` | The ink on the accent: white in light, near-black in dark. Never write `#fff` on an accent background; the dark theme would be white on white, and `tests/contrast-tokens.test.ts` fails on it |
| `--accent-text`, `--accent-chip`, `--accent-soft` | Accent ink and the neutral grounds it sits on |
| `--tag-a/b/c-fg` + `-bg` | Label and source chip pairs (green / neutral / amber) |
| `--mark-rear` | The logo's rear message, grey so the two shapes stay distinct |
| `--ok-fg`, `--warn-fg`, `--pdf-fg` | Status inks |
| `--border`, `--border-soft`, `--border-strong` | Lines, palest to strongest |
| `--focus-ring` | The ONLY colour a focus ring may be. Chosen to clear 3:1 on `--surface`, `--surface-3` and `--nav` at once |
| `--nav`, `--nav-fg`, `--nav-muted`, `--nav-active-bg/fg`, `--nav-badge-*` | The navigation column, both themes |
| `--shadow`, `--shadow-2` | Elevation |
| `--tap-min` | 44px. Read it with a fallback: `min-height: var(--tap-min, 44px)` |

## 3. Type

Plus Jakarta Sans for everything; Spline Sans Mono for code and ids. Sizes
in `rem` only — `tests/type-scale.test.ts` fails CI on a `px` font-size.

**Nothing under 12px** (Jordan, 10 Dec 2026), on any screen or in any email.
`--fs-xs` is the floor; `tests/type-scale.test.ts` reads the source and
`__minText()` measures the page.

| Token | Size | Role | Weight |
| --- | --- | --- | --- |
| `--fs-xs` | 0.75rem (12) | Meta, timestamps, chips, badges, counts | 600–800 |
| `--fs-sm` | 0.8125rem (13) | Buttons, secondary text | 500–700 |
| `--fs-md` | 0.875rem (14) | Body (line-height 1.55), card titles, nav rows, section headings | 500–800 |
| `--fs-lg` | 0.9375rem (15) | Public-page body, sub-headings | 500–800 |
| `--fs-xl` … `--fs-3xl` | 16, 17, 18 | Pane, card and modal titles | 800 |
| `--fs-4xl` | 1.25rem (20) | Page title (`h1`) | 800 |
| `--fs-5xl` … `--fs-7xl` | 22, 24, 26 | Big numbers, public titles | 800 |
| `--fs-section-xs` … `--fs-hero` | `clamp()` | Public headings that grow with the window | 800 |

Weights are `--fw-medium/semibold/bold/heavy` (500–800). Line heights are
`--lh-none/tight/heading/snug/normal/body/relaxed/loose/prose` (1 to 1.7).
Only a display heading's own line height is written as a number.

- Body line-height **1.5**. Headings may be tighter.
- Reading width **46ch**. `ch` is the width of "0", and real sentences in
  this face fit far more characters than that: the `70ch` that reads as
  "70 characters" is 100, and 54ch, long taken as "about 80", measured 82–90
  on the live Settings pages (22 Nov 2026). 46ch keeps the worst line near 77.
  Every `max-width` in `ch` is 46 or less; `tests/reading-width.test.ts`
  fails on anything wider, and on text capped in px wider than 33.6em at its
  own font size (the homepage's 620px subtitle was 82). A column sized
  inline (the legal pages) is `calc(46ch + its padding)`, and its header
  shares the width AND the font size, because a ch follows the font. Text
  with no cap at all cannot be found from the stylesheet: the live line
  count in the journey test is what found the contact page's 91.
- Never `text-align: justify`. Never `letter-spacing` below −0.5px on body.

## 4. Targets and spacing

**44 × 44 CSS px for every control, at every width.** There is no "mouse
users get 24" — 2.5.5 does not distinguish pointers, and the desktop thread
header had six 24px controls when this was decided.

- **Grow the hit area, not the drawing,** when a 44px box would wreck the
  layout: `position: relative` on the control and an invisible
  `::before`/`::after` with negative `inset`. A 14–16px cross gets
  `inset: -14px` (a SQUARE — a 44px circle's corners fall 8px short of the
  square the probe tests). A 32px chip gets `inset: -6px 0`, **plus its
  border**: the pseudo is placed against the padding box, inside the
  border, so a chip with a 1px border needs `-7px` to reach 44. The
  welcome screen's insert chips had `-6px` and were 42px (5 Dec 2026).
- **Then space the rows so the hit areas do not overlap.** 32px chips with
  6px of hit area each side need a **12px** row gap (32 + 12 = 44). This is
  the only reason `.pbm-subject-chips` has `gap: 12px 8px`.
- **Inline links in a sentence** are the one exemption. Everything that
  stands on its own — a "Do it" link, a "Manage" button, a chip's cross —
  is a target.
- **A control nobody can reach is not a target**: a disabled placeholder in
  the phone header is hidden, not shrunk.
- **Spacing is `--space-N`**, N in px: 2 / 4 / 6 / 8 / 10 / 12 / 14 / 16 / 18 /
  20 / 24 / 32 and up to 72. The odd ones (3, 5, 7…) are what older screens
  were drawn with; don't reach for them in new work. Page padding is 18 on a
  phone, 20 on desktop. Left as numbers: a 1px line, a negative hit-area or
  full-bleed inset, a width, and one-off offsets over 32px.
- **Corners are `--radius-N`**: 10 (chips, buttons), 12, 14 (nav rows, folder
  chips), 16 (search), 20 (cards), 26–28 (sheets), `--radius-pill`. A circle
  is `50%`.
- **Elevation** is `--elev-*`; **time** is `--dur-fast` (160ms),
  `--dur-base` (220ms), `--dur-slow`, `--dur-slower`.
- A `@media` condition cannot read a `var()`, so its width stays a number.
- `var(--tap-min, 44px)` is the one `var()` that keeps a fallback.

## 5. The pieces

### Chips (thread header)

One row, one size. Message count, status, source, every label and "+ Label"
are all **32px tall, 0.75rem/700, radius 10, padding 0 12px**. Static chips
are `span`s and need no target; the status button, "+ Label" and each
label's cross carry their 44px hit areas as above. The label picker renders
`display: contents` into the row so its chips are cells of it — do not give
it a row of its own again.

### Folder strip (phone, under the search box)

Every folder as a 44px chip in a horizontally scrolling `nav`. It **bleeds
to both screen edges** (`margin: 0 -18px; padding: 2px 18px 6px`) so it reads
as a strip that continues, not a row that ends. `touch-action: pan-x` so a
sideways drag here is never a swipe on the card below. Its class is
`.pbm-folder-strip` — NOT `.pbm-folders`, which is the drawer's folder
group; sharing the name laid the drawer out sideways and emptied the burger.

### Navigation

Desktop (above 1024px): a 262px column. Phone and tablet (1024px and
below, since 30 Nov 2026; on an iPad the column left the conversation
~280px wide): the burger opens an off-canvas drawer with
**everything** in it — the working folders, every label, Newsletters,
Subscribers, Settings, the account menu. Labeled, Snoozed, Archived and
Trash sit behind a More/Less row (the active one is always shown). No bottom
tab bar; the burger and the folder strip are the whole navigation. Rows are
44px; a label's colour dot is 12px (`.pbm-label-swatch`) and only the
picker's swatches (`--pick`) are 44px targets.

**Nothing behind the open drawer moves** (2 Jan 2027). Every pane that scrolls
inside the shell carries `.pb-scroll`, which also keeps its screen-reader-only
text from stretching the document. The drawer and the shared modal call
`holdPageStill` (`lib/hold-page-still.ts`) while they are open, because an
iPhone does not keep to `overflow: hidden`. `tests/menu-browser.test.ts` swipes
the drawer in a real Chrome.

### The contact sheet (phone)

A bottom sheet from 15vh. Three ways to close, all through one `onClose`:
the 44px cross (full `--text` ink, radius 12), Escape, and **dragging down**.
Dragging works from the grip (pointer events, `touch-action: none`) AND
from the body — when the body is scrolled to its top and the finger moves
down, the sheet moves; otherwise the body scrolls. The rule is
`decideSheetTouch` in `lib/sheet-drag.ts`; the wiring is raw non-passive
touch listeners in `ContactRail.tsx`, because `touch-action` cannot express
a conditional claim. Past 110px of travel, release closes; a system cancel
never closes.

### Every sheet (10 Dec 2026)

`components/Modal.tsx` (a sheet at 640px and below) and the contact sheet:

- **The heading and cross stay put; only the body under them scrolls.** In
  the modal they sit outside `.pb-modal-inner`. Anything that must not
  scroll away goes beside them, not in the children.
- **The ground carries on below the screen.** A sheet pulled up gives 28px,
  and whatever was under its bottom edge showed. A new sheet needs the same.
- **The grip's focus ring is round its bar**, never round the full-width
  strip, where it crosses the heading. Opened by touch, focus starts on the
  heading; opened by a key, on the cross.

`tests/sheets-browser.test.ts` drags them in a real Chrome.

### What sits on top of what (10 Dec 2026)

Every `z-index` is a `--z-*` token from `app/globals.css`, where the whole
order is written down; `tests/z-index.test.ts` fails on a bare number. The
impersonation pill is over the trial banner and under everything that covers
the page: the menu drawer, the sheets and their scrims.

### Swipe rows (inbox, Open folder)

Archive on the right, trash on the left, 72px actions, 160px reveal.
`lib/swipe.ts` holds the maths. The front face is `touch-action: pan-y` so a
vertical scroll is never captured.

### Buttons

**Three, and that's it** (Jordan, 10 Dec 2026): primary, secondary, tertiary.
Use `<Button>` or `<ButtonLink>` from `components/Button.tsx`; nothing else
may carry the `.stg-button` classes, which are drawn once in
`app/globals.css`. `tests/button-component.test.tsx` fails on a raw class, a
fourth variant, or an old button style coming back.

| `variant` | For | Looks like |
| --- | --- | --- |
| `primary` (the default) | The one thing this part of the screen is for | `--accent`, `--on-accent` ink |
| `secondary` | The other half of a pair; a way back; anything that isn't the point | `--surface-3`, `--border-strong`, `--text` ink; fills with the accent on hover |
| `tertiary` | A quiet action in a row or under a block ("Change", "See every step") | Text only, `--accent-text` ink |

- **One size**: 44px, radius 10, 0.8125rem/700. `wide` fills the container
  and changes nothing else. `className` is for layout only.
- **`tone="danger"` is not a fourth.** A destructive verb takes the red ink
  (`--pdf-fg`) on whichever of the three it is. The yes in a modal is a
  primary; the button that opens the question is secondary or tertiary.
- **On the plan card in the sidebar**, whose ground is the accent, the
  primary inverts to `--brand-panel-fg` on `--brand-panel-deep`
  (`.pbm-pro .stg-button`). That is the place overriding the button, not
  another variant.
- **Not buttons for this purpose**: icon-only controls, tabs and segments,
  chips, nav rows, menu items, rows you click, switches, and a link in a
  sentence.
- No coloured glows or gradients: `--glow` is transparent and every gradient
  token is flat.

### Changing a shared class on one screen (4 Dec 2026)

An element that carries a shared class (`.stg-identity-warn`, `.home-h2`)
and a screen's own class from another stylesheet must not set the same
property in two one-class rules. They tie, so the stylesheet the browser
loaded last wins. That depends on how the build orders a route's sheets
(a component's import counts where the component is imported), and on the
page you came from. It put the welcome email's warning against its switch,
and kept every guide page's title at the homepage's size.
- The rule that should win names both classes (`.home-h2.gd-title`), or
  where the element sits (`.nw-head .nw-warn`). Then it beats any one-class
  rule in any order.
- `tests/stylesheet-order.test.ts` fails on a tie between one-class rules
  under `app/` and `components/`, for the class names written out in a
  `className` (one built from a variable, like `` `${prefix}-card` ``, is
  not read). `globals.css` is exempt, because it always loads first. It
  can't see two rules of two classes each tying, so don't override a
  two-class rule from another sheet with another two-class rule.

### Words only a screen reader hears (4 Dec 2026)

Text hidden with `.stg-sr-only` or `.pbm-sr` is out of flow. A plain space
at either end of it collapses, and so does whitespace between flex or grid
items. NVDA then reads the words run together: "£12per month",
"To reply0", "Removeproduct 1". Put a no-break space at the hidden edge
instead: `Remove<span className="stg-sr-only">&nbsp;product 1</span>`,
`<span className="pbm-sr">,&nbsp;</span>`.
`tests/spoken-separators.test.tsx` scans every hidden element for a plain
space at its edge, and renders the known places to check the joins.

### Results and errors (28 Nov 2026)

Say every result and every refusal through `components/LiveRegion.tsx`:
it is in the page before it has anything to say, so the text arriving is a
change a screen reader announces. A `role="status"` that mounts with its
text is often read by nobody. Errors are `kind="alert"`, are attached to
the field they are about (`aria-invalid` + `aria-describedby`; in a
settings editor, `useFieldError`), and take focus on a refused submit —
the field, or the message when it is about no field. A button that is busy
uses `aria-disabled`, not `disabled`, when it holds the focus that pressed
it.

A warning that appears while a field is still being typed in, such as a
picture link that does not start with https://, is not a refusal yet. It
is polite (`kind="status"`), still tied to the field, because an alert on
the first letter would talk over every keystroke after it. When a save is
stopped over that field, the same words move into an alert and the field
takes focus. `components/newsletter/LinkInput.tsx` does both (5 Dec 2026).

### Confirming what cannot be undone (28 Nov 2026)

An act that cannot be taken back — sending now, removing a teammate,
revoking a form key, deleting a note — asks first, through
`components/ConfirmButton.tsx` (the shared modal). The question is the
heading, the consequence is one sentence, the buttons are Cancel and the
verb (never "OK"), and focus starts on Cancel. Destructive verbs take the
danger tone; a send that destroys nothing (`destructive={false}`) is the plain
primary.

### Work kept on the device (3 Dec 2026)

An editor whose text would be lost by a reload, a closed tab or a dropped
connection keeps it with `useLocalDraft` (`lib/use-local-draft.ts`; the reply
box and the newsletter composer do). Coming back to unchanged server data, the
text simply returns and the editor's `LiveRegion` says so. Coming back to a
record that changed on the server since, the editor asks through
`components/DraftConflict.tsx`: the question names what differs, shows the
start of the kept text, and the editor is read-only until it is answered.
A campaign sent while it is being changed asks the same question there and
then, instead of locking the form over the changes (3 Dec 2026). One that
can no longer take them offers every kept field, written out, in a box to
copy from.
Keeping the server's copy discards the kept one, so it confirms first like
any other act that cannot be undone. Offline, the editor says so; it never
saves or sends on its own, even when the connection comes back, because a
request that failed may still have landed. With no answer from the server it
says it cannot tell whether the save or send happened, never that it did not.

### Focus

`outline: 2px solid var(--focus-ring); outline-offset: 2px`
on `:focus-visible`, everywhere. Never remove an outline without replacing
it. Never use `--accent` as the ring: it was deepened for text and dropped
under 3:1 on the nav.

### Motion

Transitions `--dur-fast` (160ms) ease; sheet and drawer `--dur-base` (220ms). Do not write your own
`prefers-reduced-motion` block (scroll-linked motion, below, is the one
exception) — the blanket rule at the end of
`globals.css` covers every animation and transition, and
`tests/reduced-motion.test.ts` pins that it is last.

**On the public pages, blocks rise into place as they are scrolled to**
(23 Dec 2026). A new section made of `.home-section` and the usual grids gets
it from `<ScrollReveal />` (`components/marketing/ScrollReveal.tsx`) with
nothing to add; a new kind of grid goes in its `GROUPS`. The arrival plays
through once started, because a fade tied to the scroll position leaves text
under 7:1 wherever somebody stops. Only movement may follow the scroll
(`animation-timeline`), and only inside
`@media (prefers-reduced-motion: no-preference)`: the blanket rule shortens
durations, and those animations have none. Not on the contact form, the legal
pages or any signed-in screen.

## 6. Adding a page

1. Every route that waits gets a `loading.tsx` skeleton
   (`tests/skeletons.test.tsx` requires it). Skeletons use the real classes
   so they lay out like the page. The inbox's paints over only the cards
   and the counts: the title, the tabs and the search are the same before and
   after, so they stay (Jordan, 2 Jan 2027). The exception, from 21 Nov 2026: a
   prerendered public page (home, pricing, contact, privacy, terms,
   `/s/done`) has NO `loading.tsx` above it, root included. A boundary over a
   large static page makes React send the skeleton first and the page in a
   hidden block revealed by script, which delays the main content. A new
   static page goes in `STATIC_ROUTES` in that test.
2. Add it to the matching render harness (`tests/*-views-render.test.tsx`) so
   it can be rendered with no login and swept by the probes. Every page has
   exactly one `h1`, including on a phone, where panes are hidden: the
   22 Nov 2026 journey test found none on the newsletter writer, on search,
   and on a conversation (whose only `h1` was the hidden list's "Inbox").
   A page whose top is a control, like search, gets a `.pbm-sr` one.
3. Run it through the runner at 375 and 1280, in **both** themes, passing
   `?theme=` explicitly — a page with no theme renders in whatever the pane
   prefers, which on 8 Sep 2026 cost an hour of tuning the wrong palette.
4. `__selftest()` before believing a clean result. A skeleton passes every
   check; `__ready()` says what it waited for.
5. Then look at it on the LIVE site through the Chrome extension, at phone
   width, and touch the things a thumb would touch. The harness cannot run a
   gesture; the sheet drag was "working" in it for a week.

### The marketing product shots

`components/marketing/ProductShot.tsx` is a DOM replica of the app in a macOS
window, and `FeatureBento.tsx` describes features with scraps of real
interface. Jordan, 21 Nov 2026: "always update the product shots". **When the
inbox, the conversation, the sidebar or the composer changes, change these in
the same piece of work.** Compare against the render harnesses, which render
the real components. They had kept selling folders, labels, stars, snooze and
a trash for days after the simple inbox removed them. Both read theme tokens
only (the sidebar uses the `--nav` family), so they blend into the page in
light and dark; the traffic lights are the one literal.
`tests/marketing-site.test.ts` fails on the features known to be gone.

Callouts on the shots name an anchor (`at: "delivered"`), not a position:
each is drawn inside the element it points at, so it follows that element at
every width. Percentages of the frame were measured at one width and drifted
onto the text at every other. A new callout means a new `AnnotationAnchor`
and a `noteAt()` in the element it names.

## 7. Things that look like rules and are not

- `--tap-min` was 24px "because a mail client is dense". It is 44.
- Six themes was "the design". It is two.
- "Three folders then More" hid eight. Only the four look-up folders hide.
- A 44px circle for a cross's hit area. It is a square.
- `70ch` for 80 characters. It is 46ch in this face.
- 54ch for 80 characters. That was the rule until it was measured at 90.

### Theme toggle (Settings → General)

Two 44px chips in a row, a sun and a moon with the name beside each, built
on real radios. Not cards, not swatches: with two choices a picture of each
is furniture.

### Explanatory boxes

Do not add a paragraph explaining a rule or a consequence inside a settings
screen. Jordan's call, 9 Sep 2026: "these should be known, we will have a
FAQ thing later." Errors and results of an action (`stg-identity-warn` as
`role="alert"`, `stg-notice` as `role="status"`) stay; standing explanations
go.
