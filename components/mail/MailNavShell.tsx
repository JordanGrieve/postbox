"use client";

import { useEffect, useRef, useState } from "react";
import { useDismiss } from "@/lib/use-dismiss";
import { useMediaQuery } from "@/lib/use-media-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
// Not Clerk's <SignOutButton>: an operator signing out from inside a client
// workspace has an open audit row to close first. See the component's header.
import AuditedSignOutButton from "@/components/AuditedSignOutButton";
import { ButtonLink } from "@/components/Button";
import ReportBugModal, { ReportBugItem } from "./ReportBug";
// Not "@/lib/tickets": that reaches lib/config, which is server-only. See the
// header of lib/ticket-format.ts.
import { initials } from "@/lib/ticket-format";
import { Icon, BrandMark, OverflowIcon } from "./icons";
import type { MailCountsDTO } from "./types";
import { SETTINGS_SECTIONS, settingsSectionFor } from "@/lib/settings-sections";
import { holdPageStill } from "@/lib/hold-page-still";
import { firstFocusable, inertOutside } from "@/lib/modal-focus";
import type { AgentRole } from "@/db/schema";

/**
 * Where the navigation is the burger and the drawer rather than a column:
 * phones and tablets, since 30 Nov 2026. The same number as the drawer's
 * media query in globals.css; tests/tablet-drawer.test.ts holds them equal.
 */
export const DRAWER_QUERY = "(max-width: 1024px)";

/**
 * The 262px navigation column, and — at 1024px and below, so on phones and
 * tablets — the off-canvas drawer.
 *
 * The interactive half. MailNav.tsx is the server component that feeds it the
 * counts and the plan card; the dashboard layout that renders it is owned
 * elsewhere and cannot be asked for them.
 *
 * The drawer reuses the pb-* classes already in globals.css (pb-sidebar,
 * pb-scrim, pb-topbar). Those lock the page's scroller and the document behind
 * an open drawer; an iPhone needs its swipes cancelled as well, which
 * holdPageStill does below. mail.css only widens the desktop column and
 * repaints them, it does not reimplement the mechanics.
 */

