import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  messageWithExtras,
  normaliseFieldName,
  readContactSubmission,
  readSignupSubmission,
} from "../lib/submission-fields";

/**
 * Reading a contact form we did not write.
 *
 * ── THE BUG THIS PINS ──
 *
 * Both public endpoints read `fields.name`, `fields.email` and
 * `fields.message` by their exact spellings. Almost no real form uses them,
 * including on the two platforms most small businesses are actually on — so
 * "point your form's action at this URL", the simplest mode we offer and the
 * one a non-technical client picks, posted three empty strings from a Shopify
 * or WordPress site and got back "Missing required field(s): name, email,
 * message."
 *
 * Found on 14 Sep 2026 while preparing a walkthrough on a real Shopify store
 * before a single enquiry had been sent. The bodies below are the field names
 * those platforms genuinely emit, which is the only reason this file is worth
 * anything: a test written against invented field names would have passed
 * against the broken code too.
 */

describe("normaliseFieldName", () => {
  it("takes the word out of a namespaced field", () => {
    expect(normaliseFieldName("contact[name]")).toBe("name");
    expect(normaliseFieldName("contact[email]")).toBe("email");
    expect(normaliseFieldName("form_fields[message]")).toBe("message");
  });

  it("takes the INNERMOST segment, for the platforms that nest", () => {
    expect(normaliseFieldName("data[contact][email]")).toBe("email");
  });

  it("folds punctuation and case, so one field is not three keys", () => {
    expect(normaliseFieldName("your-name")).toBe("yourname");
    expect(normaliseFieldName("your_name")).toBe("yourname");
    expect(normaliseFieldName("Your Name")).toBe("yourname");
    expect(normaliseFieldName("YOUR-NAME")).toBe("yourname");
  });

  it("does not reduce an array field to nothing", () => {
    // `tags[]` is a real Shopify spelling. An empty innermost segment must
    // fall back rather than normalising every such field to the same "" key.
    expect(normaliseFieldName("tags[]")).toBe("tags");
    expect(normaliseFieldName("contact[]")).toBe("contact");
  });
});

describe("a Shopify contact form", () => {
  // {% form 'contact' %} — the fields Shopify's own theme emits.
  const shopify = {
    form_type: "contact",
    utf8: "✓",
    "contact[name]": "Priya Raman",
    "contact[email]": "priya@example.com",
    "contact[phone]": "07700 900123",
    "contact[body]": "Do you ship to Ireland?",
  };

  it("is read correctly", () => {
    expect(readContactSubmission(shopify)).toMatchObject({
      name: "Priya Raman",
      email: "priya@example.com",
      message: "Do you ship to Ireland?",
    });
  });

  it("does not mistake Shopify's machinery for a person's words", () => {
    const r = readContactSubmission(shopify);
    expect(r.subject).not.toBe("contact");
    expect(r.name).not.toBe("✓");
    expect(r.message).not.toBe("contact");
  });
});

describe("a WordPress Contact Form 7 form", () => {
  it("is read correctly", () => {
    expect(
      readContactSubmission({
        "your-name": "Marcus Bell",
        "your-email": "marcus@example.com",
        "your-subject": "Order ORD-4821",
        "your-message": "It arrived damaged.",
        _wpnonce: "a1b2c3",
        _wp_http_referer: "/contact/",
      }),
    ).toEqual({
      name: "Marcus Bell",
      email: "marcus@example.com",
      subject: "Order ORD-4821",
      message: "It arrived damaged.",
      extras: [],
    });
  });
});

