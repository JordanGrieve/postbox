-- Invite links carry a secret (lib/invite-link.ts). Only its SHA-256 is kept.
ALTER TABLE "agents" ADD COLUMN "invite_token_hash" text;--> statement-breakpoint
-- Only an unclaimed invite may carry one, so a claim that forgot to clear it
-- fails rather than leaving a reusable secret on a member's row. Every row
-- passes: the column was added empty a line above.
ALTER TABLE "agents" ADD CONSTRAINT "agents_invite_token_only_on_invites" CHECK ("agents"."invite_token_hash" IS NULL OR "agents"."clerk_user_id" LIKE 'INVITE\_%');--> statement-breakpoint
-- An invite sent before links carried a secret can never be claimed again:
-- the claim needs the secret, and nobody holds one for these. Marked expired
-- now, so the console shows "Invite expired" with its Resend button and the
-- invitee's /no-access page says to ask for a new invite, instead of both
-- reading as a live invite that no sign-in can claim. Resend writes a secret
-- and a fresh 48 hours. Nothing else about the row changes.
UPDATE "agents"
SET "invite_expires_at" = now()
WHERE "clerk_user_id" LIKE 'INVITE\_%'
  AND "invite_token_hash" IS NULL
  AND ("invite_expires_at" IS NULL OR "invite_expires_at" > now());--> statement-breakpoint
-- Deleting a workspace now deletes its bug reports and the access request it
-- was created from (the foreign keys below cascade). Rows left behind by
-- workspaces deleted before this migration are removed first, which is what
-- the privacy policy says happened to them, and without which the keys could
-- not be added.
DELETE FROM "bug_reports" b
WHERE b."workspace_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "workspaces" w WHERE w."id" = b."workspace_id");--> statement-breakpoint
DELETE FROM "access_requests" a
WHERE a."workspace_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "workspaces" w WHERE w."id" = a."workspace_id");--> statement-breakpoint
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_requests_workspace_idx" ON "access_requests" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "bug_reports_workspace_idx" ON "bug_reports" USING btree ("workspace_id");--> statement-breakpoint
-- The database's half of "nobody is mailed without consent". NOT VALID, so
-- the migration neither fails on, nor invents consent for, any older row that
-- is 'subscribed' without a method and a time. NOT VALID still checks every
-- INSERT, and every UPDATE of any row, from here on.
ALTER TABLE "subscribers" ADD CONSTRAINT "subscribers_subscribed_has_consent" CHECK ("subscribers"."status" <> 'subscribed' OR ("subscribers"."consent_method" IS NOT NULL AND "subscribers"."consent_at" IS NOT NULL)) NOT VALID;--> statement-breakpoint
-- Validated now if nothing breaks it, so a clean database gets the whole
-- guarantee. Where an old row breaks it, it stays NOT VALID and that row is
-- left exactly as it was; the trigger below still refuses to queue it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "subscribers"
    WHERE "status" = 'subscribed'
      AND ("consent_method" IS NULL OR "consent_at" IS NULL)
  ) THEN
    ALTER TABLE "subscribers" VALIDATE CONSTRAINT "subscribers_subscribed_has_consent";
  END IF;
END
$$;--> statement-breakpoint
-- A campaign may only queue a subscriber who is subscribed, has a consent
-- time (hasMarketingConsent in lib/newsletter.ts asks the same question), and
-- belongs to the campaign's workspace. materialiseAudience in
-- lib/campaign-send.ts already filters all three in its INSERT; this refuses
-- the row if a future writer does not. It raises rather than skipping the
-- row, so a bug is an error somebody sees, not a quietly shorter send.
-- The message carries ids only, never an address.
CREATE OR REPLACE FUNCTION "campaign_recipient_requires_consent"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."subscriber_id" IS NULL OR NOT EXISTS (
    SELECT 1
    FROM "subscribers" s
    JOIN "campaigns" c ON c."id" = NEW."campaign_id"
    WHERE s."id" = NEW."subscriber_id"
      AND s."workspace_id" = c."workspace_id"
      AND s."status" = 'subscribed'
      AND s."consent_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'campaign_recipients: subscriber % cannot be queued for campaign %: not subscribed with recorded consent in that workspace', NEW."subscriber_id", NEW."campaign_id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "campaign_recipients_require_consent"
BEFORE INSERT ON "campaign_recipients"
FOR EACH ROW EXECUTE FUNCTION "campaign_recipient_requires_consent"();
