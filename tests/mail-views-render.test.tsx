import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/*
  The router these views read.

  MessageList, LabelManager and Thread call usePathname / useSearchParams to
  keep the current folder, page and label filter in the links they build.
  Outside a request there is no router and those throw "invariant expected app
  router to be mounted", so a stand-in supplies the one route the fixtures are
  written for.

  It is a stand-in for the ROUTE, not for the components' behaviour: every
  view below still runs its own real code. The links it produces are the links
  for /inbox with no filter, which is what the harness is auditing.
*/
vi.mock("next/navigation", () => ({
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams("folder=inbox"),
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    prefetch: () => {},
  }),
  useParams: () => ({}),
}));
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import MessageList from "../components/mail/MessageList";
import ContactRail from "../components/mail/ContactRail";
import OnboardingChecklist from "../components/mail/OnboardingChecklist";
import OnboardingNext from "../components/mail/OnboardingNext";
import Thread from "../components/mail/Thread";
import ReportBugModal from "../components/mail/ReportBug";
/*
  ── THE FIXTURES ARE TYPED, AND THAT IS THE POINT ──
  These were all `as never`, which switches off the one check that would have
  caught the two that were wrong: the onboarding checklist rendered with no
  text at all, and the shared link rendered one line instead of two and was
  duly reported as a WCAG target-size failure that did not exist.

  `satisfies` rather than a type annotation, so the literal keeps its narrow
  types where a component wants them, and tsc still rejects a wrong or missing
  field. tests/settings-views-render.test.tsx had no casts and had no wrong
  fixtures; that is not a coincidence.
*/
import type { MailRow, ContactCard } from "../components/mail/types";
import type { TicketDTO, MessageDTO } from "../lib/serialize";
import type { OnboardingProgress, OnboardingStep } from "../lib/onboarding";
import type { ContactNoteDTO, NoteResult } from "../components/mail/types";

/**
 * Every client-facing mail view renders.
 *
 * The sibling of tests/admin-sections-render.tsx, for the other locked screen.
 * The dashboard is behind a Clerk login AND needs a workspace with data in it,
 * so these views have been checked far less often than their importance
 * deserves — they are what Open Door Bakery actually looks at.
 *
 * These are client components over props, so they render here with fixtures.
 * That is worth having on its own (a view that throws on a null order id now
 * fails in CI), and it also builds the browser harness: set MAIL_HARNESS_OUT
 * and each view is written as a standalone page in the real stylesheets, with
 * the probes from tests/audit-probes.js.
 *
 *   MAIL_HARNESS_OUT=$PWD/public/_mh npx vitest run tests/mail-views-render
 *
 * Then open /_mh/inbox.html at any width, in either theme (pass ?theme= by name), and call
 * __selftest(), __overflow(), __contrast(), __targets().
 *
 * ── WHAT THE FIXTURES ARE FOR ──
 * Not a happy path. The row set below is deliberately the awkward one: a name
 * longer than the column, an address with no display name, an empty preview,
 * a ticket with no order id. Those are the shapes
 * that break a layout, and a fixture that only holds "Jane Smith · Order 1182"
 * proves the view can render the one case nobody worried about.
 */

const OUT = process.env.MAIL_HARNESS_OUT;

const iso = (h: number) => new Date(Date.UTC(2026, 8, 6, 11, 20) - h * 3600_000).toISOString();

const rows = [
  {
    id: 41,
    name: "Margarethe Van Der Berg-Whitmore",
    email: "margarethe.vandenberg-whitmore@averylongdomainname.example.co.uk",
    subject: "Order 1182 arrived with the wrong loaf and a missing box of pastries",
    preview:
      "Hello, I placed an order on Tuesday for a sourdough and two boxes of pastries but what arrived was",
    time: "12m",
    source: "email",
    status: "open",
    orderId: "1182",
  },
  {
    // No display name, empty preview, no order — the sparse end of the range.
    id: 42,
    name: "",
    email: "hello@example.com",
    subject: "",
    preview: "",
    time: "3h",
    source: "contact_form",
    status: "closed",
    orderId: null,
  },
] satisfies MailRow[];

const contact = {
  name: "Margarethe Van Der Berg-Whitmore",
  email: "margarethe.vandenberg-whitmore@averylongdomainname.example.co.uk",
  firstSeenIso: iso(9000),
  ticketCount: 7,
} satisfies ContactCard;

