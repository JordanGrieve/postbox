import { describe, it, expect } from "vitest";
import { decodeCsvBytes, detectDelimiter, looksLikeZip, parseCsv, toCsv } from "../lib/csv";

/**
 * lib/csv.ts reads files other people's software wrote and Excel re-saved,
 * and writes a file a person opens in Excel. Each case below is a shape a
 * real export or a real re-save produces.
 */

const bytes = (...b: number[]) => new Uint8Array(b);
const utf8 = (s: string) => new TextEncoder().encode(s);

describe("parseCsv", () => {
  it("reads quoted fields holding commas, newlines and doubled quotes", () => {
    const text = 'Email,Name,Note\r\na@x.com,"Smith, Ann","line one\nline two"\r\nb@x.com,"Bob ""the baker""",\r\n';
    const { rows, unterminatedQuote } = parseCsv(text);
    expect(rows).toEqual([
      ["Email", "Name", "Note"],
      ["a@x.com", "Smith, Ann", "line one\nline two"],
      ["b@x.com", 'Bob "the baker"', ""],
    ]);
    expect(unterminatedQuote).toBe(false);
  });

  it("takes CRLF, LF and a bare CR between records, and drops blank lines", () => {
    expect(parseCsv("a,b\r\n1,2\n\n3,4\r5,6").rows).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
      ["5", "6"],
    ]);
  });

  it("strips a leading byte-order mark so the first header matches", () => {
    expect(parseCsv("﻿Email Address,First Name\na@x.com,Ann").rows[0][0]).toBe("Email Address");
  });

  it("keeps a quote in the middle of an unquoted field as a character", () => {
    expect(parseCsv('a@x.com,Bob "B" Jones\n').rows).toEqual([["a@x.com", 'Bob "B" Jones']]);
  });

  it("says so when the file ends inside a quoted field", () => {
    const out = parseCsv('a,b\n1,"never closed\n2,3');
    expect(out.unterminatedQuote).toBe(true);
  });

  it("stops one record past maxRows and reports it", () => {
    const text = Array.from({ length: 50 }, (_, i) => `r${i}`).join("\n");
    const out = parseCsv(text, { maxRows: 10 });
    expect(out.truncated).toBe(true);
    expect(out.rows).toHaveLength(10);
    expect(parseCsv(text, { maxRows: 50 }).truncated).toBe(false);
  });
});

describe("detectDelimiter", () => {
  it("finds semicolons (Excel in most of Europe, and Brevo) and tabs", () => {
    expect(detectDelimiter("EMAIL;FIRSTNAME;LASTNAME\na@x.com;Ann;Lee")).toBe(";");
    expect(detectDelimiter("Subscriber\tName\tLast name\na@x.com\tAnn\tLee")).toBe("\t");
    expect(detectDelimiter("Email,Name\na@x.com,Ann")).toBe(",");
  });

  it("does not count a delimiter inside a quoted header", () => {
    expect(detectDelimiter('"Name, full";Email;Status\n')).toBe(";");
  });

  it("obeys Excel's sep= hint line and drops it from the records", () => {
    const out = parseCsv("sep=;\r\nEmail;Name\r\na@x.com;Ann, Lee\r\n");
    expect(out.delimiter).toBe(";");
    expect(out.rows).toEqual([
      ["Email", "Name"],
      ["a@x.com", "Ann, Lee"],
    ]);
  });
});

describe("decodeCsvBytes", () => {
  it("reads UTF-8 with Excel's byte-order mark", () => {
    const out = decodeCsvBytes(bytes(0xef, 0xbb, 0xbf, ...utf8("Zoë")));
    expect(out).toEqual({ text: "Zoë", encoding: "utf-8" });
  });

  it("reads UTF-16LE with a BOM (Excel's Unicode text)", () => {
    // "Zoë" as UTF-16LE: Z=5A 00, o=6F 00, ë=EB 00.
    const out = decodeCsvBytes(bytes(0xff, 0xfe, 0x5a, 0x00, 0x6f, 0x00, 0xeb, 0x00));
    expect(out).toEqual({ text: "Zoë", encoding: "utf-16le" });
  });

  it("falls back to Windows-1252 when the bytes are not UTF-8", () => {
    // Excel on Windows saves "Zoë" as 5A 6F EB, which is invalid UTF-8.
    const out = decodeCsvBytes(bytes(0x5a, 0x6f, 0xeb));
    expect(out).toEqual({ text: "Zoë", encoding: "windows-1252" });
  });

  it("reads plain UTF-8 without a BOM as UTF-8", () => {
    expect(decodeCsvBytes(utf8("Zoë")).encoding).toBe("utf-8");
  });
});

describe("looksLikeZip", () => {
  it("knows a ZIP archive by its first bytes", () => {
    expect(looksLikeZip(bytes(0x50, 0x4b, 0x03, 0x04, 0x14))).toBe(true);
    expect(looksLikeZip(utf8("Email\n"))).toBe(false);
  });
});

describe("toCsv", () => {
  it("quotes what needs quoting and ends records with CRLF", () => {
    expect(toCsv([["a", "b, c", 'say "hi"', "two\nlines"]])).toBe('a,"b, c","say ""hi""","two\nlines"\r\n');
  });

  it("defuses spreadsheet formulas in any cell", () => {
    const out = toCsv([["=HYPERLINK(\"http://evil\")", "+1", "-2", "@SUM(A1)", "ok"]]);
    expect(out).toBe(`"'=HYPERLINK(""http://evil"")",'+1,'-2,'@SUM(A1),ok\r\n`);
  });

  it("puts a byte-order mark in front when asked, so Excel reads UTF-8", () => {
    expect(toCsv([["Zoë"]], { bom: true }).charCodeAt(0)).toBe(0xfeff);
    expect(toCsv([["Zoë"]]).charCodeAt(0)).not.toBe(0xfeff);
  });

  it("round-trips through parseCsv", () => {
    const rows = [
      ["Email", "Name"],
      ["a@x.com", "Smith, Ann"],
      ["b@x.com", 'Bob "B"\nJones'],
    ];
    expect(parseCsv(toCsv(rows, { bom: true })).rows).toEqual(rows);
  });
});
