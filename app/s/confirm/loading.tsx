import CardSkeleton from "@/components/skeletons/CardSkeleton";

/**
 * The confirm-your-subscription page, reached from the email link.
 *
 * Why these public pages carry a skeleton at all, when most of them render
 * instantly on a first load: components/skeletons/CardSkeleton.tsx.
 */
export default function Loading() {
  return (
    <CardSkeleton
      prefix="s"
      title="Confirm your subscription"
      paragraphs={["Press the button to confirm you want to receive these emails. This is the last step."]}
      button="Yes, subscribe me"
      fine="Nothing happens until you press it — if you opened this by accident, just close the tab."
      label="Loading"
    />
  );
}
