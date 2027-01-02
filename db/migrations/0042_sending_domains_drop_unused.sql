DROP INDEX "sending_domains_workspace_domain_idx";--> statement-breakpoint
ALTER TABLE "sending_domains" DROP COLUMN "dkim_selector";--> statement-breakpoint
ALTER TABLE "sending_domains" DROP COLUMN "spf_status";--> statement-breakpoint
ALTER TABLE "sending_domains" DROP COLUMN "dkim_status";--> statement-breakpoint
ALTER TABLE "sending_domains" DROP COLUMN "dmarc_status";