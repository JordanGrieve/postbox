import CardSkeleton from "@/components/skeletons/CardSkeleton";

/**
 * The “check your inbox” page, after a signup is submitted.
 *
 * Why these public pages carry a skeleton at all, when most of them render
 * instantly on a first load: components/skeletons/CardSkeleton.tsx.
 */
export default function Loading() {
  return (
    <CardSkeleton
      prefix="s"
      title="Almost there — check your inbox"
      paragraphs={[
        "We’ve sent you an email with a confirmation link. You won’t receive anything until you press it.",
        "If it hasn’t arrived in a few minutes, check your spam folder. You can close this tab.",
      ]}
      fine="Didn’t mean to sign up? Do nothing. Without that press, nothing is stored and you stay off the list."
      label="Loading"
    />
  );
}
