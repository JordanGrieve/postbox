import { describe, it, expect } from "vitest";
import {
  attestationText,
  classifyRows,
  detectColumns,
  guessSource,
  importConsentEvidence,
  importRefusal,
  importSourceTag,
  mappingFor,
  parseMapping,
  parseOptInDate,
  readImportTable,
  readStatus,
  SELF_SERVE_IMPORT_MAX,
  slashDateOrder,
  type ColumnMapping,
  type ImportTable,
} from "../lib/subscriber-import";
import { TRIAL_LIMITS } from "../lib/pricing";

/**
 * The rules that decide who an import adds. Header rows are copied from the
 * real exports described in docs/SUBSCRIBER-IMPORT.md; every address is
 * invented.
 */

const enc = (s: string) => new TextEncoder().encode(s);
const NOW = new Date("2026-11-28T12:00:00Z");

function table(text: string): ImportTable {
  const t = readImportTable(enc(text));
  if ("error" in t) throw new Error(`unexpected table error: ${t.error}`);
  return t;
}

const none = { existing: new Set<string>(), suppressed: new Set<string>(), now: NOW };

describe("columns are found in each tool's export", () => {
  it("Mailchimp, subscribed file: email, names, and CONFIRM_TIME over OPTIN_TIME", () => {
    const h =
      "Email Address,First Name,Last Name,MEMBER_RATING,OPTIN_TIME,OPTIN_IP,CONFIRM_TIME,CONFIRM_IP,LATITUDE,LONGITUDE,GMTOFF,DSTOFF,TIMEZONE,CC,REGION,LAST_CHANGED,LEID,EUID,NOTES,TAGS".split(",");
    expect(detectColumns(h)).toEqual({ email: 0, firstName: 1, lastName: 2, optInDate: 6 });
    expect(guessSource(h)).toBe("mailchimp");
  });

  it("Mailchimp, unsubscribed and cleaned files: the time columns mark everyone as gone", () => {
    const unsub = table(
      "Email Address,First Name,OPTIN_TIME,UNSUB_TIME,UNSUB_CAMPAIGN_TITLE\nann@example.com,Ann,2023-04-21 11:16:57,2024-01-02 09:00:00,Spring\n",
    );
    const cleaned = table(
      "Email Address,First Name,OPTIN_TIME,CLEAN_TIME,CLEAN_CAMPAIGN_TITLE\nbob@example.com,Bob,2023-04-21 11:16:57,2024-01-02 09:00:00,Spring\n",
    );
    for (const t of [unsub, cleaned]) {
      const { counts, rows } = classifyRows(t, mappingFor(t), none);
      expect(counts.new).toBe(0);
      expect(counts.source_opted_out).toBe(1);
      expect(rows[0].reason).toBe("unsubscribed or removed at the source");
    }
  });

  it("finds the address column in a file with no header row, however wide", () => {
    // 200,000 columns: Math.max(...hits) over that many arguments threw a
    // RangeError and the route answered 500 (review, 28 Nov 2026).
    const wide = Array.from({ length: 200_000 }, () => "x").join(",");
    expect(() => mappingFor(table(`${wide}\n${wide}\n`))).not.toThrow();
    const t = table("Ann,ann@example.com\nBob,bob@example.com\n");
    expect(mappingFor(t).email).toBe(1);
  });

  it("Substack: no name, email_disabled true means gone, created_at is the date", () => {
    const t = table(
      "email,active_subscription,expiry,plan,email_disabled,created_at,first_payment_at\n" +
        "a@example.com,false,,,false,2025-06-09T15:42:42.018Z,\n" +
        "b@example.com,false,,,true,2025-06-09T15:42:42.018Z,\n",
    );
    const m = mappingFor(t);
    expect(m).toEqual({ email: 0, optedOut: 4, optInDate: 5 });
    const { counts, rows } = classifyRows(t, m, none);
    expect(counts).toMatchObject({ new: 1, source_opted_out: 1 });
    expect(rows[0].optInAt?.toISOString()).toBe("2025-06-09T15:42:42.018Z");
    expect(guessSource(t.headers)).toBe("substack");
  });

  it("Shopify: only a yes in Accepts Email Marketing is imported", () => {
    const t = table(
      "Customer ID,First Name,Last Name,Email,Accepts Email Marketing,Default Address Company,Accepts SMS Marketing,Tags\n" +
        "'7985,Ann,Lee,ann@example.com,yes,,no,\n" +
        "'7986,Bob,Ray,bob@example.com,no,,yes,\n" +
        "'7987,Cy,Oak,cy@example.com,,,,\n",
    );
    const m = mappingFor(t);
    expect(m).toMatchObject({ email: 3, firstName: 1, lastName: 2, acceptsMarketing: 4 });
    const { counts, rows } = classifyRows(t, m, none);
    expect(counts).toMatchObject({ new: 1, source_opted_out: 2 });
    expect(rows[0].name).toBe("Ann Lee");
    expect(guessSource(t.headers)).toBe("shopify");
  });

  it("Wix: Email 1, the status words, and Created At (UTC+0) without seconds", () => {
    const t = table(
      "First Name,Last Name,Email 1,Email subscriber status,Created At (UTC+0)\n" +
        "Ann,Lee,ann@example.com,Subscribed,2024-09-28 04:28\n" +
        "Bob,Ray,bob@example.com,Never subscribed,2024-09-28 04:28\n" +
        "Cy,Oak,cy@example.com,Unsubscribed,2024-09-28 04:28\n",
    );
    const m = mappingFor(t);
    expect(m).toMatchObject({ email: 2, status: 3, optInDate: 4 });
    const { counts, rows } = classifyRows(t, m, none);
    expect(counts).toMatchObject({ new: 1, source_opted_out: 2 });
    expect(rows[0].optInAt?.toISOString()).toBe("2024-09-28T04:28:00.000Z");
    expect(rows[1].reason).toBe("never subscribed");
  });

  it("Beehiiv: status active/inactive, and a date ending in UTC", () => {
    const t = table(
      "email,First Name,Last Name,status,tier,created_at,unsubscribed_at\n" +
        "a@example.com,Ann,Lee,active,free,2023-03-24 10:23:10 UTC,\n" +
        "b@example.com,Bob,Ray,inactive,free,2023-03-24 10:23:10 UTC,2024-01-01 00:00:00 UTC\n",
    );
    const m = mappingFor(t);
    expect(m).toMatchObject({ email: 0, status: 3, optInDate: 5, optedOut: 6 });
    const { counts, rows } = classifyRows(t, m, none);
    expect(counts).toMatchObject({ new: 1, source_opted_out: 1 });
    expect(rows[0].optInAt?.toISOString()).toBe("2023-03-24T10:23:10.000Z");
    expect(guessSource(t.headers)).toBe("beehiiv");
  });

  it("Brevo: semicolons, upper-case headers, ADDED_TIME", () => {
    const t = table("CONTACT_ID;EMAIL;LASTNAME;FIRSTNAME;ADDED_TIME\n1;ann@example.com;Lee;Ann;2024-02-03 10:00:00\n");
    expect(t.delimiter).toBe(";");
    expect(mappingFor(t)).toMatchObject({ email: 1, lastName: 2, firstName: 3, optInDate: 4 });
    expect(guessSource(t.headers)).toBe("brevo");
  });

  it("Klaviyo: consent column and its timestamp", () => {
    const h = ["Email", "First Name", "Last Name", "Email Marketing Consent", "Email Marketing Consent Timestamp"];
    expect(detectColumns(h)).toEqual({ email: 0, firstName: 1, lastName: 2, status: 3, optInDate: 4 });
    expect(readStatus("SUBSCRIBED")).toEqual({ in: true });
    expect(readStatus("NEVER_SUBSCRIBED")).toEqual({ in: false, reason: "never subscribed" });
  });

  it("MailerLite: the email column is called Subscriber, and tabs are read", () => {
    const t = table("Subscriber\tName\tLast name\tSubscribed\nann@example.com\tAnn\tLee\t2024-05-06 07:08:09\n");
    expect(t.delimiter).toBe("\t");
    expect(mappingFor(t)).toMatchObject({ email: 0, fullName: 1, lastName: 2, optInDate: 3 });
  });

  it("a bare list of addresses with no header row", () => {
    const t = table("ann@example.com\nbob@example.com\n");
    expect(t.hasHeader).toBe(false);
    expect(t.headers).toEqual(["Column 1"]);
    expect(mappingFor(t)).toEqual({ email: 0 });
    expect(classifyRows(t, mappingFor(t), none).rows.map((r) => r.row)).toEqual([1, 2]);
  });

  it("an unknown header for the email still finds the column by its contents", () => {
    const t = table("Deine E-Mail Adresse,Vorname\nann@example.com,Ann\n");
    expect(mappingFor(t)).toMatchObject({ email: 0, firstName: 1 });
  });
});

