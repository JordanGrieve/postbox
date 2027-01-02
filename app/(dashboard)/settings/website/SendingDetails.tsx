"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/Button";
import ConfirmButton from "@/components/ConfirmButton";
import CopyButton from "@/components/CopyButton";
import LiveRegion from "@/components/LiveRegion";
import type { DnsRecord } from "@/db/schema";
import { dnsProviderName, type SendingDomainView } from "@/lib/sending-domain";
import {
  EditorActions,
  SettingRow,
  escapeCloses,
  useFieldError,
  useSave,
  type Done,
} from "../SettingRow";

/**
 * Settings → Website & email → Sending: the address a workspace's emails come
 * from, and everything it takes to make that its own (1 Jan 2027).
 *
 * ── THE ROW SHOWS THE ADDRESS IN USE ──
 * Until the shop's records are found that is Postbox's, so the row says ours
 * and the note under it says what is coming. Showing theirs early would be
 * telling them something their customers can see is not true.
 *
 * ── THE DOMAIN IS HELD HERE, AND THE PAGE IS REFRESHED TOO ──
 * Each answer from the server carries the new domain. Showing it at once keeps
 * the words and the rows in step, and lets focus go somewhere that exists. The
 * refresh is for the Back button, which draws this page from the router's copy.
 */

const SENDER = "/api/workspace/sender";

type Answer = { domain: SendingDomainView };

export default function SendingDetails({
  name,
  postboxAddress,
  mayAdd,
  stored,
}: {
  name: string;
  /** Ours, in use until theirs works. */
  postboxAddress: string;
  /** hasOwnAddress(plan) in lib/pricing.ts: everybody but a trial. */
  mayAdd: boolean;
  stored: SendingDomainView | null;
}) {
  const [domain, setDomain] = useState(stored);
  const [said, setSaid] = useState("");
  const saidRef = useRef<HTMLElement>(null);

  const working = domain?.status === "verified";
  const settingUp = domain !== null && !working;

  // The answer is under the button, which on a phone can be the last thing on
  // the screen. And Check now and Remove go away with the records, taking the
  // focus that pressed them, so it goes to the answer.
  useEffect(() => {
    if (!said) return;
    saidRef.current?.scrollIntoView({ block: "nearest" });
    if (!settingUp && document.activeElement === document.body) saidRef.current?.focus();
  }, [settingUp, said]);

  function removed() {
    setDomain(null);
    setSaid("Removed. Your emails come from Postbox’s address.");
  }

  return (
    <section className="stg-biz-group stg-sending">
      <h2 className="stg-biz-heading">Sending</h2>
      <dl className="stg-biz">
        <SettingRow
          // Postbox sends newsletters from another address of its own, so until
          // theirs works this row can only speak for replies.
          label={working ? "Your emails come from" : "Your replies come from"}
          read={
            <span className="stg-biz-value">
              {`${name} <${working ? domain.address : postboxAddress}>`}
            </span>
          }
          note={noteFor(domain, mayAdd)}
          quietNote={!settingUp || (domain.status === "pending" && !domain.workedBefore)}
          // Nothing is saved any more once it has been removed.
          savedText={domain ? undefined : ""}
          actionText={working ? "Change" : "Use your own address"}
          actionLabel={working ? "Change your address" : "Use your own address"}
          actionHidden={settingUp || (domain === null && !mayAdd)}
          editor={(done, labelId) => (
            <AddressEditor
              domain={domain}
              labelId={labelId}
              done={done}
              onSaved={(next) => {
                setSaid("");
                setDomain(next);
              }}
              onRemoved={removed}
            />
          )}
        />
        {settingUp && (
          <RecordsRow
            domain={domain}
            onChecking={() => setSaid("")}
            onChecked={(next) => {
              setDomain(next);
              setSaid(checkResult(next));
            }}
            onRemoved={removed}
          />
        )}
      </dl>
      <LiveRegion className="stg-biz-confirm" ref={saidRef} focusable>
        {said}
      </LiveRegion>
    </section>
  );
}

