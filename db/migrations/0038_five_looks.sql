-- Plain and Branded are retired (2 Dec 2026). Every row that named them moves
-- to Journal, DEFAULT_TEMPLATE_KEY in lib/newsletter.ts: the light, text-first
-- look closest to both. Code that reads an unknown key already renders it as
-- the default, so this changes what is STORED, not what anybody receives.
ALTER TABLE "welcome_emails" ALTER COLUMN "template_key" SET DEFAULT 'journal';--> statement-breakpoint
UPDATE "welcome_emails" SET "template_key" = 'journal' WHERE "template_key" IN ('plain', 'branded');--> statement-breakpoint
UPDATE "campaigns" SET "template_key" = 'journal' WHERE "template_key" IN ('plain', 'branded');
