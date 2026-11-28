import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Every place tenant mail can leave from asks checkOutbound.
 *
 * ── WHY THIS READS CALL SITES ──
 * The security review of 28 Nov 2026 found the trial ceiling enforced on one
 * send path out of six. Each path that skipped it was valid code: nothing in
 * a type, and nothing in a unit test of the path itself, says "and it must ask
 * first". The one place a forgotten gate is visible is the file that calls the
 * provider without it — the lesson of tests/render-campaign-callers.test.ts —
 * so that is what this reads.
 *
 * It discovers the callers rather than listing them (AGENTS.md, "A guard is
 * only as wide as its input"), and asserts that the discovery found the ones
 * we know about, so an empty search cannot pass.
 */

const DIRS = ["lib", "app"];

/** Calls that put an email in front of the provider. */
const SEND_CALL =
  /\b(sendReplyEmail|sendInviteEmail|sendTrialEndingEmail|createCampaignDeliverer)\(|\bemails\.send\(/;

/**
 * Files that call one of the above and correctly do not ask, each with why.
 * A new entry needs a reason a reviewer would accept.
 */
const EXEMPT: Record<string, string> = {
  // Defines the senders. The gate is the CALLER's job, because only the
  // caller knows which kind of mail it is.
  [join("lib", "email.ts")]: "defines sendReplyEmail, sendInviteEmail and sendTrialEndingEmail",
  // Postbox telling its own client that their trial ends (28 Nov 2026). Not
  // the workspace's mail: a workspace whose sending Postbox has paused must
  // still hear that its trial is ending.
  [join("lib", "trial-reminder-store.ts")]: "Postbox's own notice to its client, not a tenant's",
  // The campaign deliverer. Every recipient reaches it through
  // sendCampaignBatch, which asks once per batch (asserted below).
  [join("lib", "deliver-resend.ts")]: "the campaign deliverer itself",
  [join("lib", "deliver.ts")]: "defines createCampaignDeliverer",
  [join("lib", "campaign-sweep-run.ts")]: "builds the deliverer; sendCampaignBatch asks",
  // Mail Postbox's operators send from the console — invitations to a
  // workspace they just created or approved. Not a tenant's mail.
  [join("app", "(admin)", "admin", "actions.ts")]: "operator mail, not a tenant's",
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** Source with comments removed, so a call named in prose is not a call. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const callers = DIRS.flatMap((d) => sourceFiles(d)).filter((f) => SEND_CALL.test(code(f)));

describe("every tenant send path asks checkOutbound", () => {
  it("the search finds the send paths we know about", () => {
    for (const known of [
      join("lib", "welcome-store.ts"),
      join("lib", "subscribe-store.ts"),
      join("lib", "auto-reply-send.ts"),
      join("app", "api", "tickets", "[id]", "reply", "route.ts"),
      join("app", "api", "campaigns", "[id]", "test-send", "route.ts"),
      join("app", "(dashboard)", "settings", "team", "actions.ts"),
    ]) {
      expect(callers, `${known} no longer matches the search`).toContain(known);
    }
  });

  it("each one asks, unless it is exempt for a stated reason", () => {
    const unasked = callers.filter(
      (f) => !(f in EXEMPT) && !code(f).includes("checkOutbound("),
    );
    expect(unasked, "these send mail without asking checkOutbound first").toEqual([]);
  });

  it("every exemption is still a caller, so the list cannot rot", () => {
    for (const path of Object.keys(EXEMPT)) {
      expect(callers, `${path} is exempt but no longer sends`).toContain(path);
    }
  });

  it("the campaign batch, which the exempt sweep relies on, asks", () => {
    const send = code(join("lib", "campaign-send.ts"));
    const at = send.indexOf("export async function sendCampaignBatch");
    expect(at).toBeGreaterThan(-1);
    const body = send.slice(at, send.indexOf("\nexport ", at + 1));
    expect(body).toContain('checkOutbound(input.workspaceId, "campaign")');
  });
});