/*
  Until 28 Dec 2026 every other answer was read off the form and dropped, and
  neither the client nor the customer was told.
*/
describe("the answers we have no column for", () => {
  const LEFT_OUT = "left out, as it looked private";
  const filled = (more: Record<string, string>) =>
    readContactSubmission({
      name: "Priya",
      email: "priya@example.com",
      message: "Where is my order?",
      ...more,
    });

  it("are kept, named as the form named them, under the message", () => {
    const s = filled({ phone: "07700 900123", order_number: "ORD-4821", "contact[Delivery Date]": "Friday" });
    expect(s.extras).toEqual([
      { label: "Phone", value: "07700 900123" },
      { label: "Order number", value: "ORD-4821" },
      { label: "Delivery date", value: "Friday" },
    ]);
    expect(messageWithExtras(s.message, s.extras)).toBe(
      "Where is my order?\n\nPhone: 07700 900123\nOrder number: ORD-4821\nDelivery date: Friday",
    );
  });

  it("leaves a message with nothing else exactly as it was", () => {
    expect(messageWithExtras("Hello", filled({ phone: "  " }).extras)).toBe("Hello");
  });

  it("never include a password, a card, a token or our own trap", () => {
    const s = filled({
      password: "hunter2",
      account_password: "hunter2",
      cardNumber: "4242424242424242",
      cvc: "123",
      "g-recaptcha-response": "03AG",
      csrf_token: "abc",
      _wpnonce: "abc",
      pb_hp_company: "bot",
      utm_source: "news",
      form_id: "7",
    });
    // Named, so the client knows there was one, and never shown.
    expect(s.extras).toEqual(
      ["Password", "Account password", "Card number", "Cvc"].map((label) => ({ label, value: LEFT_OUT })),
    );
    expect(messageWithExtras(s.message, s.extras)).not.toMatch(/hunter2|4242|123|03AG|abc|bot/);
  });

  it.each([
    "card[number]", "credit_card[number]", "payment[card][number]",
    "card[security_code]", "security_code", "credit_card[verification_value]",
    "cc-csc", "card_num", "ccnum", "expiry_date", "exp_month", "password[first]",
    "user[password][confirm]", "account[password][]", "user[pass]", "pass", "pass1",
    "user_pass", "passphrase", "pin", "user[pin]", "otp", "ssn",
    "national_insurance_number", "routing_number", "client_secret", "ccv",
    "cardcvv", "cvv_code", "pin_number", "card_pin", "Passwort", "mot_de_passe",
    "contraseña", "session_id", "auth_key", "api_key", "gift_token", "authorization",
    "pw", "user[pw]", "Kennwort", "clave", "access_key", "security_answer",
    "current_pin", "confirm_pass", "user[pin][confirm]", "member[pin][confirm]", "new-pw",
  ])("hide what was typed into %s", (field) => {
    const { extras } = filled({ [field]: "s3cr3t-value" });
    expect(extras).toEqual([{ label: expect.any(String), value: LEFT_OUT }]);
  });

  it.each([
    "PHPSESSID", "csrfmiddlewaretoken", "authenticity_token", "token", "contact[tags]", "id",
    "gform_submit", "is_submit_3", "state_3", "hs_context", "hubspotutk", "form_build_id",
    "ak_js_1", "altcha", "page_url", "user_agent", "msclkid", "mc_eid", "utm_source",
  ])("leave out %s, which no customer typed", (field) => {
    expect(filled({ [field]: "s3cr3t-value" }).extras).toEqual([]);
  });

  it("hide a card number typed into any other field", () => {
    for (const typed of [
      "4242424242424242", "my card is 4242 4242 4242 4242 thanks", "3782-822463-10005",
      "4242 4242 4242 4242 12/27 123", "4242424242424242 123", "4242.4242.4242.4242",
      "4242 - 4242 - 4242 - 4242", "order 12 4242 4242 4242 4242",
    ]) {
      expect(filled({ anything_else: typed }).extras, typed).toEqual([
        { label: "Anything else", value: LEFT_OUT },
      ]);
    }
    // One digit out, and a phone's IMEI: neither is a card.
    for (const typed of ["4242424242424241", "490154203237518"]) {
      expect(filled({ imei: typed }).extras, typed).toEqual([{ label: "Imei", value: typed }]);
    }
  });

  it("show every pair of dates in a year, which has a card's sixteen digits", () => {
    const day = (n: number) => new Date(Date.UTC(2027, 0, n)).toISOString().slice(0, 10);
    const british = (iso: string) => iso.split("-").reverse().join(".");
    const hidden: string[] = [];
    for (let n = 1; n <= 365; n += 1) {
      const [from, to] = [day(n), day(n + 7)];
      for (const typed of [`${from} - ${to}`, `${from} ${to}`, `${british(from)} - ${british(to)}`]) {
        if (filled({ dates: typed }).extras[0]?.value !== typed) hidden.push(typed);
      }
    }
    for (let year = 1990; year <= 2050; year += 1) {
      const typed = [year, year + 1, year + 2, year + 3].join(", ").replaceAll(",", "");
      if (filled({ years: typed }).extras[0]?.value !== typed) hidden.push(typed);
    }
    expect(hidden).toEqual([]);
  });

  it.each([
    "2027-01-15 4242-4242-4242-4242", "4242-4242-4242-4242-12-27", "4242 4242 4242 4242-12-27",
    "4242.4242.4242.4242.12.27", "12-27-4242-4242-4242-4242", "2223 0031 2200 3222",
    // Test cards that end like a year, beside an expiry; then the other lengths.
    "4242-4242-4242-1909-12-27", "4242 4242 4242 1909-12-27", "4242.4242.4242.1909.12.27",
    "30569309025904", "3056 9309 0259 04", "6205500000000000004", "6205 5000 0000 0000 004",
  ])("still hide the card in %s", (typed) => {
    expect(filled({ notes: typed }).extras[0]?.value).toBe(LEFT_OUT);
  });

  it("hide a card number the length limit would cut in two", () => {
    const typed = `${"x".repeat(488)} 4242 4242 4242 4242`;
    expect(filled({ notes: typed }).extras).toEqual([{ label: "Notes", value: LEFT_OUT }]);
    // One well past the limit is never shown, so the rest can be.
    const [long] = filled({ notes: `${"x".repeat(2000)} 4242 4242 4242 4242` }).extras;
    expect(long.value).toBe(`${"x".repeat(499)}…`);
  });

  it("never end on half an emoji", () => {
    const [extra] = filled({ story: `${"x".repeat(498)}🎂${"y".repeat(50)}` }).extras;
    expect(extra.value).toBe(`${"x".repeat(498)}…`);
  });

  it("keep a leaving date, card notes, a PIN code and names in any alphabet", () => {
    expect(
      filled({
        check_out: "12 January",
        card_notes: "Happy birthday Sam",
        "PIN code": "560001",
        day_pass: "Two adults",
        access_key_location: "With the neighbour",
        shipping_method: "Collect",
        "shipping[method]": "Courier",
        "order[id]": "10492",
        referrer: "Jane Smith",
        "नाम": "प्रिया",
        state: "Ohio",
        "Телефон": "07700 900123",
        "pet[name]": "Rex",
        "billing[city]": "Stroud",
        "shipping[city]": "Bath",
      }).extras.map((e) => `${e.label}: ${e.value}`),
    ).toEqual([
      "Check out: 12 January",
      "Card notes: Happy birthday Sam",
      "Pin code: 560001",
      "Day pass: Two adults",
      "Access key location: With the neighbour",
      "Shipping method: Collect",
      "Method: Courier",
      "Id: 10492",
      "Referrer: Jane Smith",
      "नाम: प्रिया",
      "State: Ohio",
      "Телефон: 07700 900123",
      "Name: Rex",
      "City: Stroud",
      "City: Bath",
    ]);
    expect(filled({ checkout: "Check out" }).extras, "Shopify's button").toEqual([]);
    expect(filled({ referrer: "https://shop.example.com/" }).extras).toEqual([]);
  });

  it("do not repeat the name, email or message posted under a second spelling", () => {
    const s = filled({ "contact[name]": "Priya", "contact[body]": "Where is my order?" });
    expect(s.extras).toEqual([]);
  });

  it("are read in good time whatever the field is called", () => {
    const started = performance.now();
    filled({ ["[".repeat(200_000)]: "x" });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("are read in good time however long the answer is", () => {
    const answer = "4 ".repeat(2_200_000);
    const started = performance.now();
    filled({ anything: answer });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("keeps an ordinary field that only looks like one of those", () => {
    expect(filled({ postcard_design: "Robin", postcode: "GL5 1AB" }).extras).toEqual([
      { label: "Postcard design", value: "Robin" },
      { label: "Postcode", value: "GL5 1AB" },
    ]);
  });

  it("are capped, and one cannot pose as another", () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`q${i}`, "x".repeat(2000)]));
    const s = filled(many);
    expect(s.extras).toHaveLength(21);
    expect(s.extras[20]).toEqual({ label: "More answers not shown", value: "20" });
    expect(Math.max(...s.extras.map((e) => e.value.length))).toBe(500);
    expect(filled({ size: "Large\nPaid: yes" }).extras).toEqual([{ label: "Size", value: "Large Paid: yes" }]);
  });
});

