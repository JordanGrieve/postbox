// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ImportPreview } from "@/lib/subscriber-import";
import ImportFlow from "../app/(dashboard)/newsletters/import/ImportFlow";

/**
 * The import page's client island, driven (review, 28 Nov 2026).
 *
 *  - The consent statement vouches for ONE file. It stayed ticked when a
 *    different file was chosen, so one click imported a list nobody had
 *    vouched for.
 *  - Every column change starts a re-check, and the column fieldset was
 *    disabled while one ran. On Windows an arrow key on a closed select
 *    fires change at once, so a keyboard user's first press disabled the
 *    select they were on and dropped their focus to the page.
 */

const preview = {
  fileName: "members.csv",
  fileSha256: "a".repeat(64),
  encoding: "utf-8",
  delimiter: ",",
  hasHeader: true,
  headers: ["Email Address", "First Name", "Last Name"],
  example: ["ann@example.com", "Ann", "One"],
  mapping: { email: 0, firstName: 1, lastName: 2 },
  detectedSource: "mailchimp",
  rowsInFile: 2,
  counts: { new: 2, existing: 0, suppressed: 0, source_opted_out: 0, invalid: 0, duplicate: 0 },
  samples: [{ class: "new", row: 2, email: "ann@example.com", name: "Ann One", reason: null }],
  newWithOptInDate: 0,
  unterminatedQuote: false,
  refusal: null,
  attestation:
    "Everyone in this file agreed to receive marketing emails from Open Door Bakery, and I can show how and when they agreed if asked.",
} satisfies ImportPreview;

const csv = (name: string) => new File(["Email Address\nann@example.com\n"], name, { type: "text/csv" });

function chooseFile(name: string) {
  const input = screen.getByLabelText(/file/i, { selector: 'input[type="file"]' });
  fireEvent.change(input, { target: { files: [csv(name)] } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the import flow", () => {
  it("clears the consent statement when a different file is chosen", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(preview), { status: 200 })),
    );
    render(<ImportFlow />);
    chooseFile("first.csv");
    fireEvent.click(screen.getByRole("button", { name: "Check the file" }));
    const box = (await screen.findByRole("checkbox")) as HTMLInputElement;
    fireEvent.click(box);
    expect(box.checked).toBe(true);

    chooseFile("second.csv");
    fireEvent.click(screen.getByRole("button", { name: "Check the file" }));
    const again = (await screen.findByRole("checkbox")) as HTMLInputElement;
    expect(again.checked).toBe(false);
  });

  it("keeps the column choices usable while a re-check runs", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        // The first check answers; the re-check a column change starts is
        // still in flight when the selects are inspected.
        if (calls === 1) return new Response(JSON.stringify(preview), { status: 200 });
        return new Promise<Response>(() => {});
      }),
    );
    render(<ImportFlow />);
    chooseFile("members.csv");
    fireEvent.click(screen.getByRole("button", { name: "Check the file" }));
    const columns = await screen.findByRole("group", { name: "Columns" });
    const select = columns.querySelector("select");
    expect(select, "no column select rendered").not.toBeNull();
    fireEvent.change(select!, { target: { value: "" } });
    await waitFor(() => expect(calls).toBe(2));
    expect((columns as HTMLFieldSetElement).disabled).toBe(false);
    expect(columns.getAttribute("aria-busy")).toBe("true");
  });
});
