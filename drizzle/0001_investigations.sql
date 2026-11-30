ALTER TABLE "runs" ADD COLUMN "launch_spec" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "priority" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "runs_signature_idx" ON "runs" USING btree ("signature_id");