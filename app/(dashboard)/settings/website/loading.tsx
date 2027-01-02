import SettingsRowsSkeleton from "@/components/skeletons/SettingsRowsSkeleton";

/** /settings/website — three groups, as the page draws them. */
export default function WebsiteLoading() {
  return (
    <SettingsRowsSkeleton
      label="Loading website and email settings"
      title="Website & email"
      sub="How messages get to you, and where your emails come from."
      groups={[
        {
          heading: "Getting messages in",
          rows: [
            { label: "Contact form", value: "Connected", note: "Last message 2 hours ago.", action: "Setup steps" },
            { label: "Newsletter sign-up", value: "Connected", note: "Last sign-up yesterday.", action: "Set up" },
            { label: "Forms", value: "A separate form for each page", action: "Manage" },
            {
              label: "Forward your email here",
              value: "your-business-k3f9@inbound.postbox.help",
              note: "Optional. No email has arrived yet.",
              action: "Copy",
            },
          ],
        },
        {
          heading: "Sending",
          rows: [
            {
              label: "Your replies come from",
              value: "Your business <replies@postbox.help>",
              action: "Use your own address",
              edits: true,
            },
          ],
        },
        {
          heading: "Your data",
          rows: [
            {
              label: "Download everything",
              value: "Every message, contact, note, subscriber and newsletter, as one file",
              note: "Contains customer details, so keep it safe.",
              action: "Download",
            },
          ],
        },
      ]}
    />
  );
}
