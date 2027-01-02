import { describe, expect, it } from "vitest";
import {
  INCOMING_BYTES_MAX,
  REPLY_ACCEPT,
  REPLY_BYTES_MAX,
  REPLY_FILES_MAX,
  UNKNOWN_TYPE,
  cleanFilename,
  contentDisposition,
  formatBytes,
  incomingFiles,
  isPicture,
  replyFilesProblem,
  sniffType,
  toFileDTO,
  wordsOrFiles,
} from "@/lib/attachments";

/** The rules for files on a conversation. What is done with them is in
 *  tests/db/attachments.test.ts and tests/attachment-route.test.ts. */

const file = (name: string, size = 1_000) => ({ name, size });

describe("what a reply may carry", () => {
  it("takes pictures and documents, however the name is written", () => {
    const names = ["a.jpg", "b.PNG", "c.heic", "d.pdf", "e.docx", "f.xlsx", "g.pptx", "h.csv", "i.txt"];
    expect(replyFilesProblem(names.map((n) => file(n)))).toBeNull();
    expect(replyFilesProblem([])).toBeNull();
  });

  it("refuses what Gmail and Outlook would refuse the whole email over", () => {
    for (const name of ["setup.exe", "run.bat", "page.html", "logo.svg", "invoice.pdf.js", "photos.zip", "noname"]) {
      expect(replyFilesProblem([file("fine.pdf"), file(name)]), name).toContain(`${name} can’t be attached`);
    }
  });

  it("refuses an empty file by name", () => {
    expect(replyFilesProblem([file("blank.pdf", 0)])).toBe("blank.pdf can’t be attached. There is nothing in it.");
  });

  it("stops at the number and the size one email can carry, and says which file was too much", () => {
    const many = Array.from({ length: REPLY_FILES_MAX }, (_, i) => file(`${i}.pdf`));
    expect(replyFilesProblem(many)).toBeNull();
    expect(replyFilesProblem([...many, file("last.pdf")])).toBe(
      "last.pdf can’t be attached. A reply can carry 10 files.",
    );

    const half = REPLY_BYTES_MAX / 2;
    expect(replyFilesProblem([file("a.pdf", half), file("b.pdf", half)])).toBeNull();
    expect(replyFilesProblem([file("a.pdf", half), file("b.pdf", half + 1)])).toBe(
      "b.pdf can’t be attached. With it, the files are over the 4 MB a reply can carry.",
    );
    expect(replyFilesProblem([file("film.pdf", REPLY_BYTES_MAX + 1)])).toBe(
      "film.pdf can’t be attached. It’s over the 4 MB a reply can carry.",
    );
  });

  it("fits inside what Vercel lets through, with room for the words", () => {
    // 4.5 MB, and 10,000 characters can be 30,000 bytes.
    expect(REPLY_BYTES_MAX + 30_000 + REPLY_FILES_MAX * 1_000).toBeLessThan(4_500_000);
  });

  it("offers in the picker what the server takes", () => {
    for (const ending of REPLY_ACCEPT.split(",").filter((a) => a.startsWith("."))) {
      expect(replyFilesProblem([file(`x${ending}`)]), ending).toBeNull();
    }
    expect(REPLY_ACCEPT).toContain("image/*");
  });
});

describe("the files on an email", () => {
  /** As Resend's webhook and its received-email answer describe one. */
  const pdf = {
    id: "file_1",
    filename: "invoice.pdf",
    content_type: "application/pdf",
    content_disposition: "attachment",
    content_id: null,
    size: 52_000,
  };
  const logo = { ...pdf, id: "file_2", filename: "logo.png", content_type: "image/png", content_disposition: "inline", size: 4_000 };

  it("are named now and fetched later", () => {
    expect(incomingFiles({ email_id: "em_1", attachments: [pdf] })).toEqual([
      {
        filename: "invoice.pdf",
        // Never what the sender said it was.
        mimeType: UNKNOWN_TYPE,
        byteSize: 52_000,
        state: "pending",
        storageKey: null,
        providerEmailId: "em_1",
        providerFileId: "file_1",
      },
    ]);
  });

  it("leave out the small picture in a signature, and nothing else", () => {
    const names = (attachments: unknown[]) =>
      incomingFiles({ email_id: "em_1", attachments }).map((f) => f.filename);
    expect(names([logo, pdf])).toEqual(["invoice.pdf"]);
    // So does somebody who pastes in a corner of their screen.
    expect(names([{ ...logo, filename: "image.png", size: 7_000 }])).toEqual(["image.png"]);
    // An iPhone puts a real photo inside the email as well.
    expect(names([{ ...logo, filename: "IMG_1.jpg", size: 900_000 }])).toEqual(["IMG_1.jpg"]);
    // The webhook alone does not say how big one is.
    expect(names([{ ...logo, size: undefined }])).toEqual(["logo.png"]);
    expect(names([{ ...logo, content_disposition: "attachment" }])).toEqual(["logo.png"]);
    expect(names([{ ...logo, content_disposition: null }])).toEqual(["logo.png"]);
  });

  it("say when one is too big to keep", () => {
    const [big] = incomingFiles({ email_id: "em_1", attachments: [{ ...pdf, size: INCOMING_BYTES_MAX + 1 }] });
    expect(big).toMatchObject({ state: "too_large", byteSize: INCOMING_BYTES_MAX + 1 });
    const [impossible] = incomingFiles({ email_id: "em_1", attachments: [{ ...pdf, size: 1e300 }] });
    expect(impossible!.byteSize).toBeLessThanOrEqual(2_147_483_647);
  });

  it("are none for anything that is not a list of files", () => {
    for (const attachments of [undefined, null, "invoice.pdf", {}, [null, 3, "x"], [{ filename: "no id.pdf" }]]) {
      expect(incomingFiles({ email_id: "em_1", attachments }), JSON.stringify(attachments)).toEqual([]);
    }
    expect(incomingFiles({ attachments: [pdf] }), "nothing to fetch them by").toEqual([]);
  });

  it("have an end, whatever is sent", () => {
    const attachments = Array.from({ length: 500 }, (_, i) => ({ ...pdf, id: `file_${i}` }));
    expect(incomingFiles({ email_id: "em_1", attachments })).toHaveLength(50);
  });
});

