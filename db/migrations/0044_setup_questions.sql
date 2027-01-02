ALTER TABLE "workspaces" ADD COLUMN "setup_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "site_builder" text;--> statement-breakpoint
-- Hand-written. The questions open by themselves for an owner nobody has asked,
-- which the two columns alone would make every owner there is. A workspace
-- whose owner already has an account counts as asked. One whose owner still
-- holds an INVITE_ (or SEED_) placeholder does not: they have never seen
-- Postbox, and are who the questions are for. Pinned by
-- tests/setup-questions.test.ts.
UPDATE "workspaces" SET "setup_asked_at" = now()
WHERE EXISTS (
  SELECT 1 FROM "agents"
  WHERE "agents"."workspace_id" = "workspaces"."id"
    AND "agents"."role" = 'owner'
    AND left("agents"."clerk_user_id", 7) <> 'INVITE_'
    AND left("agents"."clerk_user_id", 5) <> 'SEED_'
);
