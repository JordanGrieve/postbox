import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Every reason a public form can be refused has words for an operator to read.
 * That a refusal is recorded at all is tests/db/public-forms.test.ts.
 */

const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");

describe("the console can name every rejection reason", () => {
  const sections = read("app", "(admin)", "admin", "sections.tsx");
  const schema = read("db", "schema.ts");

  it("labels rate_limited as a problem, not as machinery working", () => {
    // "Rate limited" describes our defence. This row may mean a real enquiry
    // was lost, so it should read as something to look at.
    expect(sections).toMatch(/rate_limited:\s*"Turned away/);
  });

  it("types the label map by the union, so a new reason cannot go unlabelled", () => {
    /*
      It was Record<string, string>, which meant adding a reason to the schema
      compiled cleanly and rendered the raw enum value to an operator. Typed by
      IngestionFailureReason, the build fails until somebody gives it words —
      the same discipline describeAdminAction gets from an exhaustive switch.
    */
    expect(sections).toContain(
      "const REJECTION_LABELS: Record<IngestionFailureReason, string>",
    );
  });

  it("has a label for every reason the schema declares", () => {
    // Belt and braces over the typing above: this fails loudly with the
    // missing name rather than as a type error somebody might suppress.
    const union = /export type IngestionFailureReason =([\s\S]*?);/.exec(schema)?.[1] ?? "";
    const reasons = [...union.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
    expect(reasons.length, "could not read the reason union").toBeGreaterThan(3);

    const labelBlock =
      /const REJECTION_LABELS[\s\S]*?\{([\s\S]*?)\n\};/.exec(sections)?.[1] ?? "";
    const missing = reasons.filter((r) => !new RegExp(`\\b${r}:`).test(labelBlock));
    expect(missing, "reasons with no operator-facing label").toEqual([]);
  });
});
