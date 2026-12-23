import { describe, it, expect } from "vitest";
import {
  CAMPAIGN_NAME_MAX,
  copyCampaignName,
  parseCampaignInput,
} from "../lib/newsletter";

/**
 * The name a duplicated newsletter gets. What the copy carries, and what it
 * leaves behind, is tests/db/campaign-lifecycle.test.ts.
 */

describe("the name a copy gets", () => {
  /** The validator the composer itself uses. */
  function accepts(name: string): boolean {
    return parseCampaignInput({
      name,
      subject: "Subject",
      body: "Body",
      templateKey: "postcard",
    }).ok;
  }

  it("marks the copy", () => {
    expect(copyCampaignName("Saturday hours")).toBe("Saturday hours (copy)");
  });

  it("does not stack suffixes when a copy is copied", () => {
    // The third attempt at a subject line is the normal case, and a naive
    // append reaches "Sale (copy) (copy) (copy)" by then.
    const once = copyCampaignName("Sale");
    const twice = copyCampaignName(once);
    const thrice = copyCampaignName(twice);
    expect(twice).toBe("Sale (copy)");
    expect(thrice).toBe("Sale (copy)");
  });

  it("produces a name the product will actually save", () => {
    /*
     * The one that would ship broken. A name already at the limit, suffixed,
     * is over it — and the validator that accepted the original then refuses
     * the copy, so the button appears to work and the next save fails.
     */
    const atLimit = "x".repeat(CAMPAIGN_NAME_MAX);
    expect(accepts(atLimit), "the fixture is not actually at the limit").toBe(true);

    const copied = copyCampaignName(atLimit);
    expect(copied.length).toBeLessThanOrEqual(CAMPAIGN_NAME_MAX);
    expect(copied.endsWith(" (copy)")).toBe(true);
    expect(accepts(copied), `"${copied}" cannot be saved`).toBe(true);
  });

  it("still names an untitled campaign something", () => {
    // `name` is notNull and a blank one exists — typed, then cleared. A copy
    // called " (copy)" is worse than one called "Untitled (copy)".
    expect(copyCampaignName("")).toBe("Untitled (copy)");
    expect(copyCampaignName("   ")).toBe("Untitled (copy)");
  });
});