/** What the owner needs to know about the address in use, if anything. */
function noteFor(domain: SendingDomainView | null, mayAdd: boolean): string | null {
  if (domain === null) return mayAdd ? null : "You can use your own address once you’re on a plan.";
  if (domain.status === "verified") return null;
  // First, because Resend goes back to "pending" each time it looks again.
  if (domain.workedBefore) {
    const missing = domain.records.some((r) => !r.found);
    return `${domain.address} has stopped working, so your emails come from Postbox’s address for now.${
      missing ? " Check that the records below are all still in place." : ""
    }`;
  }
  return domain.status === "pending"
    ? `${domain.address} takes over as soon as its records are found, even if you close this page.`
    : `The records for ${domain.address} were never found, so your emails still come from Postbox’s address. Add them, then check again.`;
}

function checkResult(domain: SendingDomainView): string {
  if (domain.status === "verified") return `Your emails now come from ${domain.address}.`;
  const total = domain.records.length;
  const found = domain.records.filter((r) => r.found).length;
  const wait = found < total ? " New ones can take a few hours to show up." : "";
  return `Found ${found} of ${total} records.${wait}`;
}

/** Type the address, or change the name before the @ of one that works. */
function AddressEditor({
  domain,
  labelId,
  done,
  onSaved,
  onRemoved,
}: {
  domain: SendingDomainView | null;
  labelId: string;
  done: Done;
  onSaved: (domain: SendingDomainView) => void;
  onRemoved: () => void;
}) {
  const [address, setAddress] = useState(domain?.address ?? "");
  const { save, saving, error } = useSave<Answer>(SENDER, { method: "PUT" });
  const removal = useSave(SENDER, { method: "DELETE" });
  const hintId = useId();
  const { errorId, fieldProps } = useFieldError(error, hintId);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (removal.saving) return;
    removal.clearError();
    if (address.trim() === domain?.address) return done(false);
    const answer = await save({ address });
    if (!answer) return;
    onSaved(answer.domain);
    done(true);
  }

  return (
    // noValidate: the server's sentence says what to type instead, and the
    // browser's own bubble would stop it being asked.
    <form className="stg-biz-editor" onSubmit={submit} noValidate>
      <input
        className="stg-input"
        type="email"
        value={address}
        maxLength={254}
        disabled={saving}
        autoFocus
        aria-labelledby={labelId}
        {...fieldProps}
        onChange={(e) => setAddress(e.target.value)}
        onKeyDown={escapeCloses(done)}
      />
      <span className="stg-field-hint" id={hintId}>
        {domain
          ? `You can change the part before @${domain.domain}.`
          : "One you already get email at on your own website, like hello@yourshop.com. Replies and newsletters will both come from it."}
      </span>
      {domain && (
        <span className="stg-brand-row">
          <RemoveButton
            domain={domain}
            variant="secondary"
            removal={removal}
            onRemoved={() => {
              onRemoved();
              done(false);
            }}
          />
        </span>
      )}
      <EditorActions
        saving={saving}
        canSave={address.trim() !== ""}
        onCancel={() => done(false)}
        error={removal.error ?? error}
        errorId={errorId}
      />
    </form>
  );
}

