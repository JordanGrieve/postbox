import { describe, expect, it } from "vitest";
import { readFields, readFieldsAndRepeats } from "../lib/request-fields";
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

/** The ticket the contact route builds from a form with these fields too. */
async function enquiry(more: [string, string][]) {
  const { fields, repeats } = await readFieldsAndRepeats(posted([...WHO, ...more]));
  return readContactSubmission(fields, repeats);
}

const lines = async (more: [string, string][]) =>
  (await enquiry(more)).extras.map((e) => `${e.label}: ${e.value}`);

/*
  A group of tick boxes posts one entry for each box ticked, under one name.
  Only the last was kept, so three services read as one.
*/
describe("a group of tick boxes", () => {
  it.each(["services[]", "services", "contact[services][]"])(
    "reaches the inbox with every box ticked in %s",
    async (name) => {
      expect(
        await lines([[name, "Cleaning"], [name, "Gardening"], [name, "Painting"]]),
      ).toEqual(["Services: Cleaning, Gardening, Painting"]);
    },
  );

  it("is shown in full when it also gives the ticket its subject", async () => {
    const read = await enquiry([["topic", "Cakes"], ["topic", "Bread"]]);
    expect(read.subject).toBe("Bread");
    expect(read.extras).toEqual([{ label: "Topic", value: "Cakes, Bread" }]);
  });

  it("leaves out the hidden 0 before a single box, and keeps an order's zeros", async () => {
    expect(
      await lines([
        ["gift_wrap", "0"], ["gift_wrap", "Yes"],
        ["qty[]", "0"], ["qty[]", "2"], ["qty[]", "2"],
        ["boxes[]", "0"], ["boxes[]", "1"],
        ["days[]", ""], ["days[]", "Monday"],
      ]),
    ).toEqual(["Gift wrap: Yes", "Qty: 0, 2, 2", "Boxes: 0, 1", "Days: Monday"]);
  });

  it.each([
    [["no", "yes"], "yes"],
    [["true", "false"], "true"],
    [["Off", "I agree"], "I agree"],
    [["no", "no"], "no, no"],
  ])("reads %j for one consent box as %s", async (given, answer) => {
    expect(await lines(given.map((v): [string, string] => ["marketing", v]))).toEqual([
      `Marketing: ${answer}`,
    ]);
  });

  it("hides a card number typed into four boxes", async () => {
    expect(
      await lines([["c[]", "4000"], ["c[]", "0566"], ["c[]", "5566"], ["c[]", "5556"]]),
    ).toEqual(["C: left out, as it looked private"]);
  });

  it("stops at a limit, however many are posted", async () => {
    const many = Array.from({ length: 5_000 }, (_, i): [string, string] => ["q[]", `a${i}`]);
    const { repeats } = await readFieldsAndRepeats(posted(many));
    expect(repeats.get("q[]")).toHaveLength(250);
    // The shortest answers there are, and the client can still see it was cut.
    const [line] = await lines(many.map(([name]): [string, string] => [name, "a"]));
    expect(line).toMatch(/a, a…$|a,…$/);
  });

  it("shows sizes and quantities, however many there are", async () => {
    const hidden: string[] = [];
    for (let first = 20; first <= 60; first += 1) {
      const sizes = Array.from({ length: 24 }, (_, i) => String(first + i * 2));
      const [line] = await lines(sizes.map((size): [string, string] => ["sizes[]", size]));
      if (line !== `Sizes: ${sizes.join(", ")}`) hidden.push(line);
    }
    expect(hidden).toEqual([]);
  });
});

/*
  Joining these refused real people: an address typed twice is not one address,
  and a guest's is not the customer's.
*/
describe("a name or email given twice", () => {
  it.each([
    [["email[]", "Priya@example.com"], ["email[]", "priya@example.com"]],
    [["guests[name][]", "Sam"], ["guests[email][]", "sam@example.com"], ["guests[email][]", "al@example.com"]],
  ] as [string, string][][])("leaves the customer who they were", async (...more) => {
    const read = await enquiry(more);
    expect([read.name, read.email]).toEqual(["Priya", "priya@example.com"]);
  });

  it("is not said again when both are the same", async () => {
    expect(await lines([["email", "priya@example.com"], ["name", "Priya"]])).toEqual([]);
  });

  it("is still the last one given, and the spam trap reads the same", async () => {
    expect(
      await readFields(
        posted([["email[]", "a@example.com"], ["email[]", "b@example.com"], ["company", "Acme"], ["company", ""]]),
      ),
    ).toEqual({ "email[]": "b@example.com", company: "" });
  });
});
