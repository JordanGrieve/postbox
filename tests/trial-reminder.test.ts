import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRIAL_DAYS } from "@/lib/pricing";
import { extendedTrialStart } from "@/lib/trial";
import {
  dueTrialReminder,
  type TrialReminderCandidate,
} from "@/lib/trial-reminder";

/**
 * Trial-ending emails, 7 days and 1 day before the end (28 Nov 2026).
 *
 * Until then only an in-app banner warned anybody, and only somebody who
 * signed in during the last week saw it. The properties that matter: never a
 * paid or comped workspace, at most once per milestone, and correct after an
 * operator extends the trial — which moves trialStartedAt, so the end date.
 */

const DAY = 24 * 60 * 60 * 1000;
const now = new Date(Date.UTC(2026, 11, 1, 9, 0));

/** A trial ending `days` days (plus a few hours) after `now`. */
function trialEnding(days: number, extra: Partial<TrialReminderCandidate> = {}) {
  const end = now.getTime() + days * DAY - 5 * 3600_000;
  return {
    id: 3,
    name: "Open Door Bakery",
    plan: "trial",
    trialStartedAt: new Date(end - TRIAL_DAYS * DAY),
    ownerEmail: "emma@opendoorbakery.co.uk",
    pending: false,
    memberCount: 1,
    ...extra,
  } satisfies TrialReminderCandidate;
}

describe("which notice is due", () => {
  it("none with more than a week left", () => {
    expect(dueTrialReminder(trialEnding(9), now)).toBeNull();
  });

  it("the 7-day notice with a week left", () => {
    expect(dueTrialReminder(trialEnding(7), now)).toMatchObject({
      milestone: 7,
      daysLeft: 7,
      metric: "trial_notice_7d",
      to: "emma@opendoorbakery.co.uk",
    });
  });

  it("still the 7-day notice a few days late, if the job missed a day", () => {
    expect(dueTrialReminder(trialEnding(5), now)?.milestone).toBe(7);
  });

  it("the 1-day notice on the last day, and only that one", () => {
    expect(dueTrialReminder(trialEnding(1), now)).toMatchObject({
      milestone: 1,
      metric: "trial_notice_1d",
    });
  });

  it("none once the trial has ended", () => {
    expect(dueTrialReminder(trialEnding(0), now)).toBeNull();
    expect(dueTrialReminder(trialEnding(-3), now)).toBeNull();
  });
});

describe("who never gets one", () => {
  it("a paid or comped workspace", () => {
    expect(dueTrialReminder(trialEnding(7, { plan: "growth" }), now)).toBeNull();
    expect(dueTrialReminder(trialEnding(1, { plan: "starter" }), now)).toBeNull();
  });

  it("a workspace nobody has signed in to: its clock restarts at the first sign-in", () => {
    expect(dueTrialReminder(trialEnding(7, { pending: true }), now)).toBeNull();
    expect(dueTrialReminder(trialEnding(7, { memberCount: 0 }), now)).toBeNull();
  });

  it("a workspace with no owner address", () => {
    expect(dueTrialReminder(trialEnding(7, { ownerEmail: null }), now)).toBeNull();
  });
});

describe("the once-only key follows the end date", () => {
  it("is the same every day of the window, so the notice goes once", () => {
    const w = trialEnding(7);
    const tomorrow = new Date(now.getTime() + DAY);
    expect(dueTrialReminder(w, now)?.period).toBe(dueTrialReminder(w, tomorrow)?.period);
  });

  it("changes when an operator extends the trial, so the new end is told too", () => {
    const w = trialEnding(5);
    const before = dueTrialReminder(w, now)!;
    // +7 days: twelve left, nothing due today…
    const extended = { ...w, trialStartedAt: extendedTrialStart(w.trialStartedAt, 7, now) };
    expect(dueTrialReminder(extended, now)).toBeNull();
    // …and five days on, the 7-day notice for the NEW end, under a new key.
    const later = dueTrialReminder(extended, new Date(now.getTime() + 5 * DAY))!;
    expect(later.milestone).toBe(7);
    expect(later.period).not.toBe(before.period);
  });
});

/* ── The store: claim, send, and give back on failure ── */

const h = vi.hoisted(() => ({
  claims: new Set<string>(),
  send: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/config", () => ({
  APP_URL: "https://postbox.test",
  EMAIL_FROM_ADDRESS: "replies@postbox.test",
  PUBLIC_CONTACT_EMAIL: "hello@postbox.test",
}));
vi.mock("@/lib/email", () => ({ sendTrialEndingEmail: h.send }));
vi.mock("@/db", () => {
  // usage_counters' unique index, in a Set: a second insert of the same key
  // returns no row, as ON CONFLICT DO NOTHING RETURNING does.
  const key = (v: { workspaceId: number; metric: string; period: string }) =>
    `${v.workspaceId}|${v.metric}|${v.period}`;
  let pending: { workspaceId: number; metric: string; period: string } | null = null;
  return {
    db: {
      insert: () => ({
        values: (v: { workspaceId: number; metric: string; period: string }) => {
          pending = v;
          return {
            onConflictDoNothing: () => ({
              returning: async () => {
                const k = key(pending!);
                if (h.claims.has(k)) return [];
                h.claims.add(k);
                return [{ id: 1 }];
              },
            }),
          };
        },
      }),
      delete: () => ({
        where: async () => {
          if (pending) h.claims.delete(key(pending));
        },
      }),
    },
  };
});

const { sendTrialReminders } = await import("@/lib/trial-reminder-store");

describe("sendTrialReminders", () => {
  beforeEach(() => {
    h.claims.clear();
    h.send.mockReset();
  });

  it("sends a due notice once, however many times the job runs", async () => {
    h.send.mockResolvedValue({ sent: true });
    const w = [trialEnding(7)];
    expect(await sendTrialReminders(w, now)).toEqual({ due: 1, sent: 1, failed: 0 });
    expect(await sendTrialReminders(w, new Date(now.getTime() + DAY))).toEqual({
      due: 1,
      sent: 0,
      failed: 0,
    });
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "emma@opendoorbakery.co.uk",
        daysLeft: 7,
        billingUrl: "https://postbox.test/settings/billing",
        replyTo: "hello@postbox.test",
      }),
    );
  });

  it("gives the claim back when the send fails, so tomorrow tries again", async () => {
    h.send.mockResolvedValueOnce({ sent: false, error: "rate limited" });
    h.send.mockResolvedValueOnce({ sent: true });
    const w = [trialEnding(7)];
    expect(await sendTrialReminders(w, now)).toEqual({ due: 1, sent: 0, failed: 1 });
    expect(await sendTrialReminders(w, now)).toEqual({ due: 1, sent: 1, failed: 0 });
  });

  it("sends nothing to a paid workspace on its last trial day", async () => {
    h.send.mockResolvedValue({ sent: true });
    await sendTrialReminders([trialEnding(1, { plan: "business" })], now);
    expect(h.send).not.toHaveBeenCalled();
  });
});