describe("every row lands in exactly one class", () => {
  const t = table(
    "Email,Name,Status\n" +
      "new@example.com,New,subscribed\n" +
      "  Mixed@Example.COM ,Already,subscribed\n" +
      "gone@example.com,Unsub in Postbox,subscribed\n" +
      "blocked@example.com,Blocked,subscribed\n" +
      "left@example.com,Left at source,unsubscribed\n" +
      "not-an-address,Bad,subscribed\n" +
      "new@example.com,Again,subscribed\n" +
      ",No address,subscribed\n",
  );
  const m = mappingFor(t);
  const ctx = {
    // Stored as Postbox stores them; the file's casing must not matter.
    existing: new Set(["mixed@example.com", "gone@example.com"]),
    suppressed: new Set(["blocked@example.com"]),
    now: NOW,
  };
  const { rows, counts } = classifyRows(t, m, ctx);

  it("counts each class", () => {
    expect(counts).toEqual({ new: 1, existing: 2, suppressed: 1, source_opted_out: 1, invalid: 2, duplicate: 1 });
    expect(rows).toHaveLength(8);
  });

  it("never resubscribes somebody already in Postbox, whatever the file says", () => {
    // gone@ unsubscribed in Postbox; the file still says subscribed.
    expect(rows.find((r) => r.email === "gone@example.com")?.class).toBe("existing");
  });

  it("matches existing and suppressed addresses case-insensitively, trimmed", () => {
    expect(rows[1]).toMatchObject({ email: "mixed@example.com", class: "existing" });
    expect(rows[3].class).toBe("suppressed");
  });

  it("numbers rows the way a spreadsheet does, header as row 1", () => {
    expect(rows[0].row).toBe(2);
    expect(rows[7].row).toBe(9);
  });

  it("a person listed twice is skipped if ANY of their lines says they left", () => {
    const twice = table("Email,Status\nann@example.com,subscribed\nann@example.com,unsubscribed\n");
    const out = classifyRows(twice, mappingFor(twice), none);
    expect(out.rows.map((r) => r.class)).toEqual(["source_opted_out", "duplicate"]);
  });

  it("a status it does not recognise, or a blank one, is read as no", () => {
    expect(readStatus("member")).toEqual({ in: false, reason: 'status "member" not recognised' });
    expect(readStatus("")).toEqual({ in: false, reason: "no status given" });
    expect(readStatus("Active")).toEqual({ in: true });
  });
});

