ALTER TABLE "campaigns" ADD COLUMN "import_source" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "import_source_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "campaigns_import_source_idx" ON "campaigns" USING btree ("workspace_id","import_source","import_source_id") WHERE "campaigns"."import_source" IS NOT NULL;