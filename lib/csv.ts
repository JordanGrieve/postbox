/**
 * CSV in and out. Pure: no database, no network, no env, no Node-only APIs,
 * so it runs in a route handler, a test, or the browser alike.
 *
 * ── READING ──
 * The files that arrive here were written by other people's software and
 * then, often, opened and re-saved in Excel. So the reader takes what those
 * produce rather than what RFC 4180 says they should:
 *
 *  - a UTF-8 byte-order mark (Excel's "CSV UTF-8"), UTF-16 with a BOM
 *    (Excel's "Unicode text", which is also tab-separated), and plain
 *    Windows-1252 (Excel's "CSV" on a Windows machine), detected from the
 *    bytes rather than trusted from a filename;
 *  - comma, semicolon (Excel in most of Europe) or tab, chosen by counting
 *    them in the header line outside quotes, and Excel's own "sep=;" hint
 *    line when it is there;
 *  - CRLF, LF or a bare CR between records;
 *  - quoted fields holding commas, newlines and doubled quotes.
 *
 * A quote in the middle of an unquoted field is kept as a character rather
 * than treated as an error: `Bob "the baker" Jones` is a name, not a broken
 * file. An unterminated quote runs to the end of the file, and the caller is
 * told (`unterminatedQuote`) so it can say so rather than import one giant
 * field.
 *
 * ── WRITING ──
 * `toCsv` quotes what needs quoting and defuses spreadsheet formulas: a cell
 * that starts with =, +, -, @, a tab or a carriage return is prefixed with an
 * apostrophe, because the export is opened in Excel by a person and a name
 * field reading =HYPERLINK(…) is an attack on them (OWASP, "CSV injection").
 */

export type CsvDelimiter = "," | ";" | "\t";

export type CsvEncoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";

/**
 * Bytes to text, detecting the encoding.
 *
 * A BOM decides it. Without one the bytes are tried as strict UTF-8 and, if
 * that fails, read as Windows-1252, which is what Excel on Windows writes for
 * "CSV (Comma delimited)" and which never fails to decode. Getting this wrong
 * is not cosmetic: a name like "Zoë" read as UTF-8 from a 1252 file becomes
 * replacement characters in the subscriber's name forever.
 */
export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: CsvEncoding } {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

/** True for the first bytes of a ZIP archive ("PK\x03\x04"). */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

const DELIMITERS: CsvDelimiter[] = [",", ";", "\t"];

/** Excel's optional first line naming the delimiter, e.g. "sep=;". */
function sepHint(text: string): { delimiter: CsvDelimiter; rest: string } | null {
  const m = /^sep=(.)\r?\n/i.exec(text);
  if (!m) return null;
  const d = m[1] as CsvDelimiter;
  if (!DELIMITERS.includes(d)) return null;
  return { delimiter: d, rest: text.slice(m[0].length) };
}

/**
 * Which delimiter the file uses, judged from its first line.
 *
 * Counted outside quotes, so a quoted "Smith, John" in the header does not
 * vote for comma. Ties and a line with none of them go to comma, the
 * default every tool in docs/SUBSCRIBER-IMPORT.md writes.
 */
export function detectDelimiter(text: string): CsvDelimiter {
  const hint = sepHint(text);
  if (hint) return hint.delimiter;
  const counts: Record<CsvDelimiter, number> = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    if (!inQuotes && (ch === "," || ch === ";" || ch === "\t")) counts[ch]++;
  }
  let best: CsvDelimiter = ",";
  for (const d of DELIMITERS) if (counts[d] > counts[best]) best = d;
  return best;
}

export type ParsedCsv = {
  /** Every record, as raw strings. Blank lines are dropped. */
  rows: string[][];
  delimiter: CsvDelimiter;
  /** The file ended inside a quoted field. */
  unterminatedQuote: boolean;
  /** Parsing stopped at `maxRows`; there was more. */
  truncated: boolean;
};

/**
 * Parse CSV text into records.
 *
 * `maxRows` bounds the work: the reader stops as soon as it has that many
 * records plus one, so a file far over the limit costs one row past it rather
 * than a full parse, and `truncated` says that it happened.
 */
export function parseCsv(
  input: string,
  options: { delimiter?: CsvDelimiter; maxRows?: number } = {},
): ParsedCsv {
  let text = input;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const hint = sepHint(text);
  if (hint) text = hint.rest;
  const delimiter = options.delimiter ?? hint?.delimiter ?? detectDelimiter(text);
  const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  // Whether the current field began with a quote. Only then is a quote
  // special; one in the middle of an unquoted field is a character.
  let quotedField = false;
  let truncated = false;

  const endField = () => {
    row.push(field);
    field = "";
    quotedField = false;
  };
  const endRow = () => {
    endField();
    // A blank line parses as one empty field. Not a record.
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
  };

  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "" && !quotedField) {
      inQuotes = true;
      quotedField = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      endRow();
      if (ch === "\r" && text[i + 1] === "\n") i++;
      i++;
      if (rows.length > maxRows) {
        truncated = true;
        break;
      }
      continue;
    }
    field += ch;
    i++;
  }

  const unterminatedQuote = inQuotes;
  if (!truncated && (field !== "" || row.length > 0 || quotedField)) endRow();
  if (rows.length > maxRows) {
    truncated = true;
    rows.length = maxRows;
  }
  return { rows, delimiter, unterminatedQuote, truncated };
}

/** Characters that make a spreadsheet treat a cell as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Records to CSV text: comma-separated, CRLF between records (RFC 4180), and
 * a UTF-8 byte-order mark in front when `bom` is set, which is what makes
 * Excel open "Zoë" as Zoë rather than as mojibake.
 */
export function toCsv(rows: readonly (readonly string[])[], options: { bom?: boolean } = {}): string {
  const body = rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
  return (options.bom ? "﻿" : "") + body + "\r\n";
}