describe("an Elementor form", () => {
  it("is read correctly", () => {
    expect(
      readContactSubmission({
        "form_fields[name]": "Ana Silva",
        "form_fields[email]": "ana@example.com",
        "form_fields[message]": "Can I book for twelve people?",
      }),
    ).toMatchObject({ name: "Ana Silva", message: "Can I book for twelve people?" });
  });
});

describe("a form somebody wrote by hand", () => {
  it("still reads the documented names, unchanged", () => {
    // The whole existing world. If this ever regresses, every installation in
    // production breaks at once.
    expect(
      readContactSubmission({
        name: "Sam Okafor",
        email: "sam@example.com",
        message: "Hello",
        subject: "Hi",
      }),
    ).toEqual({
      name: "Sam Okafor",
      email: "sam@example.com",
      message: "Hello",
      subject: "Hi",
      extras: [],
    });
  });

  it("prefers the documented name when a form carries both spellings", () => {
    // Order is the contract: the exact name we ask for always wins, so an
    // integration that did it properly cannot be overridden by a stray field.
    expect(
      readContactSubmission({
        name: "Correct",
        "contact[name]": "Wrong",
        email: "a@b.co",
        message: "m",
      }).name,
    ).toBe("Correct");
  });

  it("joins a split first and last name", () => {
    expect(
      readContactSubmission({
        firstname: "Emma",
        lastname: "Fitzgerald",
        email: "emma@example.com",
        message: "Hello",
      }).name,
    ).toBe("Emma Fitzgerald");
  });

  it("takes either half when only one is given", () => {
    expect(
      readContactSubmission({ fname: "Emma", email: "e@x.co", message: "m" }).name,
    ).toBe("Emma");
  });

  it("reads the common wordings for a message box", () => {
    for (const key of ["comments", "enquiry", "question", "details", "body"]) {
      expect(
        readContactSubmission({ name: "A", email: "a@b.co", [key]: "the words" })
          .message,
        `a form calling its message box "${key}" was read as empty`,
      ).toBe("the words");
    }
  });
});

