ALTER TABLE "sending_domains" ADD COLUMN "local_part" text NOT NULL;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "provider_id" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "records" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "dns_provider" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "sender_email" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_workspace_id_unique" UNIQUE("workspace_id");--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_domain_unique" UNIQUE("domain");--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_provider_id_unique" UNIQUE("provider_id");