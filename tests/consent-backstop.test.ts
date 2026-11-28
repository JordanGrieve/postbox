import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getTableConfig } from "drizzle-orm/pg-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { subscribers } from "@/db/schema";

/**
 * The database's half of "nobody is mailed without consent" (28 Nov 2026,
 * migration 0035). Until then only app code kept it.
 *
 * CI has no database, so this pins what the migration says; the behaviour
 * was proved against the dev branch with real inserts (see the migration's
 * report). What has to hold:
 *  - a 'subscribed' row needs a consent method AND time, by CHECK;
 *  - that CHECK is added NOT VALID, so older production rows neither fail the
 *    migration nor get consent invented for them, and it is validated only
 *    when no row breaks it;
 *  - nothing in the migration writes a consent column;
 *  - a trigger refuses to queue a campaign recipient who is not subscribed
 *    with a consent time in the campaign's own workspace, by RAISING;
 *  - the one writer, materialiseAudience, filters the same things in its
 *    INSERT, so an unsubscribe racing a send is one fewer recipient, not a
 *    failed send.
 */

const MIGRATIONS = join(process.cwd(), "db", "migrations");
const file = readdirSync(MIGRATIONS).find((f) => f.startsWith("0035_"));
const SQL = readFileSync(join(MIGRATIONS, file ?? "missing"), "utf8");
/** The statements, comments removed, so a comment cannot satisfy a check. */
const statements = SQL.split("--> statement-breakpoint")
  .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
  .filter(Boolean);
const flat = (s: string) => s.replace(/\s+/g, " ");

describe("the subscribed-needs-consent CHECK", () => {
  const add = statements.find((s) => s.includes('ADD CONSTRAINT "subscribers_subscribed_has_consent"'));

  it("requires a method and a time on every subscribed row", () => {
    expect(add, "constraint not added by 0035").toBeTruthy();
    expect(flat(add!)).toContain(
      `CHECK ("subscribers"."status" <> 'subscribed' OR ("subscribers"."consent_method" IS NOT NULL AND "subscribers"."consent_at" IS NOT NULL))`,
    );
  });

  it("is added NOT VALID, so an older row cannot fail the migration", () => {
    expect(flat(add!)).toMatch(/\) NOT VALID;?$/);
  });

  it("is validated only when no row breaks it", () => {
    const validate = statements.find((s) => s.includes("VALIDATE CONSTRAINT"));
    expect(validate, "no VALIDATE").toBeTruthy();
    const v = flat(validate!);
    expect(v).toMatch(/^DO \$\$ BEGIN IF NOT EXISTS \( SELECT 1 FROM "subscribers"/);
    expect(v).toContain(`"status" = 'subscribed' AND ("consent_method" IS NULL OR "consent_at" IS NULL)`);
    expect(v).toContain('VALIDATE CONSTRAINT "subscribers_subscribed_has_consent"');
  });

  it("never invents consent: nothing in 0035 writes a consent column", () => {
    for (const s of statements) {
      expect(s).not.toMatch(/UPDATE\s+"?subscribers"?/i);
      expect(s).not.toMatch(/SET[\s\S]*"?consent_(method|at|source|ip)"?\s*=/i);
    }
  });

  it("is declared in db/schema.ts with the same expression", () => {
    const check = getTableConfig(subscribers).checks.find(
      (c) => c.name === "subscribers_subscribed_has_consent",
    );
    expect(check, "not declared in the schema").toBeTruthy();
    const rendered = new PgDialect().sqlToQuery(check!.value).sql;
    expect(rendered).toBe(
      `"subscribers"."status" <> 'subscribed' OR ("subscribers"."consent_method" IS NOT NULL AND "subscribers"."consent_at" IS NOT NULL)`,
    );
  });
});

describe("the campaign_recipients trigger", () => {
  const fn = statements.find((s) => s.includes('FUNCTION "campaign_recipient_requires_consent"'));
  const trigger = statements.find((s) => s.startsWith('CREATE TRIGGER "campaign_recipients_require_consent"'));

  it("runs before every INSERT, row by row", () => {
    expect(trigger, "trigger not created").toBeTruthy();
    expect(flat(trigger!)).toBe(
      `CREATE TRIGGER "campaign_recipients_require_consent" BEFORE INSERT ON "campaign_recipients" FOR EACH ROW EXECUTE FUNCTION "campaign_recipient_requires_consent"();`,
    );
  });

  it("refuses a row with no subscriber, or one not subscribed with a consent time in the campaign's workspace", () => {
    expect(fn, "function not created").toBeTruthy();
    const f = flat(fn!);
    expect(f).toContain(`IF NEW."subscriber_id" IS NULL OR NOT EXISTS (`);
    expect(f).toContain(`JOIN "campaigns" c ON c."id" = NEW."campaign_id"`);
    expect(f).toContain(`s."id" = NEW."subscriber_id"`);
    expect(f).toContain(`s."workspace_id" = c."workspace_id"`);
    expect(f).toContain(`s."status" = 'subscribed'`);
    // The same question as hasMarketingConsent in lib/newsletter.ts.
    expect(f).toContain(`s."consent_at" IS NOT NULL`);
  });

  it("raises rather than quietly dropping the row, and names no address", () => {
    const f = flat(fn!);
    expect(f).toMatch(/RAISE EXCEPTION '[^']*', NEW\."subscriber_id", NEW\."campaign_id" USING ERRCODE = 'check_violation';/);
    expect(f).not.toMatch(/RETURN NULL/);
    expect(f).not.toMatch(/NEW\."email"/);
  });
});

describe("the one writer of campaign_recipients", () => {
  it("filters status and consent time inside its INSERT, as the trigger does", () => {
    const src = readFileSync(join(process.cwd(), "lib", "campaign-send.ts"), "utf8");
    const at = src.indexOf("INSERT INTO campaign_recipients");
    expect(at).toBeGreaterThan(-1);
    const insert = src.slice(at, src.indexOf("RETURNING", at));
    expect(insert).toMatch(
      /JOIN subscribers s\s+ON s\.id = v\.subscriber_id AND s\.workspace_id = \$\{workspaceId\}\s+AND s\.status = 'subscribed' AND s\.consent_at IS NOT NULL/,
    );
  });
});
