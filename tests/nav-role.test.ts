import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The role under the name in the account menu comes from the signed-in
 * agent's row (28 Nov 2026). Every non-admin read "Owner" there before,
 * teammates included.
 *
 * The rendering is pinned in tests/account-menu.test.tsx and the dashboard
 * harness; this pins the wiring between them, which no render can see: the
 * viewer carries the agent's role on both of its client paths, and the
 * dashboard layout hands it to the nav.
 */

const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");

describe("the account menu's role is the agent's own", () => {
  it("resolveViewer reads it from the agent row on both client paths", () => {
    const src = read("lib", "viewer.ts");
    expect(src).toContain("agentRole: found.agent.role,");
    expect(src).toContain("agentRole: resolved.agent.role,");
  });

  it("the dashboard layout passes it to the nav", () => {
    const src = read("app", "(dashboard)", "layout.tsx");
    expect(src).toMatch(/const role = viewer\.isAdmin \? null : viewer\.agentRole;/);
    expect(src).toMatch(/<MailNav[\s\S]*?role=\{role\}/);
  });
});
