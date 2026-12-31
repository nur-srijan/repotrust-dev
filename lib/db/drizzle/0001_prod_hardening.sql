ALTER TABLE "scans" ADD COLUMN IF NOT EXISTS "head_commit_sha" text;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN IF NOT EXISTS "analysis_tier" text;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN IF NOT EXISTS "cache_hit" text DEFAULT 'false' NOT NULL;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN IF NOT EXISTS "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN IF NOT EXISTS "stage_timings" jsonb;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN IF NOT EXISTS "worker_instance_id" text;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN IF NOT EXISTS "heartbeat_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_scans_user_created" ON "scans" ("user_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_scans_repo_status_completed" ON "scans" ("repo_full_name", "status", "completed_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_scans_status_heartbeat" ON "scans" ("status", "heartbeat_at");
