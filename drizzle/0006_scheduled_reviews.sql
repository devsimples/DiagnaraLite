CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pipeline_id" uuid,
	"run_id" uuid,
	"status" text NOT NULL,
	"trigger" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"precheck" jsonb,
	"result" jsonb,
	"report_markdown" text,
	"folder" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "signatures" ADD COLUMN "kind" text DEFAULT 'log' NOT NULL;--> statement-breakpoint
ALTER TABLE "signatures" ADD COLUMN "evidence" jsonb;--> statement-breakpoint
ALTER TABLE "signatures" ADD COLUMN "recheck" jsonb;--> statement-breakpoint
ALTER TABLE "signatures" ADD COLUMN "fix_version" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_pipeline_id_pipelines_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."pipelines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reviews_pipeline_idx" ON "reviews" USING btree ("pipeline_id","created_at");