describe("what it refuses to do", () => {
  it("returns empty rather than guessing at numbered fields", () => {
    /*
     * WPForms posts wpforms[fields][0] and Gravity Forms posts input_1. The
     * digits carry no meaning, and a guess would file a phone number as a name
     * on somebody's real enquiry. An honest 400 sends them to the JavaScript
     * snippet or the AI prompt, which can see the form and map it properly.
     */
    const r = readContactSubmission({
      "wpforms[fields][0]": "Priya Raman",
      "wpforms[fields][1]": "priya@example.com",
      "wpforms[fields][2]": "Do you ship to Ireland?",
      "wpforms[id]": "42",
    });
    expect(r.name).toBe("");
    expect(r.email).toBe("");
    expect(r.message).toBe("");
  });

  it("skips a field that is present but empty, and keeps looking", () => {
    expect(
      readContactSubmission({
        email: "   ",
        "contact[email]": "real@example.com",
        name: "A",
        message: "m",
      }).email,
    ).toBe("real@example.com");
  });

  it("never treats a password or a CSRF token as content", () => {
    // The snippet now posts EVERY field the form has, so these arrive.
    const r = readContactSubmission({
      password: "hunter2",
      csrf_token: "abc",
      authenticity_token: "def",
      "g-recaptcha-response": "ghi",
      name: "A",
      email: "a@b.co",
      message: "m",
    });
    expect(JSON.stringify(r)).not.toContain("hunter2");
    expect(JSON.stringify(r)).not.toContain("abc");
    expect(JSON.stringify(r)).not.toContain("ghi");
  });
});

describe("the endpoints actually use it", () => {
  /*
   * The gap a break-test found, and the reason this block exists.
   *
   * Every assertion above proves the pure function is right. Not one of them
   * noticed when the ROUTE was reverted to `fields.name ?? ""` — which is the
   * defect itself, restored, with the whole suite green. A correct function
   * nobody calls is the bug.
   */
  /**
   * Source with its comments removed.
   *
   * The first version asserted against the raw file and failed on the comment
   * that EXPLAINS the fix — which names `fields.name` in prose. A guard that
   * trips on its own documentation trains people to weaken it.
   */
  function code(path: string): string {
    const raw = readFileSync(join(process.cwd(), path), "utf8");
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/^[ \t]*\/\/.*$/gm, " ");
    // The stripper must not eat the file; a mangled empty string would make
    // every `not.toContain` below pass for the wrong reason.
    expect(stripped).toContain("export async function POST");
    return stripped;
  }

  const ticketsRoute = code("app/api/tickets/[id]/route.ts");
  const subscribeRoute = code("app/api/subscribe/[key]/route.ts");

  it("the contact endpoint reads by meaning", () => {
    expect(ticketsRoute).toContain("readContactSubmission(fields, repeats)");
  });

  it("the contact endpoint no longer reaches for the exact spellings", () => {
    // `fields.name`, `fields.email`, `fields.message`, `fields.subject` —
    // the four reads that only ever worked on a form written to our docs.
    for (const field of ["name", "email", "message", "subject"]) {
      expect(
        ticketsRoute,
        `the route reads fields.${field} directly again`,
      ).not.toContain(`fields.${field}`);
      expect(ticketsRoute).not.toContain(`fields["${field}"]`);
    }
  });

  it("the signup endpoint reads by meaning too", () => {
    expect(subscribeRoute).toContain("readSignupSubmission(fields)");
    expect(subscribeRoute).not.toContain("parseSignupInput(fields)");
  });
});

describe("the newsletter signup reads the same way", () => {
  it("accepts a Shopify signup", () => {
    // What one client's own "opening soon" form posts today.
    expect(
      readSignupSubmission({
        form_type: "customer",
        utf8: "✓",
        "contact[email]": "priya@example.com",
      }),
    ).toEqual({ email: "priya@example.com", name: "" });
  });

  it("still accepts our own pasted form", () => {
    expect(
      readSignupSubmission({ email: "a@b.co", name: "Ana" }),
    ).toEqual({ email: "a@b.co", name: "Ana" });
  });
});