it("says so when a message is nothing but files", () => {
  expect(wordsOrFiles("Here you go", [1])).toBe("Here you go");
  expect(wordsOrFiles("", [1])).toBe("(no message, 1 file attached)");
  expect(wordsOrFiles("", [1, 2])).toBe("(no message, 2 files attached)");
  expect(wordsOrFiles("", [])).toBe("(empty message)");
});

describe("a name from outside", () => {
  it("keeps no folders, and nothing that hides what it is", () => {
    expect(cleanFilename("../../etc/passwd")).toBe("passwd");
    expect(cleanFilename("C:\\Users\\me\\Invoice.pdf")).toBe("Invoice.pdf");
    // Shown, this one reads "invoiceexe.pdf".
    expect(cleanFilename("invoice\u202efdp.exe")).toBe("invoicefdp.exe");
    expect(cleanFilename("a\r\nSet-Cookie: x.pdf")).toBe("aSet-Cookie: x.pdf");
    expect(cleanFilename("...hidden")).toBe("hidden");
  });

  it("is never cut through the middle of an emoji, which the database would refuse", () => {
    const cake = "\u{1f382}";
    for (let before = 100; before <= 125; before++) {
      const name = cleanFilename(`${"a".repeat(before)}${cake.repeat(12)}.pdf`);
      expect(name.isWellFormed(), name).toBe(true);
      expect(name.endsWith(".pdf")).toBe(true);
      expect([...name].length).toBeLessThanOrEqual(120);
      expect(() => contentDisposition("attachment", name)).not.toThrow();
    }
    // And one that arrives with half of one.
    expect(cleanFilename("cake\ud83c.pdf").isWellFormed()).toBe(true);
  });

  it("is never empty, and never so long that its ending is lost", () => {
    for (const nothing of ["", "   ", "/", "..", "\u200b"]) expect(cleanFilename(nothing)).toBe("file");
    const long = cleanFilename(`${"a".repeat(300)}.pdf`);
    expect(long).toHaveLength(120);
    expect(long.endsWith(".pdf")).toBe(true);
  });

  it("goes in a header without breaking it, in any language", () => {
    expect(contentDisposition("attachment", "Menü \"50%\" it's.pdf")).toBe(
      `attachment; filename="Men_ _50__ it's.pdf"; filename*=UTF-8''Men%C3%BC%20%2250%25%22%20it%27s.pdf`,
    );
    for (const name of ["日本語.pdf", "emoji 🎂.png", "a\\b.pdf", 'q"uote.pdf']) {
      // Headers refuses a value that could not be sent.
      expect(() => new Headers({ "Content-Disposition": contentDisposition("inline", name) }), name).not.toThrow();
    }
  });
});

it("writes a size the way a phone does", () => {
  expect([512, 240_400, 999_499, 999_500, 3_240_000, 4_000_000].map(formatBytes)).toEqual([
    "512 bytes",
    "240 KB",
    "999 KB",
    "1 MB",
    "3.2 MB",
    "4 MB",
  ]);
});

describe("what a file is", () => {
  const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

  it("is read from the file", () => {
    expect(sniffType(bytes("\x89PNG\r\n\x1a\n...."))).toBe("image/png");
    expect(sniffType(bytes("\xff\xd8\xff\xe0..JFIF"))).toBe("image/jpeg");
    expect(sniffType(bytes("GIF89a...."))).toBe("image/gif");
    expect(sniffType(bytes("RIFF....WEBPVP8 "))).toBe("image/webp");
    expect(sniffType(bytes("%PDF-1.7\n"))).toBe("application/pdf");
  });

  it("is not known for anything that could run, so it only downloads", () => {
    for (const content of ["<html><script>alert(1)</script>", '<svg xmlns="http://www.w3.org/2000/svg">', "", "GIF", "PK\x03\x04"]) {
      const type = sniffType(bytes(content));
      expect(type, content).toBe(UNKNOWN_TYPE);
      expect(isPicture(type)).toBe(false);
    }
    // A PDF can carry a script too, so it is known and still not shown.
    expect(isPicture("application/pdf")).toBe(false);
    expect(isPicture("image/svg+xml")).toBe(false);
  });
});

describe("a file on the screen", () => {
  const row = { id: 4, filename: "a.png", byteSize: 10, mimeType: "image/png" };

  it("is a picture once we have it and know it is one", () => {
    expect(toFileDTO({ ...row, state: "stored" })).toMatchObject({ picture: true, status: "ready" });
    expect(toFileDTO({ ...row, state: "pending" })).toMatchObject({ picture: false, status: "ready" });
    expect(toFileDTO({ ...row, state: "stored", mimeType: "application/pdf" }).picture).toBe(false);
  });

  it("cannot be opened when it was never kept", () => {
    expect(toFileDTO({ ...row, state: "too_large" }).status).toBe("too_large");
    expect(toFileDTO({ ...row, state: "lost" }).status).toBe("lost");
  });
});
