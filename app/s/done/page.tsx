import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "You're subscribed",
  robots: { index: false, follow: false },
};

/**
 * The end of the signup flow.
 *
 * ── IT SAYS THE SAME THING TO EVERYONE ──
 * Reached after a verified confirmation, whatever the write actually did:
 * newly subscribed, already subscribed, or blocked by a suppression and
 * therefore not subscribed at all. confirmSubscription() reports which, and
 * app/api/subscribe-confirm logs it — but none of it is rendered.
 *
 * The suppression case is the one that matters. Somebody who reported this
 * sender for spam stays blocked, and somebody who unsubscribed stays blocked
 * until they press the link we email them; saying so on this page would tell
 * whoever filled in the form that the address is known to us and what its
 * standing is. So the line about unsubscribing is shown to everybody, and
 * says "if".
 *
 * Reads nothing, so there is nothing here to leak or to time.
 */
export default function SubscriptionDonePage() {
  return (
    <div className="s-card">
      <h1>
        <span className="s-ok">You&rsquo;re subscribed</span>
      </h1>
      {/*
        "Your address is confirmed" was true when a click on an emailed link
        was the only way to reach this page. Single opt-in lands here too now,
        where nothing was confirmed and saying so would be a small lie on the
        one page that tells somebody what just happened to them. This sentence
        is true either way.
      */}
      <p>
        That&rsquo;s it &mdash; you&rsquo;re on the list and you&rsquo;ll
        receive the newsletter from here on.
      </p>
      <p>
        Unsubscribed from it before? If we&rsquo;ve emailed you a link you
        haven&rsquo;t pressed yet, press it to start getting the newsletter
        again.
      </p>
      <p className="s-fine" style={{ marginBottom: 0 }}>
        Every email includes an unsubscribe link, and it works with one press.
        You can close this tab.
      </p>
    </div>
  );
}
