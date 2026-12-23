import type { ReactNode } from "react";

/**
 * Settings → Billing's plans, as small cards side by side (Jordan, 23 Dec
 * 2026), in place of a Plan row and a Payments row.
 *
 * Four of them for a workspace that is not on a plan: what it has now (the
 * beta, or the trial) and the three it can buy. Three once it is on one,
 * because neither the beta nor the trial is something it could move to.
 *
 * Just the drawing: page.tsx decides every word, and which card has a button.
 */
export type PlanCard = {
  id: string;
  name: string;
  price: string;
  /** What it covers, one line each. */
  limits: readonly string[];
  /** The one this workspace is on. */
  current?: boolean;
  note?: ReactNode;
  action?: ReactNode;
};

export default function PlanCards({ cards }: { cards: readonly PlanCard[] }) {
  return (
    // role="list": Safari drops the semantics of a list with no bullets.
    <ul className="stg-plans" role="list">
      {cards.map((c) => (
        <li className="stg-plan" key={c.id} data-current={c.current || undefined}>
          <div className="stg-plan-top">
            <h3 className="stg-plan-name">{c.name}</h3>
            {c.current && <span className="stg-plan-tag">Your plan</span>}
          </div>
          <p className="stg-plan-price">{c.price}</p>
          {c.limits.length > 0 && (
            <ul className="stg-plan-limits" role="list">
              {c.limits.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
          {c.note && <p className="stg-plan-note">{c.note}</p>}
          {c.action && <div className="stg-plan-act">{c.action}</div>}
        </li>
      ))}
    </ul>
  );
}
