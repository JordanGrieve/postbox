// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import SchedulePanel from "../app/(dashboard)/newsletters/SchedulePanel";
import type { RecipientBreakdown } from "../lib/campaign-send";
import type { ArmTarget, ScheduleState } from "../app/(dashboard)/newsletters/composer-model";

/**
 * "Send now" asks first, and the panel's results are announced (28 Nov 2026).
 *
 * Send now runs the first batch inside the request: real people are emailed
 * before the response comes back, and an email cannot be recalled. It was one
 * click (3.3.6). Scheduling a later time stays one click, because Cancel
 * undoes it until it fires.
 *
 * The test-send and schedule results used to mount with their role="status",
 * which screen readers often do not announce; their regions are now there
 * before anything happens.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const recipients = {
  queued: 240,
  sent: 0,
  delivered: 0,
  bounced: 0,
  complained: 0,
  failed: 0,
  unanswered: 0,
} satisfies RecipientBreakdown;

const armed = {
  kind: "armed",
  immediate: true,
  sent: {
    campaigns: 1,
    claimed: 75,
    delivered: 75,
    failed: 0,
    suppressed: 0,
    completed: 0,
    errored: 0,
    putBack: 0,
    more: true,
  },
} satisfies ScheduleState;

function panel(onArm: (t: ArmTarget) => void, schedule: ScheduleState = { kind: "idle" }) {
  return render(
    <SchedulePanel
      savedId={22}
      status="draft"
      dirty={false}
      recipientCount={240}
      scheduledAtIso={null}
      recipientsPerSweep={75}
      health={null}
      recipients={recipients}
      abort={{ kind: "idle" }}
      onAbort={() => {}}
      requeue={{ kind: "idle" }}
      onRequeue={() => {}}
      schedule={schedule}
      onScheduleReset={() => {}}
      onArm={onArm}
      onCancelSchedule={() => {}}
      steps={[]}
      ready
      onFix={() => {}}
      canSendLegally
      viewerEmail="owner@example.com"
    />,
  );
}

describe("Send now", () => {
  it("sends nothing on the first press; it asks, naming how many people", () => {
    const onArm = vi.fn();
    panel(onArm);
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    expect(onArm, "Send now went out on one click").not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Send this campaign now?");
    expect(dialog.textContent).toContain("240 people");
  });

  it("sends once the person confirms", () => {
    const onArm = vi.fn();
    panel(onArm);
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    const dialog = screen.getByRole("dialog");
    const yes = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Send now");
    expect(yes, "no confirm button in the dialog").toBeTruthy();
    fireEvent.click(yes!);
    expect(onArm).toHaveBeenCalledTimes(1);
    expect(onArm).toHaveBeenCalledWith({ ok: true, iso: null });
  });

  it("Not yet sends nothing", () => {
    const onArm = vi.fn();
    panel(onArm);
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    fireEvent.click(screen.getByRole("button", { name: "Not yet" }));
    expect(onArm).not.toHaveBeenCalled();
  });
});

describe("the panel's results", () => {
  it("the test-send result is said from a region that was already there", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ transmitted: true }), { status: 200 })));
    const { container } = panel(vi.fn());
    const before = [...container.querySelectorAll('[role="status"]')];
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send me a test first" }));
    });
    const spoken = [...container.querySelectorAll('[role="status"]')].find((r) =>
      /owner@example\.com/.test(r.textContent ?? ""),
    );
    expect(spoken, "the test-send result was not said").toBeTruthy();
    expect(before).toContain(spoken);
  });

  it("the send result is said from a region that was there before it", () => {
    const { container, rerender } = panel(vi.fn());
    const before = [...container.querySelectorAll('[role="status"]')];
    rerender(
      <SchedulePanel
        savedId={22}
        status="draft"
        dirty={false}
        recipientCount={240}
        scheduledAtIso={null}
        recipientsPerSweep={75}
        health={null}
        recipients={recipients}
        abort={{ kind: "idle" }}
        onAbort={() => {}}
        requeue={{ kind: "idle" }}
        onRequeue={() => {}}
        schedule={armed}
        onScheduleReset={() => {}}
        onArm={() => {}}
        onCancelSchedule={() => {}}
        steps={[]}
        ready
        onFix={() => {}}
        canSendLegally
        viewerEmail="owner@example.com"
      />,
    );
    const spoken = [...container.querySelectorAll('[role="status"]')].find((r) =>
      /75 sent just now/.test(r.textContent ?? ""),
    );
    expect(spoken, "the send result was not said").toBeTruthy();
    expect(before).toContain(spoken);
  });
});
