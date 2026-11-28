import Link from "next/link";
import type { OnboardingProgress } from "@/lib/onboarding";
import { StepAddress } from "./OnboardingChecklist";
import "./onboarding.css";

/**
 * The setup checklist on a phone: the next step, at the top of the list.
 *
 * ── WHY PHONES NEEDED THEIR OWN ──
 * On a desktop the checklist fills the empty conversation pane beside the
 * list. Below 768px that pane is not drawn at all (`data-hide-mobile`), so
 * until 28 Nov 2026 somebody who signed up on a phone never saw a single
 * setup step.
 *
 * The full list above the conversations would push them a screen down for
 * as long as setup is unfinished, which on a busy inbox is the wrong trade.
 * So a phone gets one card: how far along they are, the one thing to do
 * next, and a link to every step on /getting-started. It goes once the
 * required steps are done, like the desktop list, and "Don't show this
 * again" (OnboardingDismiss) hides both.
 *
 * Hidden above 768px by onboarding.css, where the pane does this job.
 */
export default function OnboardingNext({
  progress,
}: {
  progress: OnboardingProgress;
}) {
  const { next, done, total } = progress;
  if (!next) return null;

  return (
    <section className="pbo-next" aria-labelledby="pbo-next-title">
      <h2 className="pbo-next-title" id="pbo-next-title">
        Get set up
        <span className="pbo-next-count">
          {" "}
          · {done} of {total} done
        </span>
      </h2>
      <p className="pbo-next-step">{next.title}</p>
      <p className="pbo-detail">{next.detail}</p>
      {next.address && <StepAddress value={next.address} />}
      <div className="pbo-next-actions">
        <Link
          prefetch={false}
          className="pbo-go"
          href={next.href}
          aria-label={`Do it: ${next.title}`}
        >
          Do it
        </Link>
        <Link prefetch={false} className="pbo-all" href="/getting-started">
          See every step
        </Link>
      </div>
    </section>
  );
}
