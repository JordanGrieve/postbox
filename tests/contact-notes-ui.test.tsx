// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import ContactNotes from "../components/mail/ContactNotes";
import type { ContactNoteDTO, NoteResult } from "../components/mail/types";

/**
 * Notes in the contact panel (28 Nov 2026 review).
 *
 *  - A refused note stays in the box and says why. It used to clear on
 *    submit, before the action answered, and vanish without a word.
 *  - Deleting a note asks first (3.3.6): nothing is deleted on the first
 *    press, only on the confirm.
 */

afterEach(cleanup);

const note = {
  id: 41,
  body: "Gluten free. Usually orders Thursday.",
  authorLabel: "emma@opendoorbakery.co.uk",
  createdAtIso: "2026-11-20T10:00:00.000Z",
} satisfies ContactNoteDTO;

function show(onAdd: (fd: FormData) => Promise<NoteResult>, onDelete: (fd: FormData) => Promise<NoteResult>) {
  return render(
    <ContactNotes contactEmail="lesley@example.com" notes={[note]} onAdd={onAdd} onDelete={onDelete} />,
  );
}

describe("adding a note", () => {
  it("keeps a refused note in the box and says why, on the field", async () => {
    const onAdd = vi.fn(async (): Promise<NoteResult> => ({ ok: false, error: "Notes are limited to 2000 characters." }));
    show(onAdd, vi.fn(async (): Promise<NoteResult> => ({ ok: true })));
    const box = screen.getByLabelText("Add a note about this customer") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Rang about the cake" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(box.value, "the refused note was thrown away").toBe("Rang about the cake");
    const alert = screen.getAllByRole("alert").find((a) => a.textContent);
    expect(alert?.textContent).toContain("limited to 2000 characters");
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(box.getAttribute("aria-describedby")).toBe(alert?.id);
  });

  it("clears the box once the note is saved", async () => {
    show(vi.fn(async (): Promise<NoteResult> => ({ ok: true })), vi.fn(async (): Promise<NoteResult> => ({ ok: true })));
    const box = screen.getByLabelText("Add a note about this customer") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Rang about the cake" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    });
    expect(box.value).toBe("");
  });

  it("a dropped connection is a refusal too, not a silent loss", async () => {
    show(vi.fn(async (): Promise<NoteResult> => { throw new TypeError("Failed to fetch"); }), vi.fn(async (): Promise<NoteResult> => ({ ok: true })));
    const box = screen.getByLabelText("Add a note about this customer") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Rang about the cake" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    });
    expect(box.value).toBe("Rang about the cake");
    expect(screen.getAllByRole("alert").some((a) => /connection/.test(a.textContent ?? ""))).toBe(true);
  });
});

describe("deleting a note", () => {
  it("asks first, and deletes only on the confirm", async () => {
    const onDelete = vi.fn(async (fd: FormData): Promise<NoteResult> => (fd ? { ok: true } : { ok: false, error: "no form" }));
    show(vi.fn(async (): Promise<NoteResult> => ({ ok: true })), onDelete);

    fireEvent.click(screen.getByRole("button", { name: "Delete this note" }));
    expect(onDelete, "the first press deleted it").not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Delete this note?");
    // Focus starts on the safe answer.
    expect(document.activeElement?.textContent).toBe("Cancel");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete note" }));
    });
    expect(onDelete).toHaveBeenCalledTimes(1);
    const fd = onDelete.mock.calls[0]![0];
    expect(fd instanceof FormData, "the action was not handed the form").toBe(true);
    expect(fd.get("noteId")).toBe("41");
  });

  it("Cancel deletes nothing", () => {
    const onDelete = vi.fn(async (): Promise<NoteResult> => ({ ok: true }));
    show(vi.fn(async (): Promise<NoteResult> => ({ ok: true })), onDelete);
    fireEvent.click(screen.getByRole("button", { name: "Delete this note" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onDelete).not.toHaveBeenCalled();
  });
});
