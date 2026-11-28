"use client";

import { useState } from "react";
import type { CampaignStatus } from "@/db/schema";
import { canDiscardRecipients } from "@/lib/campaign-schedule";
import LiveRegion from "@/components/LiveRegion";
import type { QueueState } from "./composer-model";

/**
 * ── What queueing does, and does not do ──
 *
 * "Add your subscribers" writes `campaign_recipients` rows; "Remove everyone
 * added" deletes them again. The requests are the composer's, because both
 * change the draft's count and the diagnosis; this panel asks and reports.
 *
 * ── THE WORDS, 28 NOV 2026 ──
 * They were "Queue recipients" and "Remove queued recipients", with a result
 * reading "3 recipient rows created … all sitting at 'queued'". That is the
 * database talking to a bakery. The step itself stays: it fixes who gets
 * this newsletter before it is scheduled, and the schedule route refuses an
 * empty list. Folding it into Schedule would make one button do two writes
 * and lose the way back out, so only the wording changed.
 */
export default function RecipientsPanel({
  savedId,
  status,
  dirty,
  recipientCount,
  queue,
  chasing,
  onQueue,
  onDiscard,
}: {
  savedId: number | null;
  status: CampaignStatus;
  dirty: boolean;
  recipientCount: number;
  queue: QueueState;
  /** A readiness step is pointing at this card. */
  chasing: boolean;
  onQueue: () => void;
  onDiscard: () => void;
}) {
  /** The unqueue button has become its own "are you sure?" — see below. */
  const [confirmingUnqueue, setConfirmingUnqueue] = useState(false);

  return (
    <section className="nl-card" data-chasing={chasing || undefined}>
      <h2 className="nl-card-title" id="nl-recipients">Who gets it</h2>

      <div className="nl-queue-row">
        <button
          type="button"
          className="nl-queue"
          onClick={onQueue}
          disabled={
            savedId === null ||
            status !== "draft" ||
            dirty ||
            queue.kind === "working"
          }
        >
          {queue.kind === "working" ? "Working…" : "Add your subscribers"}
        </button>

        {/*
          The other half of the one-way door. Rendered whenever the
          campaign holds rows, not tucked behind a menu: the whole
          point is that somebody who has just queued the wrong list can
          see the way back without going looking for it.
        */}
        {confirmingUnqueue ? (
          /* The control becomes the question. The count is the whole
             point of asking — "remove 47 rows" is a different decision
             from "remove 4000". */
          <div
            className="nl-confirm"
            role="alertdialog"
            aria-label="Remove everyone added"
            aria-describedby="nl-unqueue-q"
          >
            <p className="nl-confirm-q" id="nl-unqueue-q">
              {recipientCount > 0
                ? `Take ${recipientCount.toLocaleString()} ${
                    recipientCount === 1 ? "person" : "people"
                  } off this newsletter?`
                : "Take everyone off this newsletter?"}{" "}
              You can add your subscribers again afterwards.
            </p>
            <div className="nl-confirm-acts">
              {/* Cancel first and focused: the button that was under
                  the pointer has just unmounted, so focus has to land
                  somewhere and the safe choice changes nothing. */}
              <button
                type="button"
                className="stg-button stg-button--secondary"
                autoFocus
                onClick={() => setConfirmingUnqueue(false)}
              >
                Keep them
              </button>
              <button
                type="button"
                className="stg-button stg-button--danger"
                onClick={() => {
                  if (savedId === null || queue.kind === "working") return;
                  setConfirmingUnqueue(false);
                  onDiscard();
                }}
              >
                Remove
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="nl-unqueue"
            onClick={() => setConfirmingUnqueue(true)}
            disabled={
              savedId === null ||
              !canDiscardRecipients(status) ||
              recipientCount === 0 ||
              queue.kind === "working"
            }
          >
            Remove everyone added
          </button>
        )}
      </div>

      {savedId === null && (
        <p className="nl-help">Create the draft first.</p>
      )}
      {savedId !== null && dirty && (
        <p className="nl-help">Save your changes first.</p>
      )}
      {savedId !== null && status === "scheduled" && (
        <p className="nl-help">
          This newsletter is scheduled. Cancel the schedule below to
          change who gets it.
        </p>
      )}

      {/* Always mounted (components/LiveRegion.tsx). It was a role="alert"
          paragraph that mounted holding its text, which screen readers
          often do not announce: a failed add or remove could go unheard. */}
      <LiveRegion kind="alert" className="nl-error">
        {queue.kind === "error" ? queue.message : null}
      </LiveRegion>
      {/* Only while it is still true: once the campaign has started
          sending, "all sitting at queued" sat under "Sent to 1 person"
          (desktop journey test, 22 Nov 2026). */}
      {queue.kind === "done" && (status === "draft" || status === "scheduled") && (
        <p className="nl-note" role="status">
          {queue.inserted === 0
            ? "Nobody new to add — everyone who can get it is already on it."
            : `Added ${queue.inserted.toLocaleString()} ${
                queue.inserted === 1 ? "person" : "people"
              }.`}{" "}
          {/*
            This used to end "No email has been sent, and none will be
            — the scheduled sweep has no live sender configured." The
            first half is true of queueing always; the second was
            hardcoded, so it asserted that nothing would ever send even
            on a workspace whose sender IS configured. Whether mail can
            actually leave is diagnosed by lib/campaign-health.ts from
            the real environment and shown in the panel below — one
            answer, computed, rather than two, one of them a guess.
          */}
          {queue.total.toLocaleString()}{" "}
          {queue.total === 1 ? "person" : "people"} will get it. Nothing
          is sent until you send it or schedule it below.
        </p>
      )}
      {queue.kind === "discarded" && (
        <p className="nl-note" role="status">
          {queue.deleted === 0
            ? "Nobody to take off — nobody had been added."
            : `Took ${queue.deleted.toLocaleString()} ${
                queue.deleted === 1 ? "person" : "people"
              } off.`}{" "}
          {queue.total.toLocaleString()}{" "}
          {queue.total === 1 ? "person is" : "people are"} still on this
          newsletter.
        </p>
      )}
    </section>
  );
}
