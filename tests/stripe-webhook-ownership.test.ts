import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The Stripe webhook only writes a workspace's billing from ITS OWN
 * subscription.
 *
 * Until 21 Nov 2026 any subscription event naming the workspace in its
 * metadata was applied, so a second subscription ending dropped a paying
 * workspace to trial (AUDIT-REPORT.md, "Left for later"). Every write in
 * applySubscription is now conditional, in its WHERE, on the workspace
 * having no subscription or this one.
 *
 * Source-level because the route writes to a database the unit suite does
 * not have; it first proves it found the writes, so it cannot pass on none.
 */

const src = readFileSync(
  join(__dirname, "..", "app", "api", "webhooks", "stripe", "route.ts"),
  "utf8",
);
const apply = src.slice(src.indexOf("async function applySubscription"));

describe("app/api/webhooks/stripe applySubscription", () => {
  it("puts that condition on every write to workspaces", () => {
    const writes = apply.split(".update(workspaces)").slice(1);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    for (const w of writes) {
      const at = w.indexOf(".where(");
      expect(at, "the write has a WHERE").toBeGreaterThan(-1);
      expect(w.slice(at, at + 12)).toBe(".where(owns)");
    }
  });

  it("adopts a recognized paid plan, but only retains an unmapped or paused subscription on a trial, or an unmapped one on a beta tester", () => {
    // Unknown or paused subscriptions must not replace an operator comp, but
    // a trial (and, for an unmapped one, a beta tester) must retain the Stripe id so it cannot start a second checkout.
    expect(apply).toMatch(/const canAdoptRecognizedPlan = grants && plan !== null;/);
    expect(apply).toMatch(/const canRetainTrialSubscription = !ended && \(paused \|\| !plan\);/);
    expect(apply).toMatch(
      /canAdoptRecognizedPlan\s*\?\s*or\(\s*and\(\s*isNull\(workspaces\.stripeSubscriptionId\),\s*\.\.\.\(unpaid \? \[ne\(workspaces\.plan, "beta"\)\] : \[\]\),\s*\),\s*eq\(workspaces\.stripeSubscriptionId, sub\.id\),\s*\)/,
    );
    expect(apply).toMatch(
      /canRetainTrialSubscription\s*\?\s*or\(\s*eq\(workspaces\.stripeSubscriptionId, sub\.id\),\s*and\(isNull\(workspaces\.stripeSubscriptionId\), eq\(workspaces\.plan, "trial"\)\)/,
    );
    expect(apply).toMatch(/if \(!plan && grants\)/);
    expect(apply).toMatch(/const grants = !ended && !paused;/);
    expect(apply).toMatch(/const paused = sub\.status === "paused";/);
    expect(apply.indexOf("const grants")).toBeLessThan(apply.indexOf("const owns"));
  });

  it("no longer writes by workspace id alone", () => {
    expect(apply).not.toMatch(/\.where\(eq\(workspaces\.id, workspaceId\)\)/);
  });
});