/** The records to add, whether each has been found, and a look for them now. */
function RecordsRow({
  domain,
  onChecking,
  onChecked,
  onRemoved,
}: {
  domain: SendingDomainView;
  onChecking: () => void;
  onChecked: (domain: SendingDomainView) => void;
  onRemoved: () => void;
}) {
  const check = useSave<Answer>(`${SENDER}/check`, { method: "POST" });
  const removal = useSave(SENDER, { method: "DELETE" });
  const provider = domain.dnsProvider && dnsProviderName(domain.dnsProvider);
  const empty = domain.records.length === 0;
  // A check takes seconds, and it can be removed meanwhile. The answer would
  // put it back on the screen.
  const gone = useRef(false);

  async function checkNow() {
    if (check.saving || removal.saving) return;
    removal.clearError();
    onChecking();
    const answer = await check.save(null);
    if (answer && !gone.current) onChecked(answer.domain);
  }

  return (
    <div className="stg-biz-row stg-biz-row--wide">
      <dt className="stg-biz-label">Records for {domain.domain}</dt>
      <dd className="stg-biz-body stg-dns">
        {empty ? (
          // Reloaded while it was being added, that never finished, or Resend
          // no longer has the domain.
          <p className="stg-biz-confirm">
            There are no records to show. Reload the page, or remove this and start again.
          </p>
        ) : (
          <>
            {provider && (
              <>
                {/* A new tab, because it ends on a page of Resend's that does not lead back here. */}
                <ButtonLink href={`${SENDER}/connect`} target="_blank" rel="noopener">
                  Add them at {provider}
                  <span className="stg-sr-only">&nbsp;(opens in a new tab)</span>
                </ButtonLink>
                <p className="stg-biz-confirm">
                  Opens in a new tab. Come back here once you’ve said yes to them.
                </p>
              </>
            )}
            <p className="stg-biz-confirm">
              {provider ? "Or add them yourself:" : "Add these where your domain is managed, usually where you bought it."}
            </p>
            {/* role="list": Safari drops the semantics of a list with no bullets. */}
            <ol className="stg-dns-list" role="list">
              {domain.records.map((record, i) => (
                <RecordCard
                  key={i}
                  record={record}
                  number={i + 1}
                  missing={domain.status === "pending" ? "Not found yet" : "Not found"}
                />
              ))}
            </ol>
          </>
        )}
        <div className="stg-biz-actions">
          {!empty && (
            <Button
              variant={provider ? "secondary" : "primary"}
              aria-disabled={check.saving}
              onClick={checkNow}
            >
              {check.saving ? "Checking…" : domain.status === "pending" ? "Check now" : "Check again"}
            </Button>
          )}
          <RemoveButton
            domain={domain}
            variant={empty ? "secondary" : "tertiary"}
            removal={removal}
            onRemoved={() => {
              gone.current = true;
              onRemoved();
            }}
          />
        </div>
        <LiveRegion kind="alert" className="stg-identity-warn stg-biz-error">
          {removal.error ?? check.error}
        </LiveRegion>
      </dd>
    </div>
  );
}

function RecordCard({
  record,
  number,
  missing,
}: {
  record: DnsRecord;
  number: number;
  missing: string;
}) {
  const copies = [
    { field: "Name", value: record.name },
    { field: "Value", value: record.value },
  ];
  return (
    <li className="stg-dns-record">
      <p className="stg-dns-head">
        <span>Record {number}</span>
        {record.found ? (
          <span className="stg-dns-found">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
            Found
          </span>
        ) : (
          <span className="stg-dns-missing">{missing}</span>
        )}
      </p>
      <dl className="stg-dns-fields">
        <div className="stg-dns-field">
          <dt>Type</dt>
          <dd>{record.type}</dd>
        </div>
        {copies.map(({ field, value }) => (
          <div className="stg-dns-field stg-dns-field--copy" key={field}>
            <dt>{field}</dt>
            <dd className="stg-biz-mono">{value}</dd>
            <dd>
              <CopyButton
                value={value}
                variant="tertiary"
                ariaLabel={`Copy the ${field.toLowerCase()} of record ${number}`}
              />
            </dd>
          </div>
        ))}
        {record.priority !== null && (
          <div className="stg-dns-field">
            <dt>Priority</dt>
            <dd>{record.priority}</dd>
          </div>
        )}
      </dl>
    </li>
  );
}

/** Stop using the address, after a yes. */
function RemoveButton({
  domain,
  variant,
  removal,
  onRemoved,
}: {
  domain: SendingDomainView;
  variant: "secondary" | "tertiary";
  removal: ReturnType<typeof useSave>;
  onRemoved: () => void;
}) {
  return (
    <ConfirmButton
      label={removal.saving ? "Removing…" : "Remove"}
      ariaLabel={`${removal.saving ? "Removing…" : "Remove"} ${domain.address}`}
      variant={variant}
      title={`Remove ${domain.address}?`}
      confirmText="Remove"
      onConfirm={async () => {
        if (!removal.saving && (await removal.save(null))) onRemoved();
      }}
    >
      {domain.status === "verified"
        ? "Your emails go back to coming from Postbox’s address."
        : "Your emails carry on coming from Postbox’s address."}
    </ConfirmButton>
  );
}
