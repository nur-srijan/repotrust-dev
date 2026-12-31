CREATE TABLE IF NOT EXISTS "scans" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"repo_url" text NOT NULL,
	"repo_full_name" text,
	"is_private" text DEFAULT 'false' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"current_stage" text,
	"score" integer,
	"risk_level" text,
	"signals" jsonb,
	"factors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text,
	"raw_results" jsonb,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_tokens" (
	"user_id" text PRIMARY KEY NOT NULL,
	"github_token" text NOT NULL,
	"github_login" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
