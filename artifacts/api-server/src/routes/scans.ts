import { Router, type IRouter } from "express";
import { randomUUID } from "node:crypto";
import { db, scansTable, type ScanRow } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import {
  CreateScanBody,
  GetScanResponse,
  ListScansQueryParams,
  ListScansResponseItem,
} from "@workspace/api-zod";
import { runScanJob } from "../lib/scan-runner";
import { parseRepoUrl } from "../lib/scanner";

const router: IRouter = Router();

function rowToScan(row: ScanRow) {
  return {
    id: row.id,
    repoUrl: row.repoUrl,
    repoFullName: row.repoFullName,
    status: row.status as "pending" | "running" | "complete" | "failed",
    progress: row.progress,
    currentStage: row.currentStage,
    score: row.score,
    riskLevel: row.riskLevel as "low" | "medium" | "high" | "critical" | null,
    signals: row.signals as Record<string, unknown> | null,
    factors: (row.factors ?? []) as unknown[],
    summary: row.summary,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

function rowToSummary(row: ScanRow) {
  return {
    id: row.id,
    repoUrl: row.repoUrl,
    repoFullName: row.repoFullName,
    status: row.status as "pending" | "running" | "complete" | "failed",
    score: row.score,
    riskLevel: row.riskLevel as "low" | "medium" | "high" | "critical" | null,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

router.get("/scans", async (req, res) => {
  const parsed = ListScansQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters" });
    return;
  }
  const limit = parsed.data.limit ?? 20;
  const rows = await db
    .select()
    .from(scansTable)
    .orderBy(desc(scansTable.createdAt))
    .limit(limit);
  const out = rows.map(rowToSummary).map((s) => ListScansResponseItem.parse(s));
  res.json(out);
});

router.post("/scans", async (req, res) => {
  const parsed = CreateScanBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const coords = parseRepoUrl(parsed.data.repoUrl);
  if (!coords) {
    res
      .status(400)
      .json({ error: "Could not parse the GitHub repository URL." });
    return;
  }
  const id = randomUUID();
  const now = new Date();
  const inserted = await db
    .insert(scansTable)
    .values({
      id,
      repoUrl: parsed.data.repoUrl,
      repoFullName: `${coords.owner}/${coords.repo}`,
      status: "pending",
      progress: 0,
      currentStage: "Queued",
      factors: [],
      createdAt: now,
    })
    .returning();
  const row = inserted[0];
  // Fire-and-forget; do not await
  void runScanJob(id, parsed.data.repoUrl);
  const payload = GetScanResponse.parse(rowToScan(row));
  res.status(201).json(payload);
});

router.get("/scans/:id", async (req, res) => {
  const id = String(req.params.id ?? "");
  const rows = await db
    .select()
    .from(scansTable)
    .where(eq(scansTable.id, id))
    .limit(1);
  if (rows.length === 0) {
    res.status(404).json({ error: "Scan not found" });
    return;
  }
  const payload = GetScanResponse.parse(rowToScan(rows[0]));
  res.json(payload);
});

export default router;
