import { describe, it, expect } from "vitest";
import { checkInFailedMessage, promotionCheckIn, stagingCheckIn } from "../lib/subscriber-import";

/**
 * The two counts an import must pass (Jordan, 30 Nov 2026: "they send a
 * hundred, we first count 100, then compare, and if it all counts, then we
 * put it through"). lib/subscriber-import-store.ts reads the numbers; these
 * are the rules that decide.
 */

describe("check-in 1: held, before anything reaches subscribers", () => {
  it("passes when a hundred approved are a hundred held", () => {
    expect(stagingCheckIn({ approved: 100, toStage: 100, staged: 100 })).toEqual({ ok: true });
  });

  it("stops when one went missing on the way in", () => {
    const c = stagingCheckIn({ approved: 100, toStage: 100, staged: 99 });
    expect(c).toEqual({ ok: false, reason: "staging: counted 99 held for 100 approved" });
  });

  it("stops when more are held than were approved", () => {
    expect(stagingCheckIn({ approved: 100, toStage: 100, staged: 101 }).ok).toBe(false);
  });

  it("stops when the write was handed a different number from the preview", () => {
    expect(stagingCheckIn({ approved: 100, toStage: 98, staged: 100 })).toEqual({
      ok: false,
      reason: "staging: 98 rows to write for 100 approved",
    });
  });

  it("passes an empty import: nothing approved, nothing held", () => {
    expect(stagingCheckIn({ approved: 0, toStage: 0, staged: 0 })).toEqual({ ok: true });
  });
});

describe("check-in 2: moved, before the batch is marked complete", () => {
  it("passes when all hundred moved and are counted back", () => {
    expect(promotionCheckIn({ staged: 100, inserted: 100, linked: 100, accounted: 100 })).toEqual({ ok: true });
  });

  it("passes when two signed up or unsubscribed in between, and are accounted for", () => {
    // The move leaves them alone on purpose; they are still somewhere.
    expect(promotionCheckIn({ staged: 100, inserted: 98, linked: 98, accounted: 100 })).toEqual({ ok: true });
  });

  it("stops when the move's own report and the count back disagree", () => {
    expect(promotionCheckIn({ staged: 100, inserted: 100, linked: 99, accounted: 100 })).toEqual({
      ok: false,
      reason: "move: reported 100 added, counted 99",
    });
  });

  it("stops when a held person is neither a subscriber nor suppressed", () => {
    expect(promotionCheckIn({ staged: 100, inserted: 99, linked: 99, accounted: 99 })).toEqual({
      ok: false,
      reason: "move: 99 of 100 held accounted for",
    });
  });

  it("stops when more were added than were held", () => {
    expect(promotionCheckIn({ staged: 100, inserted: 101, linked: 101, accounted: 100 }).ok).toBe(false);
  });

  it("stops on an unreadable count, which the store reads as -1", () => {
    expect(promotionCheckIn({ staged: 100, inserted: 100, linked: -1, accounted: -1 }).ok).toBe(false);
    expect(stagingCheckIn({ approved: 100, toStage: 100, staged: -1 }).ok).toBe(false);
  });
});

it("tells the client nothing changed, and where to go", () => {
  const m = checkInFailedMessage("hello@postbox.help");
  expect(m).toMatch(/nobody was added and nothing has changed/);
  expect(m).toContain("hello@postbox.help");
});
