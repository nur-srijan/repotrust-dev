import { Router, type IRouter, type Response } from "express";
import { randomUUID } from "node:crypto";
import { db, scansTable, type ScanRow } from "@workspace/db";
import { desc, eq, and } from "drizzle-orm";
import {
  CreateScanBody,
  GetScanResponse,
  ListScansQueryParams,
  ListScansResponseItem,
} from "@workspace/api-zod";
import { runScanJob } from "../lib/scan-runner";
import { parseRepoUrl } from "../lib/scanner";
import { createRateLimiter } from "../middlewares/rate-limit";
import { requireAuth, optionalAuth, type AuthedRequest } from "../middlewares/requireAuth";
import {
  getActiveScanCount,
  getMaxConcurrentScans,
  tryAcquireScanSlot,
  releaseScanSlot,
} from "../lib/scan-concurrency";

const router: IRouter = Router();

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const SCAN_RATE_LIMIT_WINDOW_MS = readPositiveInt(
  "SCAN_RATE_LIMIT_WINDOW_MS",
  60_000,
);
const SCAN_RATE_LIMIT_MAX = readPositiveInt("SCAN_RATE_LIMIT_MAX", 5);

const scanCreateLimiter = createRateLimiter({
  windowMs: SCAN_RATE_LIMIT_WINDOW_MS,
  max: SCAN_RATE_LIMIT_MAX,
  message:
    "Too many scan requests from this IP. Please wait a moment and try again.",
});

type ScannerInfo = {
  tool: string;
  available: boolean;
  version: string | null;
};

function deriveScanners(rawResults: unknown): {
  secrets: ScannerInfo | null;
  dependencies: ScannerInfo | null;
  staticAnalysis: ScannerInfo | null;
} | null {
  if (!rawResults || typeof rawResults !== "object") return null;
  const raw = rawResults as Record<string, unknown>;

  const readToolEntry = (value: unknown): { available: boolean; version: string | null } | null => {
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;
    return {
      available: v.available === true,
      version: typeof v.version === "string" ? v.version : null,
    };
  };

  const gitleaks = readToolEntry(raw.gitleaks);
  const trivy = readToolEntry(raw.trivy);
  const semgrep = readToolEntry(raw.semgrep);

  const secrets: ScannerInfo | null = gitleaks
    ? gitleaks.available
      ? { tool: "gitleaks", available: true, version: gitleaks.version }
      : { tool: "heuristic", available: false, version: null }
    : null;

  const dependencies: ScannerInfo | null = trivy
    ? trivy.available
      ? { tool: "trivy", available: true, version: trivy.version }
      : { tool: "heuristic", available: false, version: null }
    : null;

  const staticAnalysis: ScannerInfo | null = semgrep
    ? semgrep.available
      ? { tool: "semgrep", available: true, version: semgrep.version }
      : { tool: "heuristic", available: false, version: null }
    : null;

  if (!secrets && !dependencies && !staticAnalysis) return null;
  return { secrets, dependencies, staticAnalysis };
}

function deriveFindings(rawResults: unknown): {
  vulnerabilities: unknown[];
  secrets: unknown[];
  staticIssues: unknown[];
} | null {
  if (!rawResults || typeof rawResults !== "object") return null;
  const raw = rawResults as Record<string, unknown>;
  const readArr = (key: string): unknown[] => {
    const block = raw[key];
    if (!block || typeof block !== "object") return [];
    const findings = (block as Record<string, unknown>).findings;
    return Array.isArray(findings) ? findings : [];
  };
  return {
    vulnerabilities: readArr("trivy"),
    secrets: readArr("gitleaks"),
    staticIssues: readArr("semgrep"),
  };
}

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
    scanners: deriveScanners(row.rawResults),
    findings: deriveFindings(row.rawResults),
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

router.get("/scans", requireAuth, async (req: AuthedRequest, res: Response) => {
  const parsed = ListScansQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters" });
    return;
  }
  const limit = parsed.data.limit ?? 20;
  const repoFullName = parsed.data.repoFullName;
  const userFilter = eq(scansTable.userId, req.userId!);
  const where = repoFullName
    ? and(userFilter, eq(scansTable.repoFullName, repoFullName))
    : userFilter;
  const rows = await db
    .select()
    .from(scansTable)
    .where(where)
    .orderBy(desc(scansTable.createdAt))
    .limit(limit);
  const out = rows.map(rowToSummary).map((s) => ListScansResponseItem.parse(s));
  res.json(out);
});

router.post(
  "/scans",
  optionalAuth,
  scanCreateLimiter,
  async (req: AuthedRequest, res: Response) => {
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

    if (!tryAcquireScanSlot()) {
      res.setHeader("Retry-After", "30");
      res.status(429).json({
        error:
          "The scanner is busy running other jobs. Please retry in a few moments.",
        activeScans: getActiveScanCount(),
        maxConcurrentScans: getMaxConcurrentScans(),
        retryAfterSeconds: 30,
      });
      return;
    }

    const id = randomUUID();
    const now = new Date();
    let row: ScanRow;
    try {
      const inserted = await db
        .insert(scansTable)
        .values({
          id,
          userId: req.userId ?? null,
          repoUrl: parsed.data.repoUrl,
          repoFullName: `${coords.owner}/${coords.repo}`,
          status: "pending",
          progress: 0,
          currentStage: "Queued",
          factors: [],
          createdAt: now,
        })
        .returning();
      row = inserted[0];
    } catch (err) {
      releaseScanSlot();
      throw err;
    }
    // Fire-and-forget; the runner releases its concurrency slot in finally.
    void runScanJob(id, parsed.data.repoUrl, req.userId ?? null);
    const payload = GetScanResponse.parse(rowToScan(row));
    res.status(201).json(payload);
  },
);

router.get(
  "/scans/:id",
  optionalAuth,
  async (req: AuthedRequest, res: Response) => {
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
    const row = rows[0];
    // Anonymous scans (userId=null) are viewable by anyone with the link.
    // User-owned scans are only viewable by the owner.
    if (row.userId && row.userId !== req.userId) {
      res.status(404).json({ error: "Scan not found" });
      return;
    }
    const payload = GetScanResponse.parse(rowToScan(row));
    res.json(payload);
  },
);

export default router;