describe("opt-in dates", () => {
  it("reads Mailchimp's format as UTC", () => {
    expect(parseOptInDate("2023-04-21 11:16:57", "dmy", NOW)?.toISOString()).toBe("2023-04-21T11:16:57.000Z");
  });

  it("applies an offset when one is given", () => {
    expect(parseOptInDate("2024-01-01T10:00:00+01:00", "dmy", NOW)?.toISOString()).toBe("2024-01-01T09:00:00.000Z");
  });

  it("decides day-first or month-first from the whole column", () => {
    expect(slashDateOrder(["05/03/2024", "25/03/2024"])).toBe("dmy");
    expect(slashDateOrder(["05/03/2024", "03/25/2024"])).toBe("mdy");
    // Nothing telling: UK order.
    expect(slashDateOrder(["05/03/2024"])).toBe("dmy");
    expect(parseOptInDate("05/03/2024", "dmy", NOW)?.toISOString()).toBe("2024-03-05T00:00:00.000Z");
    expect(parseOptInDate("05/03/2024", "mdy", NOW)?.toISOString()).toBe("2024-05-03T00:00:00.000Z");
    expect(parseOptInDate("3/1/2024 1:05 PM", "mdy", NOW)?.toISOString()).toBe("2024-03-01T13:05:00.000Z");
  });

  it("refuses impossible, future and placeholder dates", () => {
    expect(parseOptInDate("31/02/2024", "dmy", NOW)).toBeNull();
    expect(parseOptInDate("2027-06-01", "dmy", NOW)).toBeNull();
    // Tomorrow, and later today: an opt-in cannot postdate its import
    // (review, 28 Nov 2026 — a day's grace let these through).
    expect(parseOptInDate("2026-11-29", "dmy", NOW)).toBeNull();
    expect(parseOptInDate("2026-11-28 18:00:00", "dmy", NOW)).toBeNull();
    expect(parseOptInDate("2026-11-28 11:59:00", "dmy", NOW)?.toISOString()).toBe("2026-11-28T11:59:00.000Z");
    expect(parseOptInDate("1970-01-01 00:00:00", "dmy", NOW)).toBeNull();
    expect(parseOptInDate("soon", "dmy", NOW)).toBeNull();
  });

  it("reads epoch seconds and milliseconds", () => {
    expect(parseOptInDate("1700000000", "dmy", NOW)?.toISOString()).toBe("2023-11-14T22:13:20.000Z");
    expect(parseOptInDate("1700000000000", "dmy", NOW)?.toISOString()).toBe("2023-11-14T22:13:20.000Z");
  });

  it("keeps the raw cell even when it cannot be read", () => {
    const t = table("Email,Date added\nann@example.com,sometime in spring\n");
    const [row] = classifyRows(t, mappingFor(t), none).rows;
    expect(row).toMatchObject({ optInRaw: "sometime in spring", optInAt: null });
  });
});

