import SettingsRowsSkeleton from "@/components/skeletons/SettingsRowsSkeleton";

/**
 * /settings — Your business.
 *
 * One list with no heading, eight rows as the page draws them. The postal
 * address carries its "you'll need this" note, the state a new workspace is
 * in; an address over two lines, the state of a finished one, is as tall.
 */
export default function YourBusinessLoading() {
  return (
    <SettingsRowsSkeleton
      label="Loading your business settings"
      title="Your business"
      sub="How you appear in replies and newsletters. Change anything you like — it saves as you go."
      groups={[
        {
          rows: [
            { label: "Business name", value: "Your business", action: "Change", edits: true },
            {
              label: "Postal address",
              value: "Not added yet",
              note: "You’ll need this before you send a newsletter.",
              action: "Change",
              edits: true,
            },
            { label: "Name in newsletter footers", value: "Same as your business name", action: "Change", edits: true },
            { label: "Sign-off on newsletters", value: "Thanks from us", action: "Change", edits: true },
            { label: "Brand colour", value: "Postbox default", action: "Change", edits: true },
            {
              label: "Logo on light backgrounds",
              value: "None, so newsletters start with your business name",
              action: "Add",
              edits: true,
            },
            {
              label: "Logo on dark backgrounds",
              value: "None, so newsletters start with your business name",
              action: "Add",
              edits: true,
            },
            { label: "Postbox appearance", value: "Light", action: "Change", edits: true },
          ],
        },
      ]}
    />
  );
}
