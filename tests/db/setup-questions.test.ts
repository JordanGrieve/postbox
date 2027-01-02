import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "@/lib/auto-reply";
import { getAutoReplyConfig, saveAutoReplyConfig } from "@/lib/auto-reply-send";
import { getWorkspaceById, updateWorkspace } from "@/lib/data";
import type { SetupAnswers } from "@/lib/setup-answers";
import { saveSetupAnswers, skipSetupQuestions } from "@/lib/setup-store";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/** The setup questions as they are stored (2 Jan 2027). */

/** Required, so a new question does not compile until it is here to be looked for. */
const ANSWERS = {
  name: "Mill Lane Bakery",
  siteBuilder: "wix",
  hours: { days: [2, 3, 4, 5, 6], start: "08:00", end: "14:00" },
  timezone: "Europe/Dublin",
  autoReply: true,
  postalAddress: "12 Mill Lane, Stroud",
} satisfies Required<SetupAnswers>;

describe("the setup questions", () => {
  let ws: ThrowawayWorkspace;
  let other: ThrowawayWorkspace;

  beforeAll(async () => {
    [ws, other] = await Promise.all([throwawayWorkspace("setup"), throwawayWorkspace("setup-other")]);
  });
  afterAll(async () => {
    await Promise.all([ws?.remove(), other?.remove()]);
  });

  it("a new workspace has not been asked", async () => {
    expect(await getWorkspaceById(ws.id)).toMatchObject({ setupAskedAt: null, siteBuilder: null });
  });

  it("skipping is remembered and answers nothing", async () => {
    await skipSetupQuestions(ws.id);
    const row = await getWorkspaceById(ws.id);
    expect(row?.setupAskedAt).toBeInstanceOf(Date);
    expect(row).toMatchObject({ name: ws.name, siteBuilder: null, postalAddress: null });
    expect(await getAutoReplyConfig(ws.id)).toBeNull();
  });

  it("the answers fill in the business and turn the auto-reply on, in one workspace only", async () => {
    await saveSetupAnswers(ws.id, ANSWERS);
    expect(await getWorkspaceById(ws.id)).toMatchObject({
      name: "Mill Lane Bakery",
      siteBuilder: "wix",
      postalAddress: "12 Mill Lane, Stroud",
      setupAskedAt: expect.any(Date),
    });
    expect(await getAutoReplyConfig(ws.id)).toEqual({
      ...DEFAULT_CONFIG,
      enabled: true,
      businessHours: ANSWERS.hours,
      timezone: "Europe/Dublin",
    });

    expect(await getWorkspaceById(other.id)).toMatchObject({ name: other.name, setupAskedAt: null });
    expect(await getAutoReplyConfig(other.id)).toBeNull();
  });

  it("no answer to a question empties it, and a workspace that is gone gets no auto-reply", async () => {
    await saveSetupAnswers(ws.id, { ...ANSWERS, siteBuilder: null, postalAddress: null });
    expect(await getWorkspaceById(ws.id)).toMatchObject({ siteBuilder: null, postalAddress: null });
    await saveSetupAnswers(ws.id, ANSWERS);

    const gone = await throwawayWorkspace("setup-gone");
    await gone.remove();
    await saveSetupAnswers(gone.id, ANSWERS);
    expect(await getAutoReplyConfig(gone.id)).toBeNull();
  });

  it("answering again keeps the message and the address that were not asked about", async () => {
    await saveAutoReplyConfig(ws.id, {
      ...DEFAULT_CONFIG,
      enabled: true,
      subject: "Hello from Mill Lane",
      body: "Back soon.",
      outOfHoursBody: null,
      scheduleMode: "business_hours",
      skipIfTeammateReplied: false,
    });
    await updateWorkspace(ws.id, { legalName: "Mill Lane Bakery Ltd" });

    await saveSetupAnswers(ws.id, { ...ANSWERS, autoReply: false, postalAddress: undefined });

    expect(await getAutoReplyConfig(ws.id)).toMatchObject({
      enabled: false,
      subject: "Hello from Mill Lane",
      body: "Back soon.",
      outOfHoursBody: null,
      scheduleMode: "business_hours",
      skipIfTeammateReplied: false,
      businessHours: ANSWERS.hours,
    });
    expect(await getWorkspaceById(ws.id)).toMatchObject({
      legalName: "Mill Lane Bakery Ltd",
      postalAddress: "12 Mill Lane, Stroud",
    });
  });
});