export default function MailNavShell({
  workspaceName,
  userLabel,
  role = null,
  counts,
  billing,
  isAdmin = false,
  contactEmail,
}: {
  workspaceName: string;
  userLabel: string;
  /**
   * Owner or member. Every non-admin read "Owner" here until 28 Nov 2026,
   * teammates included. Null for an operator, and wherever it is not known,
   * which shows no role rather than a guessed one.
   */
  role?: AgentRole | null;
  counts: MailCountsDTO;
  /**
   * PUBLIC_CONTACT_EMAIL, handed down by MailNav: lib/config is server-only
   * and this is a client file. The account menu's "Email Postbox" (3.3.5).
   */
  contactEmail: string;
  /**
   * The plan card, already worded by lib/trial.ts. Null when entitlement could
   * not be read, in which case no card is drawn — see MailNav.
   */
  billing: {
    title: string;
    body: string;
    cta: string;
    urgent: boolean;
  } | null;
  isAdmin?: boolean;
}) {
  const [navOpen, setNavOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Outside the menu, which unmounts when it closes (components/mail/ReportBug.tsx).
  const [bugOpen, setBugOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const accountBtnRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const settingsSection = settingsSectionFor(pathname);

  /*
   * ── THE DRAWER IS A DRAWER ONLY ON A PHONE ──
   * Above 1024px this same <nav> is the always-visible column, so nothing here
   * may hide it or trap focus there. `phone` mirrors the globals.css
   * breakpoint. A drawer left open while the viewport grows to desktop is shut
   * during render, so the background can never stay inert behind a column.
   *
   * CSS carries the closed state on its own: `visibility: hidden` on the
   * closed drawer (delayed until the slide-out has finished) takes it out of
   * the tab order and the accessibility tree before any of this has hydrated.
   * `inert` below is the same guarantee from the script side.
   */
  // Named `phone` from when the drawer was phone-only; it reaches to tablet
  // width since 30 Nov 2026. Keep in step with globals.css.
  const phone = useMediaQuery(DRAWER_QUERY);
  if (navOpen && !phone) setNavOpen(false);
  const drawerOpen = navOpen && phone;

  const navRef = useRef<HTMLElement>(null);
  const burgerRef = useRef<HTMLButtonElement>(null);
  /** Escape and the scrim hand focus back to the burger; following a link does not. */
  const returnFocusRef = useRef(false);

  function closeNav(returnFocus: boolean) {
    returnFocusRef.current = returnFocus;
    setNavOpen(false);
  }

  useDismiss(drawerOpen, () => closeNav(true));

  // While the drawer is open everything else is inert, and focus starts
  // inside it. On close the background comes back BEFORE focus returns to
  // the burger, which would otherwise still be inert and refuse it.
  useEffect(() => {
    if (!drawerOpen) return;
    const nav = navRef.current;
    const burger = burgerRef.current;
    const restore = nav ? inertOutside(nav) : () => {};
    if (nav) firstFocusable(nav)?.focus();
    return () => {
      restore();
      if (returnFocusRef.current) burger?.focus();
      returnFocusRef.current = false;
    };
  }, [drawerOpen]);

  // And nothing behind it scrolls (tests/menu-browser.test.ts).
  useEffect(() => {
    const nav = navRef.current;
    if (!drawerOpen || !nav) return;
    return holdPageStill(nav);
  }, [drawerOpen]);

  /*
    ── FOLLOWING A LINK CLOSES THE DRAWER, HEARD AT THE DOCUMENT ──
    Tapping any link in the drawer navigates, so the drawer must close. That
    was a delegated onClick on the <nav> until 2 Dec 2026, and NVDA called
    the navigation landmark and the workspace name "clickable": React gives
    any element with an onClick prop a no-op `onclick` (a Safari
    workaround), and Chrome exposes any element with a click listener as
    clickable. A listener added on the <nav> by hand would be found the same
    way, so it is on the document, only while the drawer is open, and acts
    only on a click inside an <a> inside the nav. Enter on a link fires the
    same click, so the keyboard gets the same behaviour, and the jsx-a11y
    disable the onClick needed is gone.
  */
  useEffect(() => {
    const nav = navRef.current;
    if (!drawerOpen || !nav) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target;
      if (target instanceof Element && nav.contains(target) && target.closest("a")) {
        returnFocusRef.current = false;
        setNavOpen(false);
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [drawerOpen]);

  /*
    ── A DISCLOSURE, NOT AN ARIA MENU ──
    This claimed role="menu" until 28 Nov 2026 without any of what a menu
    promises a screen-reader user: arrow keys, Home/End, focus moved into it.
    Half an ARIA menu is worse than none, because the role tells the user
    which keys to press and then they do nothing. It is now a button with
    aria-expanded controlling a group of ordinary links and buttons, which
    Tab already walks.

    Escape closes it and puts focus back on the button, which a focused item
    inside would otherwise take with it as the group unmounts. A click
    elsewhere closes it without moving focus: the click has put it somewhere.
  */
  useDismiss(
    menuOpen,
    () => {
      const hadFocus = menuRef.current?.contains(document.activeElement) ?? false;
      setMenuOpen(false);
      if (hadFocus) accountBtnRef.current?.focus();
    },
    menuRef,
  );

  // The inbox is the list and every thread opened from it.
  const inInbox = pathname === "/inbox" || pathname.startsWith("/tickets/");
  // The Newsletter page, the composer, and one person's page from its People
  // tab (/subscribers/[id] kept its address).
  const newsletterActive =
    pathname.startsWith("/newsletters") || pathname.startsWith("/subscribers");



  return (
    <>
      {/* Phone and tablet top bar. Hidden above 1024px by globals.css. On a
          thread route a PHONE hides it (mail.css, data-thread): the thread
          has its own header with a back button, and 56px of extra chrome is
          a lot of a 390px screen. A tablet keeps it, because the burger is
          its only way to the navigation. */}
      <header
          className="pb-topbar pbm-topbar"
          data-thread={pathname.startsWith("/tickets/") || undefined}
        >
          {/*
            Three divs used to draw this: 15px wide, 1.8px tall, stacked with
            a gap. At that size a CSS box lands on fractional device pixels and
            the bars render at inconsistent weights — which is what made it
            look wrong next to icons that are all stroked SVG.
          */}
          <button
            ref={burgerRef}
            type="button"
            className="pbm-burger"
            onClick={() => setNavOpen(true)}
            aria-label="Open navigation"
            aria-expanded={drawerOpen}
          >
            <Icon name="menu" size={18} strokeWidth={2} />
          </button>
          <div className="pbm-topbar-text">
            <div className="pbm-topbar-name">{workspaceName}</div>
            <div className="pbm-topbar-sub">
              {isAdmin ? "viewing as admin" : "postbox"}
            </div>
          </div>
        </header>

      {drawerOpen && (
        <div className="pb-scrim" onClick={() => closeNav(true)} aria-hidden />
      )}

      <nav
        ref={navRef}
        className="pb-sidebar pbm-nav"
        data-open={drawerOpen}
        // Closed on a phone: out of the tab order and the accessibility tree.
        // Never on desktop, where this is the visible column.
        inert={phone && !drawerOpen}
        aria-label="Mail folders"
      >
        {/*
          NO CLOSE BUTTON. Tapping anywhere outside the drawer closes it, and
          so does Escape, and so does following any link inside it — three ways
          out already.

          It also looked wrong, which is what surfaced it: the button is
          inline-flex inside a flex column, so it stretched to the full width
          of the drawer and rendered as a long empty bar with a small cross at
          its left end. It read as a broken input rather than as a control.
        */}
        <div className="pbm-brand">
          <span className="pbm-brand-mark">
            <BrandMark size={20} />
          </span>
          <span className="pbm-brand-name">{workspaceName}</span>
        </div>

        {isAdmin && (
          <Link prefetch={false} href="/admin" className="pbm-admin-link">
            All clients
          </Link>
        )}

        {/*
          ── THREE ROWS ──
          Jordan, 18 Nov 2026, from a mockup: the dashboard was "too
          complicated". Eleven folders, a More/Less group and a Labels block
          became Inbox (To reply and Done are tabs on the list), Newsletter
          and Settings. Subscribers was a fourth row until 19 Nov 2026; it is
          the Newsletter page's People tab now.
        */}
        <div className="pbm-folders">
          <Link prefetch={false}
            href="/inbox"
            className="pbm-folder"
            data-active={inInbox}
            aria-current={inInbox ? "page" : undefined}
          >
            <Icon name="mail" size={18} />
            <span className="pbm-folder-label">Inbox</span>
            {/* What is waiting on a reply, the number the list's "To reply"
                tab shows. Read as "Inbox, 12 to reply" rather than
                "Inbox12" (NVDA, 2 Dec 2026): the row is a flex row, Chrome
                drops a space between flex items from what it reads out, and
                a hidden no-break space is kept. The hidden words say what
                the number counts, which the screen shows by position only. */}
            <span className="pbm-sr">,&nbsp;</span>
            <span className="pbm-folder-count">{counts.inbox}</span>
            <span className="pbm-sr">&nbsp;to reply</span>
          </Link>
          <Link prefetch={false}
            href="/newsletters"
            className="pbm-folder"
            data-active={newsletterActive}
            aria-current={newsletterActive ? "page" : undefined}
          >
            <Icon name="news" size={18} />
            <span className="pbm-folder-label">Newsletter</span>
          </Link>
          {/* No Subscribers row since 19 Nov 2026: the people who signed up
              are the People tab on the Newsletter page, as in the mockup. */}
          {/*
            Settings is a row again (it was only in the account menu from
            26 Sep 2026, when the column was long). The mockup has it here,
            and the account menu no longer repeats it.

            Inside Settings its sections hang under it — the 20 Nov 2026
            settings designs ("Settings idea 3"), on Jordan's call — so a
            section is chosen here rather than from a strip of tabs at the top
            of every settings page. They appear only while you are IN Settings;
            everywhere else this is one row. The row then reads as open rather
            than selected: the selected thing is the section under it.

            Sections come from lib/settings-sections.ts, the same list the
            in-page tabs read, so the two cannot disagree.
          */}
          <Link prefetch={false}
            href="/settings"
            className="pbm-folder"
            data-open={settingsSection ? "true" : undefined}
          >
            <Icon name="settings" size={18} />
            <span className="pbm-folder-label">Settings</span>
          </Link>
          {settingsSection && (
            <ul className="pbm-subnav" aria-label="Settings sections">
              {SETTINGS_SECTIONS.map((s) => {
                const active = s.key === settingsSection.key;
                return (
                  <li key={s.key}>
                    <Link prefetch={false}
                      href={s.href}
                      className="pbm-subnav-item"
                      data-active={active}
                      aria-current={active ? "page" : undefined}
                    >
                      {s.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="pbm-nav-spacer" />

        {/* Account + sign out. The design has no such block, but sign-out has
            to stay reachable from the shell. */}
        <div className="pbm-account" ref={menuRef}>
          <button
            ref={accountBtnRef}
            type="button"
            className="pbm-account-btn"
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-controls="pbm-account-menu"
            aria-label={`Account menu for ${userLabel}`}
          >
            <span className="pbm-avatar" aria-hidden>
              {initials(userLabel)}
            </span>
            <span className="pbm-account-text">
              <span className="pbm-account-name">{userLabel}</span>
              {(isAdmin || role) && (
                <span className="pbm-account-role">
                  {isAdmin ? "Admin" : role === "owner" ? "Owner" : "Team member"}
                </span>
              )}
            </span>
            <OverflowIcon size={15} />
          </button>
          {menuOpen && (
            <div className="pbm-menu" id="pbm-account-menu">
              {/*
                Help inside the app (3.3.5, AAA): the FAQ and a way to reach
                a person, beside Report a bug. Until 28 Nov 2026 a signed-in
                client had no route to either without signing out.
              */}
              {/*
                The setup checklist, always reachable (28 Nov 2026): it sits
                in the inbox's empty pane, which a phone never shows, and
                "Don't show this again" hid it in that browser for good.
              */}
              <Link prefetch={false} href="/getting-started" className="pbm-menu-item">
                Getting started
              </Link>
              <Link prefetch={false} href="/faq" className="pbm-menu-item">
                Help &amp; FAQ
              </Link>
              <a href={`mailto:${contactEmail}`} className="pbm-menu-item">
                Email Postbox
              </a>
              <ReportBugItem
                onSelect={() => {
                  setMenuOpen(false);
                  setBugOpen(true);
                }}
              />
              <AuditedSignOutButton className="pbm-menu-item pbm-menu-item--danger">
                Sign out
              </AuditedSignOutButton>
            </div>
          )}
          {/*
            The menu row that opened this is gone by the time showModal()
            records what to give focus back to, so the dialog's own restore
            finds nothing and focus fell to <body>. It goes to the account
            button instead, the control the person reached it through.
          */}
          <ReportBugModal
            open={bugOpen}
            onClose={() => {
              setBugOpen(false);
              accountBtnRef.current?.focus();
            }}
          />
        </div>

        {/*
          Every word of this comes from lib/trial.ts planCard(), which reads
          the workspace's actual entitlement. Nothing about plans is written
          here, because the version that was hard-coded went stale — it spent
          weeks telling people billing did not exist while /settings/billing,
          checkout and the Stripe webhook all worked.

          Omitted entirely when entitlement could not be read. A billing card
          that has to guess is worse than no billing card.
        */}
        {billing && (
          <aside className="pbm-pro" data-urgent={billing.urgent || undefined}>
            <p className="pbm-pro-title">{billing.title}</p>
            <p className="pbm-pro-body">{billing.body}</p>
            {/* A link, not a button. The old one was a disabled <button> with
                nowhere to go; this is the same destination the trial banner
                sends people to, so the two cannot disagree. */}
            <ButtonLink wide href="/settings/billing">
              {billing.cta}
            </ButtonLink>
          </aside>
        )}
      </nav>

    </>
  );
}

