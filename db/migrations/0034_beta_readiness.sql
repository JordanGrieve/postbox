CREATE TABLE "stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "subscriber_imports" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"actor_email" text NOT NULL,
	"by_operator" boolean DEFAULT false NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"source_tool" text NOT NULL,
	"source_detail" text,
	"attestation" text NOT NULL,
	"rows_in_file" integer NOT NULL,
	"new_count" integer NOT NULL,
	"existing_count" integer NOT NULL,
	"suppressed_count" integer NOT NULL,
	"opted_out_count" integer NOT NULL,
	"invalid_count" integer NOT NULL,
	"duplicate_count" integer NOT NULL,
	"imported_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "invite_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscribers" ADD COLUMN "import_batch_id" integer;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "sending_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "sending_paused_reason" text;--> statement-breakpoint
ALTER TABLE "subscriber_imports" ADD CONSTRAINT "subscriber_imports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscriber_imports_created_idx" ON "subscriber_imports" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "subscriber_imports_workspace_idx" ON "subscriber_imports" USING btree ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "subscribers" ADD CONSTRAINT "subscribers_import_batch_id_subscriber_imports_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."subscriber_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Invites expire 48 hours after they are sent (lib/invite-expiry.ts). A
-- pending invite that predates the column gets a fresh 48 hours from now
-- rather than expiring on the spot; after that, the operator or the owner
-- presses "Resend invite". A null invite_expires_at on an INVITE_ row would
-- never be claimable, so every one of them is given a date here.
UPDATE "agents"
SET "invite_expires_at" = now() + interval '48 hours'
WHERE "clerk_user_id" LIKE 'INVITE\_%';--> statement-breakpoint
-- provisionWorkspace never set role 'owner' after migration 0011, so every
-- workspace created since has nobody who can remove a teammate. The earliest
-- member of each workspace with no owner becomes its owner.
UPDATE "agents" SET "role" = 'owner'
WHERE "id" IN (
  SELECT DISTINCT ON ("workspace_id") "id"
  FROM "agents" a
  WHERE NOT EXISTS (
    SELECT 1 FROM "agents" o
    WHERE o."workspace_id" = a."workspace_id" AND o."role" = 'owner'
  )
  ORDER BY "workspace_id", "id" ASC
);