const notes = [
  {
    id: 1,
    body: "Wholesale customer — orders every Tuesday for the cafe on Mill Lane. Prefers a call to an email.",
    // authorLabel, not authorEmail — fixture number THREE found wrong, this
    // one by the compiler the moment the `as never` came off.
    authorLabel: "hello@opendoorbakery.co.uk",
    createdAtIso: iso(200),
  },
] satisfies ContactNoteDTO[];

const ticket = {
  id: 41,
  ref: "ODB-041",
  source: "email",
  orderId: "1182",
  customerName: "Margarethe Van Der Berg-Whitmore",
  customerEmail: "margarethe.vandenberg-whitmore@averylongdomainname.example.co.uk",
  subject: "Order 1182 arrived with the wrong loaf and a missing box of pastries",
  status: "open",
  timeShort: "12m",
} satisfies TicketDTO;

const messages = [
  {
    id: 1,
    direction: "inbound",
    body: "Hello,\n\nI placed an order on Tuesday for a sourdough and two boxes of pastries, but what arrived was a rye and one box. Could you sort it out before the weekend?\n\nThanks,\nMargarethe",
    sentAtIso: iso(3),
    deliveryStatus: null,
    // One of everything a file can be.
    files: [
      { id: 1, name: "IMG_4821.jpg", byteSize: 2_400_000, picture: true, status: "ready" },
      { id: 2, name: "IMG_4822.jpg", byteSize: 1_900_000, picture: true, status: "ready" },
      {
        id: 3,
        name: "Order confirmation and delivery note for Margarethe Hollingsworth-Oyelaran.pdf",
        byteSize: 184_000,
        picture: false,
        status: "ready",
      },
      { id: 4, name: "unboxing.mov", byteSize: 61_000_000, picture: false, status: "too_large" },
      { id: 5, name: "receipt.pdf", byteSize: 0, picture: false, status: "lost" },
    ],
  },
  {
    id: 2,
    direction: "outbound",
    body: "So sorry about that — we'll get the right loaf to you tomorrow morning and refund the missing box. Here is the Christmas menu you asked about: https://opendoorbakery.co.uk/menu/christmas-2026",
    sentAtIso: iso(2),
    deliveryStatus: "bounced",
    files: [{ id: 6, name: "Christmas menu.pdf", byteSize: 920_000, picture: false, status: "ready" }],
  },
] satisfies MessageDTO[];

/*
  ── THIS FIXTURE WAS WRONG, AND THE TEST STILL PASSED ──
  It used { key, label }. The real OnboardingStep is { id, title, detail, done,
  href, optional }, so every step rendered with NO TEXT: the render assertion
  (html.length > 200) was satisfied by the card shell, and the accessibility sweep
  of this view measured a checklist with nothing written in it. The only
  finding it produced was on the "Do it" button, whose label is hardcoded.

  A fixture that does not produce real content makes every check over it
  vacuous, which is the same failure as a guard that cannot fail.
*/
const steps = [
    {
      id: "test_enquiry",
      title: "Send yourself a test enquiry",
      detail: "Proves the form on your website reaches this inbox.",
      done: true,
      href: "/settings/install",
      optional: false,
      address: "open-door-bakery-k3f9@inbound.postbox.help",
    },
    {
      id: "first_reply",
      title: "Answer your first enquiry",
      detail: "Your reply arrives from your own address, not from Postbox.",
      done: true,
      href: "/inbox",
      optional: false,
    },
    {
      id: "auto_reply",
      title: "Switch on an out-of-hours reply",
      detail: "So nobody who writes at 9pm on a Sunday wonders if you got it.",
      done: false,
      href: "/settings/auto-reply",
      optional: false,
    },
    {
      id: "postal_address",
      title: "Add your postal address",
      detail: "Required by law in every newsletter you send.",
      done: false,
      href: "/settings",
      optional: false,
    },
] satisfies OnboardingStep[];

const progress = {
  steps,
  done: 2,
  total: 4,
  // `complete` and `next` were missing entirely — fixture number FOUR, also
  // caught by the compiler rather than by looking. The checklist reads both.
  complete: false,
  next: steps[2]!,
} satisfies OnboardingProgress;

