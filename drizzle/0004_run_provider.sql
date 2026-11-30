ALTER TABLE "runs" ADD COLUMN "provider" text;--> statement-breakpoint
-- Every run before story 003 ran on Claude Code. Queued ones stay null and take the active provider when they start.
UPDATE "runs" SET "provider" = 'claude-code' WHERE "status" <> 'queued';
