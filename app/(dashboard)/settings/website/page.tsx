import { redirect } from "next/navigation";
import { resolveViewer } from "@/lib/viewer";
import { EMAIL_FROM_ADDRESS } from "@/lib/config";
import { hasOwnAddress } from "@/lib/pricing";
import { getSendingDomain } from "@/lib/sending-domain-store";
import { timeAgo } from "@/lib/ticket-format";
import { ButtonLink } from "@/components/Button";
import CopyButton from "@/components/CopyButton";
import { InfoRow, RowGroup, RowLink, SettingsHeader } from "../rows";
import { lastArrivals } from "./queries";
import SendingDetails from "./SendingDetails";

export const metadata = { title: "Website & email · Settings" };

/**
 * /settings/website — Website & email: how messages reach the workspace and
 * where its emails come from. Built to the 20 Nov 2026 design.
 *
 * A summary of facts, each with the one thing you would do about it. The
 * long-form instructions (snippets, prompts for site builders) stay on
 * /settings/install, which "Setup steps" links to; named forms are on
 * /settings/forms, which "Manage" links to. Both link back here
 * (SettingsBackLink).
 *
 * Every sentence here is checked against the code it describes:
 *   - "Connected" means a contact-form message has actually arrived
 *     (lastArrivals), not that a key exists.
 *   - "Receiving. Last email …" means a conversation was opened by an
 *     email to the Postbox address (lastArrivals). The order-number note
 *     moved to the setup steps on 28 Nov 2026, to make room for it.
 *   - Replies thread back into the conversation via per-ticket reply
 *     addresses.
 *   - The download is GET /api/workspace/export (exportWorkspaceData in
 *     lib/data.ts), which holds everything the row names.
 */
export default async function WebsiteEmailPage() {
  const viewer = await resolveViewer();
  if (!viewer.workspace) redirect(viewer.isAdmin ? "/admin" : "/no-access");
  const w = viewer.workspace;
  const [last, domain] = await Promise.all([lastArrivals(w.id), getSendingDomain(w.id)]);

  return (
    <div className="stg-wrap">
      <SettingsHeader
        title="Website & email"
        sub="How messages get to you, and where your emails come from."
      />

      <RowGroup title="Getting messages in">
        <InfoRow
          label="Contact form"
          value={last.contactForm ? "Connected" : "Not connected yet"}
          empty={!last.contactForm}
          note={
            last.contactForm
              ? `Last message ${timeAgo(last.contactForm)}.`
              : "Add the form to your website to get its messages here."
          }
          action={
            <RowLink href="/settings/install" label="Setup steps for your contact form">
              Setup steps
            </RowLink>
          }
        />
        <InfoRow
          label="Newsletter sign-up"
          value={last.signup ? "Connected" : "Ready to add"}
          note={
            last.signup
              ? `Last sign-up ${timeAgo(last.signup)}.`
              : "Collects newsletter subscribers from your website."
          }
          action={
            <RowLink href="/settings/install" label="Set up your newsletter sign-up">
              Set up
            </RowLink>
          }
        />
        <InfoRow
          label="Forms"
          value="A separate form for each page"
          action={
            <RowLink href="/settings/forms" label="Manage your forms">
              Manage
            </RowLink>
          }
        />
        {/*
          The "it worked" signal for forwarding (28 Nov 2026), the email
          row's equivalent of "Connected · Last message" above. It says an
          email arrived, not that forwarding works: a test sent straight to
          the address counts too (lastArrivals says why).
        */}
        <InfoRow
          label="Forward your email here"
          value={w.inboundEmail}
          mono
          note={
            last.email
              ? `Receiving. Last email ${timeAgo(last.email)}.`
              : "Optional. No email has arrived yet."
          }
          action={
            <CopyButton
              value={w.inboundEmail}
              variant="tertiary"
              ariaLabel="Copy your forwarding address"
            />
          }
        />
      </RowGroup>

      <SendingDetails
        name={w.name}
        postboxAddress={EMAIL_FROM_ADDRESS}
        mayAdd={hasOwnAddress(w.plan)}
        stored={domain}
      />

      <RowGroup title="Your data">
        <InfoRow
          label="Download everything"
          value="Every message, contact, note, subscriber and newsletter, as one file"
          note="Contains customer details, so keep it safe."
          action={
            <ButtonLink
              href="/api/workspace/export"
              variant="tertiary"
              aria-label="Download everything, as one file"
              download
            >
              Download
            </ButtonLink>
          }
        />
      </RowGroup>
    </div>
  );
}
