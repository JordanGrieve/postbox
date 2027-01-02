CREATE TABLE "sending_domain_owners" (
	"domain" text PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"provider_id" text,
	"asked_at" timestamp with time zone,
	"given_at" timestamp with time zone DEFAULT now() NOT NULL,
	"proven_at" timestamp with time zone
);
