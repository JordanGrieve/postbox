import SettingsRowsSkeleton from "@/components/skeletons/SettingsRowsSkeleton";

/**
 * /settings/auto-reply — the on/off card, then three groups of two rows, as
 * AutoReplyDetails draws them.
 */
export default function AutoReplyLoading() {
  return (
    <SettingsRowsSkeleton
      label="Loading auto-reply settings"
      title="Auto-reply"
      sub="An instant “we got your message” for anyone who gets in touch."
      // Off, which is how every workspace starts.
      status={{
        title: "Auto-reply is off",
        sub: "Customers won’t get an automatic reply until you turn it on.",
        action: "Turn on",
      }}
      groups={[
        {
          heading: "When it sends",
          rows: [
            { label: "Send it to", value: "Every new message, any time", action: "Change", edits: true },
            {
              label: "Opening hours",
              value: "Monday to Friday, 9am to 5pm",
              note: "Right now it’s Monday 10:30am, so you’re open.",
              action: "Change",
              edits: true,
            },
          ],
        },
        {
          heading: "What it says",
          rows: [
            {
              label: "Message",
              // Both as they come, before anybody edits them (lib/auto-reply.ts).
              value: "We got your message, {First name}",
              note: "Hi {First name}, Thanks for getting in touch through {Form name} — your message has reached us and we’ll come…",
              action: "Change",
              edits: true,
            },
            {
              label: "When you’re closed",
              value: "Hi {First name}, Thanks for getting in touch. Your message has reached us, but it’s arriv…",
              action: "Change",
              edits: true,
            },
          ],
          more: "Preview what customers get",
        },
        {
          heading: "Good manners",
          rows: [
            {
              label: "If a teammate has already replied",
              value: "Don’t send one — they’ve already been answered",
              action: "Change",
              edits: true,
            },
            {
              label: "Never sent to",
              value: "Other robots, mailing lists, and anyone who’s had one recently",
              action: "See the list",
              edits: true,
            },
          ],
        },
      ]}
    />
  );
}
