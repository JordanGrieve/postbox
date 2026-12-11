import CardSkeleton from "@/components/skeletons/CardSkeleton";

/**
 * The unsubscribe confirmation, reached from a footer link.
 *
 * Why these public pages carry a skeleton at all, when most of them render
 * instantly on a first load: components/skeletons/CardSkeleton.tsx.
 */
export default function Loading() {
  return (
    <CardSkeleton
      prefix="u"
      title="Unsubscribe from these emails?"
      paragraphs={[
        "Press the button and you’ll stop receiving marketing email from the sender who sent you this link.",
      ]}
      button="Unsubscribe me"
      fine="This link is unique to you. Nothing happens until you press the button — if you opened it by accident, just close the tab."
      label="Loading"
    />
  );
}
