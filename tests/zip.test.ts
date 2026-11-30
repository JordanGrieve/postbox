import { describe, it, expect } from "vitest";
import { listZip } from "../lib/zip";
import { readZipEntry } from "../lib/zip-inflate";
import { readZipEntryInBrowser } from "../lib/zip-browser";
import { chooseZipEntry, IMPORT_MAX_UNZIPPED_BYTES, zipErrorMessage } from "../lib/subscriber-import";
import { makeZip } from "./stubs/make-zip";

/**
 * Taking a subscriber list out of the ZIP an export tool handed over.
 *
 * Mailchimp, Squarespace and Substack all export a ZIP, and until 30 Nov 2026
 * the import refused one at the first step of the most common migration.
 */

const text = (b: Uint8Array | { error: string }) => {
  expect(b).toBeInstanceOf(Uint8Array);
  return new TextDecoder().decode(b as Uint8Array);
};

describe("reading an archive", () => {
  const csv = "Email Address,First Name\nann@example.com,Ann\n";

  it("lists every entry and reads a deflated one", () => {
    const zip = makeZip([
      { name: "subscribed_members_export_ab12.csv", text: csv },
      { name: "unsubscribed_members_export_ab12.csv", text: "Email Address,UNSUB_TIME\n" },
    ]);
    const entries = listZip(zip);
    expect(entries?.map((e) => e.name)).toEqual([
      "subscribed_members_export_ab12.csv",
      "unsubscribed_members_export_ab12.csv",
    ]);
    expect(text(readZipEntry(zip, entries![0]!, 1024))).toBe(csv);
    expect(text(readZipEntry(zip, entries![1]!, 1024))).toBe("Email Address,UNSUB_TIME\n");
  });

  it("reads a stored one", () => {
    const zip = makeZip([{ name: "list.csv", text: csv, store: true }]);
    expect(text(readZipEntry(zip, listZip(zip)![0]!, 1024))).toBe(csv);
  });

  it("reads an archive that is a view onto a larger buffer", () => {
    // file.arrayBuffer() gives a fresh buffer, but a Uint8Array handed in by
    // anything else may start part-way into one.
    const zip = makeZip([{ name: "list.csv", text: csv }]);
    const padded = new Uint8Array(zip.length + 7);
    padded.set(zip, 7);
    const view = padded.subarray(7);
    expect(text(readZipEntry(view, listZip(view)![0]!, 1024))).toBe(csv);
  });

  it("stops inflating at the cap, whatever the entry claims", () => {
    // A megabyte of one letter deflates to about a kilobyte: the shape of a
    // zip bomb, small enough to run.
    const zip = makeZip([{ name: "big.csv", text: "a".repeat(1024 * 1024) }]);
    expect(zip.length).toBeLessThan(10_000);
    expect(readZipEntry(zip, listZip(zip)![0]!, 64 * 1024)).toEqual({ error: "too_large" });
    expect(readZipEntry(zip, listZip(zip)![0]!, 2 * 1024 * 1024)).toBeInstanceOf(Uint8Array);
  });

  it("refuses a stored entry over the cap too", () => {
    const zip = makeZip([{ name: "big.csv", text: "a".repeat(5000), store: true }]);
    expect(readZipEntry(zip, listZip(zip)![0]!, 4000)).toEqual({ error: "too_large" });
  });

  it("says a truncated or fake archive cannot be read, rather than throwing", () => {
    expect(listZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toBeNull();
    const zip = makeZip([{ name: "list.csv", text: csv }]);
    // Cut off before its directory.
    expect(listZip(zip.subarray(0, 40))).toBeNull();
    // Directory intact, data damaged.
    const broken = zip.slice();
    broken.fill(0xff, 40, 60);
    expect(readZipEntry(broken, listZip(broken)![0]!, 1024)).toEqual({ error: "corrupt" });
  });

  it("refuses an encrypted entry or an unknown method instead of guessing", () => {
    const zip = makeZip([{ name: "list.csv", text: csv }]);
    const entry = listZip(zip)![0]!;
    expect(readZipEntry(zip, { ...entry, encrypted: true }, 1024)).toEqual({ error: "unsupported" });
    expect(readZipEntry(zip, { ...entry, method: 12 }, 1024)).toEqual({ error: "unsupported" });
  });

  it("allows a real list through the import's cap", () => {
    // 10,000 rows of a wide export is a few megabytes; the cap must not be
    // what refuses it.
    const row = "someone.with.a.long.name@example.co.uk,Firstname,Lastname,2023-04-21 11:16:57,2023-04-21 11:16:57,,,,,,,,\n";
    expect(row.length * 10_000).toBeLessThan(IMPORT_MAX_UNZIPPED_BYTES);
  });
});

describe("reading an archive in the browser", () => {
  /*
   * Same archives, through DecompressionStream (Node has it too, so this
   * runs the browser code as written). A Substack export with its subscriber
   * list is over the 4 MB upload cap, so the browser opens it and sends only
   * the posts.
   */
  const csv = "post_id,title\n1.hello,Hello\n";

  it("reads a deflated and a stored entry", async () => {
    const zip = makeZip([
      { name: "posts.csv", text: csv },
      { name: "posts/1.hello.html", text: "<p>Hi</p>", store: true },
    ]);
    const [a, b] = listZip(zip)!;
    expect(text(await readZipEntryInBrowser(zip, a!, 1024))).toBe(csv);
    expect(text(await readZipEntryInBrowser(zip, b!, 1024))).toBe("<p>Hi</p>");
  });

  it("stops at the cap while inflating", async () => {
    const zip = makeZip([{ name: "big.html", text: "a".repeat(1024 * 1024) }]);
    expect(await readZipEntryInBrowser(zip, listZip(zip)![0]!, 64 * 1024)).toEqual({ error: "too_large" });
  });

  it("says corrupt data is corrupt rather than throwing", async () => {
    const zip = makeZip([{ name: "posts.csv", text: csv.repeat(50) }]);
    const broken = zip.slice();
    broken.fill(0xff, 40, 60);
    expect(await readZipEntryInBrowser(broken, listZip(broken)![0]!, 1024 * 1024)).toEqual({ error: "corrupt" });
  });
});

describe("which file in the archive is the list", () => {
  it("takes Mailchimp's subscribed file, never the unsubscribed or cleaned one", () => {
    const mailchimp = [
      "cleaned_email_audience_export_3f9c.csv",
      "nonsubscribed_email_audience_export_3f9c.csv",
      "subscribed_email_audience_export_3f9c.csv",
      "unsubscribed_email_audience_export_3f9c.csv",
    ];
    expect(chooseZipEntry(mailchimp)).toEqual({ name: "subscribed_email_audience_export_3f9c.csv" });
    // Order does not decide it.
    expect(chooseZipEntry([...mailchimp].reverse())).toEqual({
      name: "subscribed_email_audience_export_3f9c.csv",
    });
  });

  it("does not read 'unsubscribed' or 'nonsubscribed' as subscribed", () => {
    expect(chooseZipEntry(["unsubscribed.csv", "nonsubscribed.csv"])).toEqual({
      error: "zip_ambiguous",
      files: ["unsubscribed.csv", "nonsubscribed.csv"],
    });
  });

  it("takes Substack's email list from among its other files", () => {
    expect(
      chooseZipEntry(["posts.csv", "posts/123.my-first-post.html", "email_list.mypub.csv"]),
    ).toEqual({ name: "email_list.mypub.csv" });
  });

  it("takes the only spreadsheet, inside a folder or not", () => {
    expect(chooseZipEntry(["export/", "export/contacts.csv", "export/readme.pdf"])).toEqual({
      name: "export/contacts.csv",
    });
  });

  it("ignores what macOS adds to every archive", () => {
    expect(
      chooseZipEntry(["list.csv", "__MACOSX/._list.csv", ".DS_Store", "._list.csv"]),
    ).toEqual({ name: "list.csv" });
  });

  it("asks, naming the files, when it cannot tell", () => {
    const pick = chooseZipEntry(["march.csv", "april.csv"]);
    expect(pick).toEqual({ error: "zip_ambiguous", files: ["march.csv", "april.csv"] });
    if (!("error" in pick)) throw new Error("expected a question");
    expect(zipErrorMessage(pick.error, pick.files)).toMatch(/march\.csv, april\.csv/);
  });

  it("says when there is no spreadsheet at all", () => {
    expect(chooseZipEntry(["photo.jpg", "notes.pdf"])).toEqual({ error: "zip_no_csv", files: [] });
  });
});
