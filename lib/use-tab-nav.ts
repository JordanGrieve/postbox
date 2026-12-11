"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * Tabs that are links, and that answer the tap at once.
 *
 * A tab that only changes the query string (/newsletters?tab=people,
 * /inbox?folder=closed) never shows loading.tsx, and our links are not
 * prefetched (ENGINEERING §9), so nothing moved on screen until the server
 * had answered. Jordan, 10 Dec 2026: "when changing tab it's very slow".
 *
 * `shown` is the tab to draw as selected: the tapped one straight away, then
 * whatever the page says once the navigation lands. If it fails, React puts
 * the old tab back. `switching` is true in between; draw a skeleton then.
 *
 * Give `go` to the Link's onNavigate, not onClick: Next calls it only for a
 * real in-app navigation, so cmd-click and "open in new tab" are untouched.
 */
export function useTabNav<T>(current: T) {
  const router = useRouter();
  const [shown, show] = useOptimistic(current);
  const [, startTransition] = useTransition();

  const go = (tab: T, href: string) => (event: { preventDefault: () => void }) => {
    // The same push the Link would have made, inside our own transition, so
    // the optimistic tab lasts exactly as long as the navigation.
    event.preventDefault();
    startTransition(() => {
      show(tab);
      router.push(href);
    });
  };

  return { shown, switching: shown !== current, go };
}
