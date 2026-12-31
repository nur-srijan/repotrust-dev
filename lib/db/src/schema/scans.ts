import {
  pgTable,
  text,
  integer,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";

export const scansTable = pgTable(
  "scans",
  {
    id: text("id").primaryKey(),
    userId: text("user_id"),
    repoUrl: text("repo_url").notNull(),
    repoFullName: text("repo_full_name"),
    isPrivate: text("is_private").notNull().default("false"),
    status: text("status").notNull().default("pending"),
    progress: integer("progress").notNull().default(0),
    currentStage: text("current_stage"),
    score: integer("score"),
    riskLevel: text("risk_level"),
    signals: jsonb("signals"),
    factors: jsonb("factors").notNull().default([]),
    summary: text("summary"),
    rawResults: jsonb("raw_results"),
    errorMessage: text("error_message"),
    headCommitSha: text("head_commit_sha"),
    analysisTier: text("analysis_tier"),
    cacheHit: text("cache_hit").notNull().default("false"),
    durationMs: integer("duration_ms"),
    stageTimings: jsonb("stage_timings"),
    workerInstanceId: text("worker_instance_id"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_scans_user_created").on(table.userId, table.createdAt),
    index("idx_scans_repo_status_completed").on(
      table.repoFullName,
      table.status,
      table.completedAt,
    ),
    index("idx_scans_status_heartbeat").on(table.status, table.heartbeatAt),
  ],
);

export const userTokensTable = pgTable("user_tokens", {
  userId: text("user_id").primaryKey(),
  githubToken: text("github_token").notNull(),
  githubLogin: text("github_login"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type ScanRow = typeof scansTable.$inferSelect;
export type InsertScanRow = typeof scansTable.$inferInsert;
export type UserTokenRow = typeof userTokensTable.$inferSelect;
export type InsertUserTokenRow = typeof userTokensTable.$inferInsert;
