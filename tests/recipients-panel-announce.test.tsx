// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import RecipientsPanel from "../app/(dashboard)/newsletters/RecipientsPanel";
import type { QueueState } from "../app/(dashboard)/newsletters/composer-model";

/**
 * The recipients step's error (28 Nov 2026 review).
 *
 * When adding or removing a newsletter's recipients failed, the reason was a
 * role="alert" paragraph that mounted already holding its text. Screen
 * readers announce a change inside a live region they know about, and often
 * say nothing about one that arrives with its words, so a failed add could go
 * unheard. It goes through components/LiveRegion.tsx now: the region is in
 * the page before anything fails, and the failure is a change inside it.
 */

afterEach(cleanup);

function panel(queue: QueueState) {
  return (
    <RecipientsPanel
      savedId={7}
      status="draft"
      dirty={false}
      recipientCount={3}
      queue={queue}
      chasing={false}
      onQueue={() => {}}
      onDiscard={() => {}}
    />
  );
}

const alerts = () => [...document.querySelectorAll('[role="alert"]')];

describe("a failed add or remove of recipients", () => {
  it("is said from an alert region that was already in the page", () => {
    const { rerender } = render(panel({ kind: "idle" }));
    const before = alerts();
    expect(before.length, "no alert region before anything failed").toBeGreaterThan(0);
    expect(before.every((a) => (a.textContent ?? "") === "")).toBe(true);

    rerender(panel({ kind: "error", message: "Couldn’t remove these recipients." }));

    const spoken = alerts().filter((a) => /Couldn’t remove these recipients/.test(a.textContent ?? ""));
    expect(spoken).toHaveLength(1);
    expect(before, "the alert mounted together with its text").toContain(spoken[0]);
    expect(spoken[0]!.className).toBe("nl-error");
  });

  it("goes quiet again once the next attempt starts", () => {
    const { rerender } = render(panel({ kind: "error", message: "Couldn’t reach the server." }));
    rerender(panel({ kind: "working" }));
    expect(alerts().every((a) => (a.textContent ?? "") === "")).toBe(true);
  });
});
