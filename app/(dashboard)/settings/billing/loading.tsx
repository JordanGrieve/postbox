import SettingsRowsSkeleton from "@/components/skeletons/SettingsRowsSkeleton";

/**
 * /settings/billing — Your plan (plan, payments) and Leaving (close the
 * workspace), in the state a paying workspace sees.
 */
export default function BillingLoading() {
  return (
    <SettingsRowsSkeleton
      label="Loading billing"
      title="Billing"
      sub="What you’re on, and how to pay."
      groups={[
        {
          heading: "Your plan",
          rows: [
            { label: "Plan", value: "Growth — £29 a month", note: "For a busy inbox and a regular newsletter." },
            {
              label: "Payments",
              value: "Paid monthly by card",
              note: "Change plan, update your card, see invoices or cancel — in Stripe.",
              action: "Manage",
            },
          ],
        },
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
    />
  );
}
