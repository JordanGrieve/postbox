"use client";

import { ButtonLink } from "@/components/Button";
import { useSignedIn } from "@/lib/use-signed-in";

/**
 * The public navigation's buttons, in the bar and in the phone menu: Sign in
 * and the trial, or the way back for somebody who already has an account.
 *
 * Help, pricing and contact are public pages, reached from the signed-in menu
 * too. Jordan, 2 Jan 2027: "the nav bar should change to say dashboard because
 * they are already logged in".
 *
 * The trial's words are passed in, as in MarketingMenu: lib/marketing-copy is
 * server-only.
 */
export default function AccountActions({
  trialHref,
  trialLabel,
  onClick,
}: {
  trialHref: string;
  trialLabel: string;
  onClick?: () => void;
}) {
  if (useSignedIn()) {
    return (
      <ButtonLink href="/inbox" onClick={onClick}>
        Dashboard
      </ButtonLink>
    );
  }
  return (
    <>
      <ButtonLink variant="secondary" href="/sign-in" onClick={onClick}>
        Sign in
      </ButtonLink>
      {/* The way in, on every page and at every width (21 Nov 2026). The nav
          only offered Sign in, which is for people who already have an
          account. */}
      <ButtonLink href={trialHref} onClick={onClick}>
        {trialLabel}
      </ButtonLink>
    </>
  );
}
