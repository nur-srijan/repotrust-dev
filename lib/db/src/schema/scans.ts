import {
  pgTable,
  text,
  integer,
  timestamp,
  jsonb,
} from "drizzle-orm/pg-core";

export const scansTable = pgTable("scans", {
  id: text("id").primaryKey(),
  repoUrl: text("repo_url").notNull(),
  repoFullName: text("repo_full_name"),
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
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
});

export type ScanRow = typeof scansTable.$inferSelect;
export type InsertScanRow = typeof scansTable.$inferInsert;
