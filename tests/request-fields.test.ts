import { describe, expect, it } from "vitest";
import { readFields } from "../lib/request-fields";
import { readContactSubmission } from "../lib/submission-fields";

/** What a browser posts when a form is sent, with names allowed to repeat. */
function posted(entries: [string, string][]): Request {
  return new Request("https://postbox.test/api/tickets/key", {
    method: "POST",
    body: new URLSearchParams(entries),
  });
}

const WHO: [string, string][] = [
  ["name", "Priya"],
  ["email", "priya@example.com"],
  ["message", "Can you quote for this?"],
];

/*
  A group of tick boxes posts one entry for each box ticked, under one name.
  Only the last was kept, so three services read as one.
*/
describe("a group of tick boxes", () => {
  it.each(["services[]", "services", "contact[services][]"])(
    "reaches the inbox with every box ticked in %s",
    async (name) => {
      const fields = await readFields(
        posted([...WHO, [name, "Cleaning"], [name, "Gardening"], [name, "Painting"]]),
      );
      expect(readContactSubmission(fields).extras).toEqual([
        { label: "Services", value: "Cleaning, Gardening, Painting" },
      ]);
    },
  );

  it("leaves out the hidden 0 a form puts before a box, and repeats", async () => {
    const fields = await readFields(
      posted([["gift_wrap", "0"], ["gift_wrap", "Yes"], ["size[]", "L"], ["size[]", "L"]]),
    );
    expect(fields).toEqual({ gift_wrap: "Yes", "size[]": "L" });
  });

  it("never joins two addresses or names into one", async () => {
    const fields = await readFields(
      posted([...WHO, ["email", "priya@work.example.com"], ["name", "Priya S"]]),
    );
    const read = readContactSubmission(fields);
    expect(read.email).toBe("priya@work.example.com");
    expect(read.name).toBe("Priya S");
  });

  it("stops at a limit, however many are posted", async () => {
    const many = Array.from({ length: 5_000 }, (_, i): [string, string] => ["q[]", `a${i}`]);
    const fields = await readFields(posted(many));
    expect(fields["q[]"].split(", ")).toHaveLength(50);
  });
});
