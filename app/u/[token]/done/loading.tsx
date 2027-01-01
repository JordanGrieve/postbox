import CardSkeleton from "@/components/skeletons/CardSkeleton";

/**
 * The “you are unsubscribed” page.
 *
 * Why these public pages carry a skeleton at all, when most of them render
 * instantly on a first load: components/skeletons/CardSkeleton.tsx.
 */
export default function Loading() {
  return (
    <CardSkeleton
      prefix="u"
      title="You’re unsubscribed."
      paragraphs={[
        "We’ve recorded it. You won’t receive marketing email from this sender again unless you sign up again and confirm it yourself. Re-importing your address won’t undo it.",
        "Anything already handed to the mail provider may still arrive — that can take a little while to clear.",
      ]}
      fine="Replies to any support conversation you started are separate and are not affected."
      label="Loading"
    />
  );
}
