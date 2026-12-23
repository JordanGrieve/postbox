import SettingsRowsSkeleton from "@/components/skeletons/SettingsRowsSkeleton";

/**
 * /settings/billing — the plan cards and Leaving (close the workspace), in
 * the state a beta tester sees: four cards, the first with a note and no
 * button.
 */
const CARDS = [
  {
    name: "Beta tester",
    price: "Free",
    limits: ["2 of 5 people", "Up to 250 subscribers", "2 of 4 newsletters this month", "1,500 emails a month"],
    note: "No end date. Newsletters start again on 1 January.",
  },
  { name: "Starter", price: "£12 a month", limits: ["1 person", "No newsletters", "3,000 emails a month"] },
  { name: "Growth", price: "£29 a month", limits: ["Up to 3 people", "Up to 1,000 subscribers", "15,000 emails a month"] },
  { name: "Business", price: "£59 a month", limits: ["Up to 10 people", "Up to 10,000 subscribers", "80,000 emails a month"] },
];

export default function BillingLoading() {
  return (
    <SettingsRowsSkeleton
      label="Loading billing"
      title="Billing"
      sub="What you’re on, and how to pay."
      groups={[
        {
          heading: "Leaving",
          rows: [
            {
              value: "Close this workspace",
              note: "Deletes your messages, newsletters and subscribers for good. Download your data first if you want to keep it.",
              action: "Close workspace",
              edits: true,
            },
          ],
        },
      ]}
    >
      <div className="stg-biz-group" aria-hidden>
        <div className="stg-biz-heading pbk-text pbk-words">Your plan</div>
        <div className="stg-plans">
          {CARDS.map((c) => (
            <div className="stg-plan" key={c.name}>
              <div className="stg-plan-top">
                <div className="stg-plan-name pbk-text pbk-words">{c.name}</div>
                {c.note && <span className="stg-plan-tag pbk-fill">Your plan</span>}
              </div>
              <div className="stg-plan-price pbk-text pbk-words">{c.price}</div>
              <div className="stg-plan-limits">
                {c.limits.map((l) => (
                  <div className="pbk-text pbk-words" key={l}>
                    {l}
                  </div>
                ))}
              </div>
              {c.note ? (
                <div className="stg-plan-note pbk-text pbk-words">{c.note}</div>
              ) : (
                <div className="stg-plan-act">
                  <span className="stg-button stg-button--secondary stg-button--wide pbk-fill">
                    Choose {c.name}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </SettingsRowsSkeleton>
  );
}