/*
  A brand-new workspace on a phone (28 Nov 2026): the first step is next, so
  the card at the top of the list carries the Postbox address with its copy
  button. The phone never drew a setup step before this card.
*/
const firstStep = { ...steps[0]!, done: false } satisfies OnboardingStep;
const fresh = {
  steps: [firstStep, ...steps.slice(1).map((s) => ({ ...s, done: false }))],
  done: 0,
  total: 4,
  complete: false,
  next: firstStep,
} satisfies OnboardingProgress;

const noop = () => {};
// The note actions answer with a NoteResult since 28 Nov 2026.
const noteAction = async (): Promise<NoteResult> => ({ ok: true });

/*
  The simple inbox (18 Nov 2026): the list on its two tabs, an empty list,
  the "About" panel, onboarding and the conversation. The label manager,
  the "+ Label" menu and shared links went with their features.
*/
const views: Record<string, React.ReactElement> = {
  inbox: (
    <MessageList
      rows={rows}
      view="inbox"
      counts={{ toReply: 57, done: 12 }}
      page={1}
      pageCount={3}
      total={57}
    />
  ),
  done: (
    <MessageList
      rows={rows.slice(1)}
      view="closed"
      counts={{ toReply: 57, done: 12 }}
      page={1}
      pageCount={1}
      total={12}
    />
  ),
  "inbox-empty": (
    <MessageList
      rows={[]}
      view="inbox"
      counts={{ toReply: 0, done: 0 }}
      page={1}
      pageCount={1}
      total={0}
    />
  ),
  /* The phone's setup card above an empty list, as app/(dashboard)/inbox
     puts it there (without OnboardingDismiss, which draws nothing on the
     server until the browser has read the dismissal). Sweep it at 375px:
     above 768px it is display:none by design. */
  "inbox-setup-phone": (
    <MessageList
      rows={[]}
      view="inbox"
      counts={{ toReply: 0, done: 0 }}
      page={1}
      pageCount={1}
      total={0}
      intro={
        <div className="pbo-phone">
          <OnboardingNext progress={fresh} />
        </div>
      }
    />
  ),
  rail: (
    <ContactRail
      contact={contact}
      state="open"
      onClose={noop}
      notes={notes}
      addNote={noteAction}
      deleteNote={noteAction}
    />
  ),
  /* In the pane the inbox page puts it in (app/(dashboard)/inbox/page.tsx):
     the empty conversation pane, which pads it and, on a phone, hides it. */
  onboarding: (
    <section className="pbm-thread pbm-thread--empty pb-scroll">
      <OnboardingChecklist progress={progress} />
    </section>
  ),
  thread: (
    <Thread
      ticket={ticket}
      messages={messages}
      hasOlderMessages
      fromAddress="hello@opendoorbakery.co.uk"
      contact={contact}
      notes={notes}
      addNote={noteAction}
      deleteNote={noteAction}
      backHref="/inbox"
      canAttach
    />
  ),
  /*
    A modal OPEN, heading and cross included (28 Nov 2026): Modal draws its
    head only while `open` is true, and no harness had ever passed it, so
    the shared modal's title and close button had never been measured.
    The writer below adds the dialog's open attribute, as for the others.
  */
  "report-bug": <ReportBugModal open onClose={noop} />,
};

