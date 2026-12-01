CREATE TABLE "sandbox_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_key" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sandbox_issues" (
	"key" text PRIMARY KEY NOT NULL,
	"project" text NOT NULL,
	"number" integer NOT NULL,
	"type" text NOT NULL,
	"summary" text NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'Open' NOT NULL,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sandbox_issues_project_number" UNIQUE("project","number")
);
--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "linked_ticket_key" text;--> statement-breakpoint
ALTER TABLE "sandbox_comments" ADD CONSTRAINT "sandbox_comments_issue_key_sandbox_issues_key_fk" FOREIGN KEY ("issue_key") REFERENCES "public"."sandbox_issues"("key") ON DELETE cascade ON UPDATE no action;