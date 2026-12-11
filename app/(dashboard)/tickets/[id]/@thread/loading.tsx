import ConversationSkeleton from "@/components/skeletons/ConversationSkeleton";
import "../../../../skeleton.css";

/**
 * Fallback for the @thread slot ONLY — the conversation and the contact rail.
 *
 * This is the file that fixes the reported flicker. It used to be
 * tickets/[id]/loading.tsx, which sat above the list pane as well and so had
 * to skeleton all three columns; now it is scoped to the slot, and the list
 * pane beside it is left alone. See ../layout.tsx for the measurements.
 *
 * There is no list skeleton in this file, and there must not be. The list is
 * a sibling slot that is not inside this boundary; drawing one here would put
 * a second column next to the real one.
 */
export default function ThreadSlotLoading() {
  return <ConversationSkeleton />;
}