describe("the file as a whole", () => {
  it("refuses a ZIP with a sentence telling them to open it", () => {
    expect(readImportTable(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toEqual({ error: "zip" });
  });

  it("refuses an empty file", () => {
    expect(readImportTable(enc("\n\n , \n"))).toEqual({ error: "empty" });
  });

  it("refuses more than 10,000 rows without reading the rest", () => {
    const big = "Email\n" + Array.from({ length: 10_001 }, (_, i) => `p${i}@example.com`).join("\n");
    expect(readImportTable(enc(big))).toEqual({ error: "too_many_rows" });
    const ok = "Email\n" + Array.from({ length: 10_000 }, (_, i) => `p${i}@example.com`).join("\n");
    expect("error" in readImportTable(enc(ok))).toBe(false);
  });
});

describe("parseMapping trusts nothing from the browser", () => {
  it("accepts field → index inside the table, with an email", () => {
    expect(parseMapping({ email: 0, firstName: 2, status: null }, 3)).toEqual({ email: 0, firstName: 2 });
  });

  it("rejects unknown fields, out-of-range or fractional indexes, and no email", () => {
    expect(parseMapping({ email: 0, admin: 1 }, 3)).toBeNull();
    expect(parseMapping({ email: 3 }, 3)).toBeNull();
    expect(parseMapping({ email: 0.5 }, 3)).toBeNull();
    expect(parseMapping({ email: "0" }, 3)).toBeNull();
    expect(parseMapping({ firstName: 1 }, 3)).toBeNull();
    expect(parseMapping([0], 3)).toBeNull();
    expect(parseMapping(null, 3)).toBeNull();
  });
});

describe("importRefusal: the limits the server enforces", () => {
  const base = {
    subscribedNow: 0,
    newCount: 10,
    selfServeImportedToday: 0,
    asOperator: false,
    trialEnded: false,
    contactEmail: "hello@postbox.help",
  };

  it("a plan with no newsletters has nowhere to import to", () => {
    expect(importRefusal({ ...base, plan: "starter" })).toMatch(/not part of your plan/);
  });

  it("an ended trial is told to choose a plan first", () => {
    expect(importRefusal({ ...base, plan: "trial", trialEnded: true })).toMatch(/trial has ended/);
  });

  it("nothing new is refused, not imported as zero", () => {
    expect(importRefusal({ ...base, plan: "growth", newCount: 0 })).toMatch(/nobody new/);
  });

  it("a trial import may not reach the cap where sending stops", () => {
    const limit = TRIAL_LIMITS.subscribers;
    expect(importRefusal({ ...base, plan: "trial", subscribedNow: 10, newCount: limit - 11 })).toBeNull();
    const refused = importRefusal({ ...base, plan: "trial", subscribedNow: 10, newCount: limit - 10 });
    expect(refused).toMatch(/stops sending newsletters/);
    expect(refused).toContain("hello@postbox.help");
  });

  it("a paid plan may fill to its limit and not past it", () => {
    expect(importRefusal({ ...base, plan: "growth", subscribedNow: 900, newCount: 100 })).toBeNull();
    expect(importRefusal({ ...base, plan: "growth", subscribedNow: 900, newCount: 101 })).toMatch(
      /Growth plan covers up to 1,000/,
    );
  });

  it("a large list from a client goes through Postbox; an operator is held only to the plan", () => {
    const big = { ...base, plan: "business" as const, newCount: SELF_SERVE_IMPORT_MAX + 1 };
    expect(importRefusal(big)).toMatch(/During the beta/);
    expect(importRefusal({ ...big, asOperator: true })).toBeNull();
    expect(importRefusal({ ...big, newCount: SELF_SERVE_IMPORT_MAX })).toBeNull();
  });

  it("counts the day's earlier imports, so the cap cannot be split across files", () => {
    // Five files of a thousand went through in a day before (review, 28 Nov
    // 2026). The operator, who is not held to the cap, still is not.
    const second = { ...base, plan: "business" as const, newCount: 600, selfServeImportedToday: 600 };
    const refused = importRefusal(second);
    expect(refused).toMatch(/imported 600 people in the last day/);
    expect(refused).toMatch(/bring that to 1,200/);
    expect(importRefusal({ ...second, asOperator: true })).toBeNull();
    expect(importRefusal({ ...second, newCount: SELF_SERVE_IMPORT_MAX - 600 })).toBeNull();
  });

  it("the plan's limit is named before the beta cap", () => {
    expect(importRefusal({ ...base, plan: "growth", newCount: 1500 })).toMatch(/Growth plan/);
  });
});

describe("consent evidence", () => {
  const at = new Date("2026-11-28T10:31:00Z");

  it("names the tool, the file, the raw date and who vouched, when", () => {
    const s = importConsentEvidence({
      sourceLabel: "Mailchimp",
      fileName: "subscribed_members.csv",
      attestedBy: "owner@shop.example",
      attestedAt: at,
      optInRaw: "2023-04-21 11:16:57",
      optInAt: new Date("2023-04-21T11:16:57Z"),
    });
    expect(s).toBe(
      'Imported from Mailchimp, file "subscribed_members.csv". Opt-in date in the file: 2023-04-21 11:16:57. Consent attested by owner@shop.example, 28 Nov 2026, 10:31 UTC.',
    );
  });

  it("says plainly when the consent date is the attestation, not the opt-in", () => {
    const base = { sourceLabel: "Shopify", fileName: "x.csv", attestedBy: "a@b.example", attestedAt: at };
    expect(importConsentEvidence({ ...base, optInRaw: null, optInAt: null })).toContain(
      "No opt-in date in the file, so the consent date is when this was attested.",
    );
    expect(importConsentEvidence({ ...base, optInRaw: "spring", optInAt: null })).toContain(
      "(not readable, so the consent date is when this was attested)",
    );
  });

  it("the attestation names the business", () => {
    expect(attestationText("Open Door Bakery")).toContain("marketing emails from Open Door Bakery");
  });

  it("source tags have the schema's shape", () => {
    expect(importSourceTag("mailchimp")).toBe("mailchimp_import");
    expect(importSourceTag("other")).toBe("import");
  });
});

// Satisfies the mapping type for a hand-written case.
const sample = { email: 0 } satisfies ColumnMapping;
it("a hand-written mapping is a ColumnMapping", () => {
  expect(parseMapping(sample, 1)).toEqual(sample);
});
