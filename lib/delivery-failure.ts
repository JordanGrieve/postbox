/**
 * Why a campaign send failed, and whether it is worth trying again.
 *
 * ── WHY IT HAS ITS OWN FILE ──
 * These two lived in lib/deliver-ses.ts, where they were written, and the
 * Resend deliverer imported them from there — so deleting the SES adapter on
 * 14 Sep 2026 took the retry rule of the ONLY live provider with it. Nothing
 * about either is Amazon's: a failure is throttled, transient, paused,
 * suppressed or permanent whoever refused it, and the question "may a sweep
 * retry this?" has the same answer either way.
 *
 * Pure, and importing nothing. It is shared vocabulary between a deliverer and
 * the sweep that retries after it, and vocabulary that lives inside one
 * implementation is vocabulary the next implementation quietly redefines.
 */

export type DeliveryFailureKind =
  | "throttled"
  | "transient"
  | "paused"
  | "suppressed"
  | "permanent";

/**
 * The ONLY kinds a retry sweep may act on.
 *
 * Written as an allowlist, not a denylist of the bad ones. A failure kind added
 * later defaults to "do not retry", which is the direction that fails safe: the
 * cost of not retrying a retryable message is one lost email, and the cost of
 * retrying a hard bounce is deliverability damage for every tenant.
 */
export function isRetryableFailure(kind: DeliveryFailureKind): boolean {
  return kind === "throttled" || kind === "transient";
}

/**
 * What a failure means for the person it was addressed to (28 Dec 2026).
 *
 * Until then every failure wrote the recipient off, so a spent daily limit or
 * a provider outage halfway through a newsletter dropped everybody left, and
 * the campaign was marked sent.
 *
 *   - `not_accepted`: the provider said no to US, not to them. Nothing left,
 *     so they go back in the queue and nobody can be mailed twice.
 *   - `unknown`: no answer, or a server error. It may have gone. They go back
 *     too, but only for as long as the provider still recognises the repeat
 *     (AMBIGUOUS_RETRY_HOURS).
 *   - `refused`: about this address. Never tried again.
 */
export type FailureOutcome = "not_accepted" | "unknown" | "refused";

const OUTCOMES = {
  throttled: "not_accepted",
  paused: "not_accepted",
  transient: "unknown",
  suppressed: "refused",
  permanent: "refused",
} satisfies Record<DeliveryFailureKind, FailureOutcome>;

/**
 * Read off the `kind` a deliverer's error carries. Anything without one is
 * `refused`, the direction that cannot send somebody a second copy.
 */
export function failureOutcome(err: unknown): FailureOutcome {
  if (typeof err !== "object" || err === null || !("kind" in err)) return "refused";
  const kind = err.kind;
  return typeof kind === "string" && Object.hasOwn(OUTCOMES, kind)
    ? OUTCOMES[kind as DeliveryFailureKind]
    : "refused";
}

/**
 * How long after a first try with no clear answer the same message may be
 * tried again. Resend drops a repeat of the same idempotency key for 24 hours
 * (idempotencyKeyFor in lib/deliver-resend.ts); an hour short of that, so a
 * slow pass cannot cross the line. After it, a repeat could be a second copy.
 */
export const AMBIGUOUS_RETRY_HOURS = 23;

/** What the campaign report says about somebody that window ran out on. */
export const AMBIGUOUS_EXPIRED_ERROR =
  "The mail provider never confirmed this one, so it was not tried again: a second try could have been a second copy.";
