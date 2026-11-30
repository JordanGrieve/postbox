CREATE TABLE "subscriber_import_rows" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" integer NOT NULL,
	"workspace_id" integer NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"consent_at" timestamp with time zone NOT NULL,
	"consent_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscriber_imports" ADD COLUMN "staged_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriber_imports" ADD COLUMN "failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriber_imports" ADD COLUMN "failure_reason" text;--> statement-breakpoint
ALTER TABLE "subscriber_import_rows" ADD CONSTRAINT "subscriber_import_rows_batch_id_subscriber_imports_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."subscriber_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriber_import_rows" ADD CONSTRAINT "subscriber_import_rows_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriber_import_rows_batch_email_idx" ON "subscriber_import_rows" USING btree ("batch_id","email");--> statement-breakpoint
CREATE INDEX "subscriber_import_rows_created_idx" ON "subscriber_import_rows" USING btree ("created_at");