function page(title: string, body: string) {
  /*
    ── THE THEME IS SET BEFORE THE FIRST PAINT, NOT SWITCHED AFTERWARDS ──
    An earlier version of this harness rendered one page and flipped
    documentElement's data-theme between measurements. It produced nonsense:
    .pbm-card kept reporting the dark --surface while its own computed
    --surface was #ffffff, and it stayed wrong after the 0.16s background
    transition had long finished.

    Whatever that is, it is not how the product behaves — ThemeApplier puts the
    attribute on the root element and the page loads in its theme. So the
    harness does the same: ?theme=dark, set in the head before the body
    parses, and one measurement per load. Reproducing the real mechanism is
    cheaper than explaining a discrepancy in an instrument nobody ships.
  */
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script>
  var t = new URLSearchParams(location.search).get("theme");
  if (t) document.documentElement.setAttribute("data-theme", t);
</script>
<link rel="stylesheet" href="./globals.css">
<link rel="stylesheet" href="./mail.css">
<link rel="stylesheet" href="./onboarding.css">
<link rel="stylesheet" href="./draft-conflict.css">
<style>
  /*
    ── THE RAIL OPENS WITH @starting-style, AND THIS DOCUMENT NEVER RENDERS ──

    app/mail.css animates the contact rail in and out with transition-behavior:
    allow-discrete plus @starting-style (27 Sep 2026). A transition only
    advances while the document is being rendered, and a browser pane driven by
    tooling is ALWAYS hidden — so a fixture that loads with the rail already
    open sticks on its STARTING style: opacity 0, translated off. Every probe
    over the rail would then be measuring a panel nobody can see, and report it
    clean.

    The product does not have this problem: a real tab renders, and a
    backgrounded one paints the moment it is looked at. Motion is not what this
    harness measures, so the harness opts out of it. After the links, so it
    wins on order at equal specificity.
  */
  .pbm-rail,
  .pbm-rail-scrim {
    transition: none;
  }
</style>
</head><body><div class="pb-shell pbm"><main class="pb-main pbm-main">${body}</main></div>
<script src="./audit.js"></script></body></html>`;
}

describe("every client-facing mail view renders", () => {
  for (const [name, node] of Object.entries(views)) {
    it(name, () => {
      // Not wrapped in try/catch: a view that throws must fail with its own
      // stack rather than be swallowed into a placeholder.
      const html = renderToStaticMarkup(node);
      expect(html.length, `${name} rendered nothing`).toBeGreaterThan(200);
    });
  }

  it("every fixture's own text reaches its view", () => {
    /*
      One assertion per view that some value only THIS fixture could supply
      appears in the output. A length check does not do it: the onboarding
      checklist rendered its card, its progress bar and four "Do it" buttons
      from a fixture whose field names were all wrong, and passed — while an
      accessibility sweep over it measured a checklist with no words in it.
    */
    const pairs: [string, string][] = [
      ["inbox", "Van Der Berg-Whitmore"],
      // The tab counts come from the fixture, not from the rows.
      ["inbox", ">57<"],
      ["done", ">12<"],
      // A message body, not the subject: the subject row went with the
      // mockup's conversation pane (19 Nov 2026).
      ["thread", "a rye and one box"],
      // The reply card names the customer.
      ["thread", "Reply to Margarethe"],
      ["rail", "Wholesale customer"],
      ["onboarding", "Switch on an out-of-hours reply"],
      ["inbox-setup-phone", "open-door-bakery-k3f9@inbound.postbox.help"],
      ["inbox-setup-phone", 'href="/getting-started"'],
      ["inbox-setup-phone", "0 of 4 done"],
      // Open: the heading and the cross, not only the form.
      ["report-bug", ">Report a bug</h2>"],
      ["report-bug", 'aria-label="Close report a bug"'],
      ["report-bug", "What went wrong?"],
    ];
    for (const [view, text] of pairs) {
      expect(
        renderToStaticMarkup(views[view]!),
        `${view} rendered without "${text}" — its fixture is not reaching the component`,
      ).toContain(text);
    }
  });

  it("the phone's setup card offers every step left, next one first", () => {
    /*
      2 Dec 2026: the card showed only `next`, so on a phone there was no
      way to start on a later step without leaving for /getting-started.
      It is a strip of every outstanding step now, in checklist order.
    */
    const html = renderToStaticMarkup(<OnboardingNext progress={progress} />);
    const titles = [...html.matchAll(/<p class="pbo-next-step">([^<]+)/g)].map(
      (m) => m[1],
    );
    // `progress` has two steps done and two left; only the two left show.
    expect(titles).toEqual([
      "Switch on an out-of-hours reply",
      "Add your postal address",
    ]);
    expect(titles[0]).toBe(progress.next.title);
    expect(html).not.toContain("Send yourself a test enquiry");
    // Every card has its own "Do it", named for its step (2.4.9).
    expect(html).toContain('aria-label="Do it: Switch on an out-of-hours reply"');
    expect(html).toContain('aria-label="Do it: Add your postal address"');
    // Arrows for anybody not swiping, at the start: back is inactive.
    expect(html).toContain('aria-label="Show the previous step"');
    expect(html).toMatch(/aria-label="Show the next step"[^>]*aria-disabled="false"/);
    expect(html).toMatch(/aria-label="Show the previous step"[^>]*aria-disabled="true"/);

    // One step left: a single card and nothing to swipe to, so no arrows.
    const last = { ...steps[3]! } satisfies OnboardingStep;
    const one = renderToStaticMarkup(
      <OnboardingNext
        progress={{
          steps: [...steps.slice(0, 3).map((s) => ({ ...s, done: true })), last],
          done: 3,
          total: 4,
          complete: false,
          next: last,
        } satisfies OnboardingProgress}
      />,
    );
    expect(one.match(/class="pbo-slide"/g)?.length).toBe(1);
    expect(one).not.toContain("pbo-arrow");
  });

  it("a conversation page has exactly one h1, and it is the conversation's", () => {
    // 22 Nov 2026 journey test: the only h1 was the list's "Inbox", and on a
    // phone the list is hidden beside an open conversation — so the
    // conversation page had no h1 at all. The thread's customer name is the
    // h1 now, and the list beside it steps down to h2.
    const h1s = (html: string) => html.match(/<h1[\s>]/g)?.length ?? 0;
    const beside = renderToStaticMarkup(
      <MessageList
        rows={rows}
        view="inbox"
        counts={{ toReply: 57, done: 12 }}
        page={1}
        pageCount={3}
        total={57}
        hideOnMobile
      />,
    );
    const thread = renderToStaticMarkup(views.thread!);
    expect(h1s(beside)).toBe(0);
    expect(h1s(thread)).toBe(1);
    expect(thread).toMatch(/<h1 class="pbm-thread-name"/);
    // The inbox on its own keeps its h1.
    expect(h1s(renderToStaticMarkup(views.inbox!))).toBe(1);
  });

  it("the awkward fixtures actually reach the markup", () => {
    /*
      The canary. Every assertion above is satisfied by a component that
      renders a wrapper and drops its rows, which is exactly the failure this
      file exists to catch — so at least one fixture value has to survive into
      the output.
    */
    const html = renderToStaticMarkup(views.inbox!);
    expect(html).toContain("Van Der Berg-Whitmore");
    // The row's preview, which is what the card shows under the name now.
    expect(html).toContain("a sourdough and two boxes of pastries");
  });

  it("writes the browser harness when asked", () => {
    if (!OUT) return; // CI: rendering above is the whole check
    mkdirSync(OUT, { recursive: true });
    for (const src of [
      "app/globals.css",
      "app/mail.css",
      "components/mail/onboarding.css",
      // The reply box's kept-draft question (components/DraftConflict.tsx).
      "components/draft-conflict.css",
    ]) {
      copyFileSync(join(process.cwd(), src), join(OUT, src.split("/").pop()!));
    }
    copyFileSync(join(process.cwd(), "tests/audit-probes.js"), join(OUT, "audit.js"));

    for (const [name, node] of Object.entries(views)) {
      writeFileSync(join(OUT, `${name}.html`), page(name, openShownModals(renderToStaticMarkup(node))), "utf8");
    }
  });

  it("opens only the modal a view means to show", () => {
    // The thread and the rail each carry a closed confirm; report-bug is the
    // one view rendered with its modal open.
    for (const name of ["thread", "rail"]) {
      const html = openShownModals(renderToStaticMarkup(views[name]!));
      expect(html, `${name} has no modal to test this on`).toMatch(/<dialog (open )?class="pb-modal/);
      expect(html, `${name} shows a modal it renders closed`).not.toContain("<dialog open");
    }
    const bug = openShownModals(renderToStaticMarkup(views["report-bug"]!));
    expect(bug.match(/<dialog open class="pb-modal/g)).toHaveLength(1);
  });
});

/*
  The shared modal is a native <dialog> that Modal.tsx opens with
  showModal() in an effect, which static markup never runs. A modal the view
  renders open is given the open attribute instead, as the admin harness's
  details view is: the content, sizes and colours are the real ones, which is
  what the probes measure.

  ONLY that one. Until 3 Dec 2026 every pb-modal was opened, so the closed
  delete confirms on the thread and the rail were written as open dialogs with
  no heading and no name, and a screen-reader run read them out as such. Modal
  draws its head only while its `open` prop is true, so the head is how the
  markup says which dialog the view meant to show.
*/
function openShownModals(html: string) {
  return html.replace(/<dialog class="pb-modal([^"]*)"([^>]*)>([\s\S]*?)<\/dialog>/g, (dialog, cls: string, rest: string, body: string) =>
    body.includes('class="pb-modal-head"') ? `<dialog open class="pb-modal${cls}"${rest}>${body}</dialog>` : dialog,
  );
}
