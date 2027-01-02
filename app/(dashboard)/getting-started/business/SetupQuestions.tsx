"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { BusinessHours, SiteBuilder } from "@/db/schema";
import { Button, ButtonLink } from "@/components/Button";
import LiveRegion from "@/components/LiveRegion";
import {
  DEFAULT_CONFIG,
  DEFAULT_OUT_OF_HOURS_BODY,
  buildMergeValues,
  renderTemplate,
} from "@/lib/auto-reply";
import { FORM_PLATFORMS } from "@/lib/form-platforms";
import { parseSetupAnswers, type SetupField, type SetupRefusal } from "@/lib/setup-answers";
import { MAX_POSTAL_ADDRESS, MAX_WORKSPACE_NAME } from "@/lib/workspace-fields";
import HoursFields from "../../settings/auto-reply/HoursFields";
import { useFieldError } from "../../settings/SettingRow";
import { saveSetupAnswersAction, skipSetupQuestionsAction } from "./actions";

/**
 * The setup questions, on one page rather than a step at a time: there are
 * five, most arrive already answered, and seeing them all says how long it
 * will take.
 */
export default function SetupQuestions(props: {
  name: string;
  siteBuilder: SiteBuilder | null;
  hours: BusinessHours;
  /** Null until they have said, and then the browser's own is offered. */
  timezone: string | null;
  autoReply: boolean;
  /** What Yes sends. */
  message: string;
  /** What it sends while they are closed, when that is something else. */
  closedMessage: string | null;
  /** Null when their plan has no newsletters, and it is not asked. */
  postalAddress: string | null;
  /** Opened by the inbox, rather than gone to. */
  firstTime: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(props.name);
  const [siteBuilder, setSiteBuilder] = useState<SiteBuilder | "">(props.siteBuilder ?? "");
  const [hours, setHours] = useState(props.hours);
  const [zone, setZone] = useState(props.timezone);
  const browserZone = useBrowserZone();
  const timezone = zone ?? browserZone ?? DEFAULT_CONFIG.timezone;
  const [autoReply, setAutoReply] = useState(props.autoReply);
  const [postalAddress, setPostalAddress] = useState(props.postalAddress ?? "");

  const [busy, startTransition] = useTransition();
  const [refusal, setRefusal] = useState<SetupRefusal | null>(null);
  const errorFor = (field: SetupField | null) => (refusal?.field === field ? refusal.error : null);
  const nameError = useFieldError(errorFor("name"));
  const hoursError = useFieldError(errorFor("hours"));

  // To the answer a refusal is about, or to the message when it is about none.
  const form = useRef<HTMLFormElement>(null);
  const general = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!refusal) return;
    (form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? general.current)?.focus();
  }, [refusal]);

  const id = useId();

  function leave(run: () => Promise<SetupRefusal | { ok: true }>) {
    if (busy) return;
    setRefusal(null);
    startTransition(async () => {
      const result = await run().catch((): SetupRefusal => ({
        ok: false,
        field: null,
        error: "Postbox didn’t answer, so we can’t tell if that saved. Check your connection and try again.",
      }));
      if (result.ok) router.push("/inbox");
      else setRefusal(result);
    });
  }

  function save() {
    const answers = {
      name,
      siteBuilder: siteBuilder || null,
      hours,
      timezone,
      autoReply,
      ...(props.postalAddress === null ? {} : { postalAddress }),
    };
    const checked = parseSetupAnswers(answers);
    if (checked.ok) leave(() => saveSetupAnswersAction(answers));
    else setRefusal(checked);
  }

  return (
    /*
      Nothing can be answered until the page can hear it: a No chosen sooner
      stayed on screen and was saved as Yes. And only the button saves, so
      Enter in the first box cannot send answers further down, unseen, to
      questions that end in emails to somebody's customers. With no submit
      button Chrome still submits the page, answers in its address, so that
      is stopped as well.
    */
    <form
      className="stg-biz-editor stg-ask-form"
      ref={form}
      inert={browserZone === null}
      onSubmit={(e) => e.preventDefault()}
    >
      <div className="stg-ask">
        <h2 className="stg-ask-title">
          <label htmlFor={`${id}-name`}>What’s your business called?</label>
        </h2>
        <input
          id={`${id}-name`}
          className="stg-input"
          name="business"
          autoComplete="organization"
          maxLength={MAX_WORKSPACE_NAME}
          value={name}
          onChange={(e) => setName(e.target.value)}
          {...nameError.fieldProps}
        />
        <LiveRegion kind="alert" id={nameError.errorId} className="stg-identity-warn stg-biz-error">
          {errorFor("name")}
        </LiveRegion>
      </div>

      <div className="stg-ask">
        <h2 className="stg-ask-title">
          <label htmlFor={`${id}-site`}>What’s your website built with?</label>
        </h2>
        <select
          id={`${id}-site`}
          className="stg-input"
          name="site"
          aria-describedby={`${id}-site-hint`}
          value={siteBuilder}
          onChange={(e) => setSiteBuilder(e.target.value as SiteBuilder | "")}
        >
          <option value="">Choose one</option>
          {FORM_PLATFORMS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="stg-field-hint" id={`${id}-site-hint`}>
          So we can show you how to connect its contact form.
        </span>
      </div>

      <div className="stg-ask">
        <h2 className="stg-ask-title" id={`${id}-hours`}>
          When are you open?
        </h2>
        <HoursFields
          labelId={`${id}-hours`}
          value={{ hours, timezone }}
          onChange={(next) => {
            setHours(next.hours);
            setZone(next.timezone);
          }}
          fieldProps={hoursError.fieldProps}
        />
        <LiveRegion kind="alert" id={hoursError.errorId} className="stg-identity-warn stg-biz-error">
          {errorFor("hours")}
        </LiveRegion>
      </div>

      <div className="stg-ask">
        <h2 className="stg-ask-title" id={`${id}-reply`}>
          Send an automatic reply to new messages?
        </h2>
        <fieldset className="stg-biz-choices" aria-labelledby={`${id}-reply`}>
          {[
            { value: true, label: "Yes, send this for me" },
            { value: false, label: "No, I’ll answer them myself" },
          ].map((o) => (
            <label className="stg-biz-choice" key={String(o.value)}>
              <input
                type="radio"
                name="auto-reply"
                checked={autoReply === o.value}
                onChange={() => setAutoReply(o.value)}
              />
              <span className="stg-biz-choice-label">{o.label}</span>
            </label>
          ))}
        </fieldset>
        {autoReply && (
          <>
            <div className="st-email">
              <div className="st-email-body">
                {renderTemplate(
                  props.message,
                  buildMergeValues({ customerName: "Alex", source: "contact_form", workspaceName: name }),
                )}
              </div>
            </div>
            {props.closedMessage === DEFAULT_OUT_OF_HOURS_BODY && (
              <span className="stg-field-hint">
                While you’re closed, it says you’ll answer when you’re next open.
              </span>
            )}
          </>
        )}
      </div>

      {props.postalAddress !== null && (
        <div className="stg-ask">
          <h2 className="stg-ask-title">
            <label htmlFor={`${id}-address`}>What’s your postal address?</label>
          </h2>
          <textarea
            id={`${id}-address`}
            className="stg-input stg-textarea"
            name="address"
            autoComplete="street-address"
            rows={3}
            maxLength={MAX_POSTAL_ADDRESS}
            aria-describedby={`${id}-address-hint`}
            value={postalAddress}
            onChange={(e) => setPostalAddress(e.target.value)}
          />
          <span className="stg-field-hint" id={`${id}-address-hint`}>
            Printed at the foot of every newsletter, as the law requires. Leave it empty if you’re not
            sending one yet.
          </span>
        </div>
      )}

      <div className="stg-ask">
        <div className="stg-biz-actions">
          <Button aria-disabled={busy || undefined} onClick={save}>
            {busy ? "One moment…" : "Save and go to my inbox"}
          </Button>
          {props.firstTime ? (
            <Button
              variant="tertiary"
              aria-disabled={busy || undefined}
              onClick={() => leave(async () => (await skipSetupQuestionsAction(), { ok: true }))}
            >
              Skip for now
            </Button>
          ) : (
            <ButtonLink variant="tertiary" href="/getting-started">
              Cancel
            </ButtonLink>
          )}
        </div>
        <LiveRegion kind="alert" className="stg-identity-warn stg-biz-error" ref={general} focusable>
          {errorFor(null)}
        </LiveRegion>
      </div>
    </form>
  );
}

/** The time zone this browser is in. Null until the page is running in one. */
function useBrowserZone(): string | null {
  return useSyncExternalStore(
    () => () => undefined,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_CONFIG.timezone,
    () => null,
  );
}
