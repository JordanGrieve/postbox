"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/Button";
import LiveRegion from "@/components/LiveRegion";
import { EditorActions, SettingRow, escapeCloses, useFieldError, useSave, type Done } from "../SettingRow";

/**
 * The interactive parts of Settings → Billing (20 Nov 2026 design): choosing
 * a plan, opening the Stripe portal, and asking us to close the workspace.
 * Everything else on the page is a fact the server renders.
 *
 * Stripe's URLs are another origin, so navigation is window.location.assign,
 * not the router. The checkout route refuses a second subscription and says
 * to use Manage instead (lib/stripe.ts checkoutRefusal).
 */

function go(url: string) {
  window.location.assign(url);
}

/** The plan last pressed, across the cards: a slower earlier answer loses. */
let lastChosen = "";

/**
 * Why Stripe did not open. It takes focus, as every refused submit does
 * (STYLE-GUIDE §5): there is no field here for the error to be about.
 */
function OpenError({ error }: { error: string | null }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (error) ref.current?.focus();
  }, [error]);
  return (
    <LiveRegion as="span" kind="alert" className="stg-biz-note" ref={ref} focusable>
      {error}
    </LiveRegion>
  );
}

/**
 * A plan card's button: straight to Stripe's checkout, which shows the price
 * again and takes the card. Only the plan's id is sent. Pressing a second
 * plan while the first is opening goes to the second.
 */
export function ChoosePlanButton({ id, name }: { id: string; name: string }) {
  const { save, saving, error } = useSave<{ url?: string }>("/api/billing/checkout", {
    method: "POST",
    refresh: false,
  });
  return (
    <>
      <Button
        variant="secondary"
        wide
        aria-disabled={saving || undefined}
        onClick={async () => {
          // Before the guard: pressing a plan again while it is opening
          // makes it the last one pressed.
          lastChosen = id;
          if (saving) return;
          const result = await save({ plan: id });
          if (result?.url && lastChosen === id) go(result.url);
        }}
      >
        {saving ? "Opening…" : `Choose ${name}`}
      </Button>
      <OpenError error={error} />
    </>
  );
}

/** Opens the Stripe portal: card, invoices, plan changes, cancelling. */
export function ManageBillingButton() {
  const { save, saving, error } = useSave<{ url?: string }>("/api/billing/portal", {
    method: "POST",
    refresh: false,
  });
  return (
    <>
      <Button
        wide
        aria-label="Manage billing in Stripe"
        aria-disabled={saving || undefined}
        onClick={async () => {
          if (saving) return;
          const result = await save({});
          if (result?.url) go(result.url);
        }}
      >
        {saving ? "Opening…" : "Manage"}
      </Button>
      <OpenError error={error} />
    </>
  );
}

/** "Close this workspace" — a request to us, never a delete. */
export function CloseWorkspaceRow({
  workspaceName,
  email,
}: {
  workspaceName: string;
  email: string;
}) {
  const [sent, setSent] = useState(false);

  /*
    ── THE SAME ROW BEFORE AND AFTER ──
    Until 28 Nov 2026 a sent request swapped this whole row for a new one
    whose role="status" mounted with its text, and took the focused button
    with it: nothing was announced and focus fell to <body>. The SettingRow
    now stays; its always-mounted status region says the request went, and
    with no action left, focus lands on the row's value.
  */
  return (
    <SettingRow
      label="Close this workspace"
      read={<span className="stg-biz-value">{sent ? "Request sent" : "Close this workspace"}</span>}
      savedText={`Request sent. We’ll email ${email} to confirm before anything is deleted.`}
      actionHidden={sent}
      // Once sent, the status region carries the sentence; a note as well
      // would print it twice.
      note={
        sent ? undefined : (
        <>
          Deletes your messages, newsletters and subscribers for good.{" "}
          <Link prefetch={false} href="/settings/website" className="stg-biz-inline">
            Download your data
          </Link>{" "}
          first if you want to keep it.
        </>
        )
      }
      quietNote
      actionText="Close workspace"
      actionLabel={`Close workspace ${workspaceName}`}
      danger
      hideLabel
      editor={(done) => (
        <CloseRequest
          workspaceName={workspaceName}
          done={done}
          onSent={() => {
            setSent(true);
            done(true);
          }}
        />
      )}
    />
  );
}

function CloseRequest({
  workspaceName,
  done,
  onSent,
}: {
  workspaceName: string;
  done: Done;
  onSent: () => void;
}) {
  const [reason, setReason] = useState("");
  const { save, saving, error } = useSave<{ ok?: boolean }>("/api/workspace/close-request", {
    method: "POST",
    refresh: false,
  });
  const { errorId, fieldProps } = useFieldError(error);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (await save({ reason })) onSent();
  }

  return (
    <form className="stg-biz-editor" onSubmit={submit}>
      <p className="stg-biz-confirm">
        We’ll close <b>{workspaceName}</b> for you. Nothing is deleted until we’ve
        confirmed with you by email.
      </p>
      <label className="stg-field">
        <span className="stg-field-label">Anything we should know? (optional)</span>
        <textarea
          className="stg-input stg-textarea"
          name="reason"
          rows={3}
          maxLength={1000}
          value={reason}
          autoFocus
          {...fieldProps}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={escapeCloses(done)}
        />
      </label>
      <EditorActions
        saving={saving}
        saveText="Ask us to close it"
        onCancel={() => done(false)}
        error={error}
        errorId={errorId}
      />
    </form>
  );
}
