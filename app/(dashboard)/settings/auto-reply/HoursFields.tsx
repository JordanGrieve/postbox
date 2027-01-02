"use client";

import { useSyncExternalStore } from "react";
import type { BusinessHours } from "@/db/schema";
import { DAY_SHORT, WEEK_ORDER } from "@/lib/business-hours";
import type { useFieldError } from "../SettingRow";

/**
 * Opening hours as fields: the days, the two times and the time zone.
 *
 * Shared by the Auto-reply settings row and the setup questions
 * (/getting-started/business) since 2 Jan 2027. Draws no form and saves
 * nothing; the caller holds the value.
 */

export type HoursValue = { hours: BusinessHours; timezone: string };

/** Fallback when the browser cannot list time zones. */
const FALLBACK_ZONES = [
  "UTC", "Europe/London", "Europe/Dublin", "Europe/Paris", "Europe/Berlin",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles",
  "Asia/Kolkata", "Asia/Singapore", "Australia/Sydney", "Pacific/Auckland",
];

let listed: string[] | null = null;

/** Every zone this browser knows. Asked once: the answer never changes. */
function timeZones(): string[] {
  if (listed) return listed;
  try {
    listed =
      (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.(
        "timeZone",
      ) ?? null;
  } catch {
    // Older engine.
  }
  if (!listed?.length) listed = FALLBACK_ZONES;
  return listed;
}

const NO_ZONES: string[] = [];
const never = () => () => undefined;

export default function HoursFields({
  labelId,
  value,
  onChange,
  fieldProps,
  autoFocus = false,
  onKeyDown,
}: {
  /** What names the row of days. */
  labelId: string;
  value: HoursValue;
  onChange: (value: HoursValue) => void;
  /** From useFieldError. A refusal here is about the hours, so both times carry it. */
  fieldProps: ReturnType<typeof useFieldError>["fieldProps"];
  autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent) => void;
}) {
  const { hours, timezone } = value;
  // None on the server, whose list is not always the browser's.
  const known = useSyncExternalStore(never, timeZones, () => NO_ZONES);
  // A stored zone this browser does not list would otherwise show as the
  // first one it does, and be saved as that.
  const zones = known.includes(timezone) ? known : [timezone, ...known];

  const setHours = (patch: Partial<BusinessHours>) =>
    onChange({ hours: { ...hours, ...patch }, timezone });

  return (
    <>
      <div className="stg-biz-days" role="group" aria-labelledby={labelId}>
        {WEEK_ORDER.map((d, i) => {
          const on = hours.days.includes(d);
          return (
            <button
              key={d}
              type="button"
              className="stg-biz-day"
              aria-pressed={on}
              autoFocus={autoFocus && i === 0}
              onKeyDown={onKeyDown}
              onClick={() =>
                setHours({ days: on ? hours.days.filter((x) => x !== d) : [...hours.days, d] })
              }
            >
              {DAY_SHORT[d]}
            </button>
          );
        })}
      </div>
      <div className="stg-biz-times">
        <label className="stg-field">
          <span className="stg-field-label">Opens</span>
          <input
            type="time"
            name="opens"
            className="stg-input"
            value={hours.start}
            {...fieldProps}
            onChange={(e) => setHours({ start: e.target.value })}
            onKeyDown={onKeyDown}
          />
        </label>
        <label className="stg-field">
          <span className="stg-field-label">Closes</span>
          <input
            type="time"
            name="closes"
            className="stg-input"
            value={hours.end}
            {...fieldProps}
            onChange={(e) => setHours({ end: e.target.value })}
            onKeyDown={onKeyDown}
          />
        </label>
      </div>
      <label className="stg-field">
        <span className="stg-field-label">Time zone</span>
        <select
          className="stg-input"
          value={timezone}
          onChange={(e) => onChange({ hours, timezone: e.target.value })}
          onKeyDown={onKeyDown}
        >
          {zones.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
