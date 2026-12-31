import type { FastifyPluginAsync } from "fastify";
import { randomUUID } from "node:crypto";
import { db, scansTable, type ScanRow } from "@workspace/db";
import { desc, eq, and } from "drizzle-orm";
import {
  CreateScanBody,
  GetScanResponse,
  ListScansQueryParams,
  ListScansResponseItem,
  type ErrorResponse,
  type Scan,
  type ScanRequest,
  type ScanSummary,
} from "@workspace/api-zod";
import {
  evaluateRepoPolicy,
  fetchRepoHeadSha,
  fetchRepoMeta,
  generateUnifiedMarkdownReport,
  isAwesomeOrCuratedRepo,
  parseRepoUrl,
  type EnrichedFinding,
  type EnrichedSemgrepFinding,
  type RepoPolicyDecision,
} from "@workspace/scanner";
import { createInProcessScanDispatcher } from "../lib/scan-runner";
import { createRateLimiter } from "../middlewares/rate-limit";
import { requireAuth, optionalAuth } from "../middlewares/requireAuth";
import {
  getActiveScanCount,
  getMaxConcurrentScans,
  tryAcquireScanSlot,
  releaseScanSlot,
} from "../lib/scan-concurrency";
import { isScanStale, isShuttingDown } from "../lib/lifecycle";
import { logger } from "../lib/logger";
import { lookupL2CachedScan } from "../lib/scan-cache";
import {
  metrics,
  recordCacheDecision,
  recordGitHubRateLimit,
  recordScanCompleted,
  recordScanDenied,
} from "../lib/telemetry";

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

  const readToolEntry = (
    value: unknown,
  ): { available: boolean; version: string | null } | null => {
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
  const tier =
    row.analysisTier === "light" ||
    row.analysisTier === "standard" ||
    row.analysisTier === "full"
      ? row.analysisTier
      : null;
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
    analysisTier: tier,
    cacheHit: row.cacheHit === "true",
    headCommitSha: row.headCommitSha ?? null,
    durationMs: row.durationMs ?? null,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

type SummaryProjectionRow = Pick<
  ScanRow,
  | "id"
  | "repoUrl"
  | "repoFullName"
  | "status"
  | "score"
  | "riskLevel"
  | "createdAt"
  | "completedAt"
>;

function rowToSummary(row: SummaryProjectionRow) {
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

interface StoredScannerBlock<T> {
  findings?: T[];
  count?: number;
}

interface StoredRawResults {
  gitleaks?: StoredScannerBlock<EnrichedFinding>;
  semgrep?: StoredScannerBlock<EnrichedSemgrepFinding>;
}

interface StoredSignals {
  gitleaksRisk?: number;
  staticIssues?: number;
}

interface StoredFactor {
  key?: string;
  impact?: number;
}

function readFactorImpact(factors: unknown[], key: string): number {
  const match = factors.find(
    (f): f is StoredFactor =>
      typeof f === "object" && f !== null && (f as StoredFactor).key === key,
  );
  return typeof match?.impact === "number" ? match.impact : 0;
}

interface ScanBusyErrorResponse extends ErrorResponse {
  activeScans: number;
  maxConcurrentScans: number;
  retryAfterSeconds: number;
}

interface ListScansQuerystring {
  limit?: string | number;
  repoFullName?: string;
}

interface ScanIdParams {
  id: string;
}

interface ScanDeniedErrorResponse extends ErrorResponse {
  code: string;
  sizeKb: number;
  maxSizeKb: number;
}

const scansRoutes: FastifyPluginAsync = async (fastify) => {
  const dispatcher = createInProcessScanDispatcher({
    config: fastify.config,
    resolveGithubToken: (uid) =>
      fastify.auth.resolveGithubToken(uid, fastify.config),
    cache: fastify.scanCache,
  });

  fastify.addHook("onClose", async () => {
    scanCreateLimiter.close();
  });

  fastify.get<{
    Querystring: ListScansQuerystring;
    Reply: { 200: ScanSummary[]; 400: ErrorResponse };
  }>(
    "/scans",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const parsed = ListScansQueryParams.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid query parameters" });
      }
      const limit = parsed.data.limit ?? 20;
      const repoFullName = parsed.data.repoFullName;
      const userFilter = eq(scansTable.userId, request.userId!);
      const where = repoFullName
        ? and(userFilter, eq(scansTable.repoFullName, repoFullName))
        : userFilter;
      // Explicit column projection avoids fetching multi-MB raw_results JSONB on list pages.
      const rows = await db
        .select({
          id: scansTable.id,
          repoUrl: scansTable.repoUrl,
          repoFullName: scansTable.repoFullName,
          status: scansTable.status,
          score: scansTable.score,
          riskLevel: scansTable.riskLevel,
          createdAt: scansTable.createdAt,
          completedAt: scansTable.completedAt,
        })
        .from(scansTable)
        .where(where)
        .orderBy(desc(scansTable.createdAt))
        .limit(limit);
      const out = rows
        .map(rowToSummary)
        .map((s) => ListScansResponseItem.parse(s));
      return reply.code(200).send(out);
    },
  );

  fastify.post<{
    Body: ScanRequest | unknown;
    Reply: {
      201: Scan;
      400: ErrorResponse;
      422: ScanDeniedErrorResponse;
      429: ScanBusyErrorResponse;
      503: ErrorResponse;
    };
  }>(
    "/scans",
    { preHandler: [optionalAuth, scanCreateLimiter] },
    async (request, reply) => {
      if (isShuttingDown()) {
        reply.header("Retry-After", "10");
        return reply.code(503).send({
          error: "Server is restarting. Please retry in a few seconds.",
        });
      }

      const parsed = CreateScanBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request body" });
      }
      const coords = parseRepoUrl(parsed.data.repoUrl);
      if (!coords) {
        return reply
          .code(400)
          .send({ error: "Could not parse the GitHub repository URL." });
      }

      const forceRefresh = Boolean(parsed.data.forceRefresh);
      const userToken = await fastify.auth.resolveGithubToken(
        request.userId ?? null,
        fastify.config,
      );
      const effectiveToken = userToken ?? fastify.config.githubPublicToken;

      const meta = await fetchRepoMeta(coords, effectiveToken, logger, {
        onRateLimit: recordGitHubRateLimit,
      });

      let policy: RepoPolicyDecision | undefined;
      let headCommitSha: string | null = null;
      const canonicalFullName =
        meta?.fullName ?? `${coords.owner}/${coords.repo}`;

      if (meta) {
        metrics.repoSizeKb.observe(meta.sizeKb);
        policy = evaluateRepoPolicy(meta, fastify.config.policy);
        if (policy.tier === "deny") {
          recordScanDenied({
            repoFullName: canonicalFullName,
            reason: policy.denyCode ?? "REPO_DENIED",
            sizeKb: meta.sizeKb,
          });
          return reply.code(422).send({
            error: policy.reason,
            code: policy.denyCode ?? "REPO_DENIED",
            sizeKb: meta.sizeKb,
            maxSizeKb: fastify.config.policy.maxRepoSizeKb,
          });
        }

        headCommitSha = await fetchRepoHeadSha(
          coords,
          meta.defaultBranch,
          effectiveToken,
          logger,
          { onRateLimit: recordGitHubRateLimit },
        );

        // Commit-aware L1/L2 cache lookup (public repos only).
        if (fastify.config.cache.enabled && !meta.isPrivate) {
          if (forceRefresh) {
            recordCacheDecision({
              repoFullName: canonicalFullName,
              result: "bypass",
              isAwesomeOrCurated: policy.isAwesomeOrCurated,
            });
          } else {
            const l1Hit = fastify.scanCache.get(
              canonicalFullName,
              headCommitSha,
            );
            let cachedSnapshot = l1Hit?.entry.snapshot ?? null;
            let cacheSource: "hit_l1" | "hit_l2" | null = l1Hit
              ? "hit_l1"
              : null;

            if (!cachedSnapshot) {
              try {
                const l2 = await lookupL2CachedScan(
                  canonicalFullName,
                  headCommitSha,
                  fastify.config.cache.ttlMs,
                );
                if (l2) {
                  cachedSnapshot = l2;
                  cacheSource = "hit_l2";
                  fastify.scanCache.set({
                    repoFullName: canonicalFullName,
                    headCommitSha: l2.headCommitSha ?? headCommitSha,
                    stars: meta.stars,
                    isPrivate: false,
                    isAwesomeOrCurated: isAwesomeOrCuratedRepo(meta),
                    snapshot: l2,
                  });
                }
              } catch (err) {
                logger.warn({ err }, "L2 cache lookup failed; continuing");
              }
            }

            if (cachedSnapshot && cacheSource) {
              recordCacheDecision({
                repoFullName: canonicalFullName,
                result: cacheSource,
                priority: l1Hit?.priority,
                isAwesomeOrCurated: policy.isAwesomeOrCurated,
              });
              const now = new Date();
              const cachedId = randomUUID();
              const inserted = await db
                .insert(scansTable)
                .values({
                  id: cachedId,
                  userId: request.userId ?? null,
                  repoUrl: parsed.data.repoUrl,
                  repoFullName: canonicalFullName,
                  isPrivate: "false",
                  status: "complete",
                  progress: 100,
                  currentStage: null,
                  score: cachedSnapshot.score,
                  riskLevel: cachedSnapshot.riskLevel,
                  signals: cachedSnapshot.signals,
                  factors: cachedSnapshot.factors ?? [],
                  summary: cachedSnapshot.summary,
                  rawResults: cachedSnapshot.rawResults,
                  headCommitSha: cachedSnapshot.headCommitSha ?? headCommitSha,
                  analysisTier: cachedSnapshot.analysisTier ?? policy.tier,
                  cacheHit: "true",
                  durationMs: 0,
                  stageTimings: cachedSnapshot.stageTimings,
                  workerInstanceId: fastify.config.lifecycle.instanceId,
                  heartbeatAt: now,
                  createdAt: now,
                  completedAt: now,
                })
                .returning();

              recordScanCompleted({
                scanId: cachedId,
                repoFullName: canonicalFullName,
                tier: cachedSnapshot.analysisTier ?? policy.tier,
                status: "complete",
                cacheHit: true,
                sizeKb: meta.sizeKb,
                durationMs: 0,
              });

              const payload = GetScanResponse.parse(rowToScan(inserted[0]));
              return reply.code(201).send(payload);
            }

            recordCacheDecision({
              repoFullName: canonicalFullName,
              result: "miss",
              isAwesomeOrCurated: policy.isAwesomeOrCurated,
            });
          }
        }
      }

      if (!tryAcquireScanSlot()) {
        metrics.scansDeniedTotal.inc({ reason: "busy" });
        reply.header("Retry-After", "30");
        return reply.code(429).send({
          error:
            "The scanner is busy running other jobs. Please retry in a few moments.",
          activeScans: getActiveScanCount(),
          maxConcurrentScans: getMaxConcurrentScans(),
          retryAfterSeconds: 30,
        });
      }

      const id = randomUUID();
      const now = new Date();
      let row: ScanRow;
      try {
        const inserted = await db
          .insert(scansTable)
          .values({
            id,
            userId: request.userId ?? null,
            repoUrl: parsed.data.repoUrl,
            repoFullName: canonicalFullName,
            status: "pending",
            progress: 0,
            currentStage: "Queued",
            factors: [],
            analysisTier: policy?.tier ?? null,
            headCommitSha,
            cacheHit: "false",
            workerInstanceId: fastify.config.lifecycle.instanceId,
            heartbeatAt: now,
            createdAt: now,
          })
          .returning();
        row = inserted[0];
      } catch (err) {
        releaseScanSlot();
        throw err;
      }
      // Fire-and-forget; the runner releases its concurrency slot in finally.
      dispatcher.dispatch({
        scanId: id,
        repoUrl: parsed.data.repoUrl,
        userId: request.userId ?? null,
        precomputedMeta: meta,
        policy,
        headCommitSha,
        forceRefresh,
      });
      const payload = GetScanResponse.parse(rowToScan(row));
      return reply.code(201).send(payload);
    },
  );

  fastify.get<{
    Params: ScanIdParams;
    Reply: { 200: string; 404: ErrorResponse };
  }>(
    "/scans/:id/debug",
    { preHandler: [optionalAuth] },
    async (request, reply) => {
      const id = String(request.params.id ?? "");
      const rows = await db
        .select()
        .from(scansTable)
        .where(eq(scansTable.id, id))
        .limit(1);
      if (rows.length === 0) {
        return reply.code(404).send({ error: "Scan not found" });
      }
      const row = rows[0];

      // Authorize
      if (row.userId && row.userId !== request.userId) {
        return reply.code(404).send({ error: "Scan not found" });
      }

      const raw = (
        row.rawResults && typeof row.rawResults === "object"
          ? row.rawResults
          : {}
      ) as StoredRawResults;
      const gitleaksBlock = raw.gitleaks;
      const findings = Array.isArray(gitleaksBlock?.findings)
        ? gitleaksBlock.findings
        : [];

      const signals = (
        row.signals && typeof row.signals === "object" ? row.signals : {}
      ) as StoredSignals;
      const aggregatedRisk =
        typeof signals.gitleaksRisk === "number" ? signals.gitleaksRisk : 0;

      // Attempt to parse final penalty from factors
      const factors = Array.isArray(row.factors) ? row.factors : [];
      const finalPenalty = readFactorImpact(factors, "secrets_found");

      // Semgrep block details
      const semgrepBlock = raw.semgrep;
      const semgrepFindings = Array.isArray(semgrepBlock?.findings)
        ? semgrepBlock.findings
        : [];
      const semgrepRawCount =
        typeof semgrepBlock?.count === "number" ? semgrepBlock.count : 0;
      const semgrepCalibratedCount =
        typeof signals.staticIssues === "number" ? signals.staticIssues : 0;
      const semgrepPenalty = readFactorImpact(factors, "static_issues");

      const md = generateUnifiedMarkdownReport(
        row.repoFullName ?? "Unknown",
        // Gitleaks
        findings.length,
        aggregatedRisk,
        finalPenalty,
        findings,
        // Semgrep
        semgrepRawCount,
        semgrepCalibratedCount,
        semgrepPenalty,
        semgrepFindings,
      );

      return reply.type("text/markdown; charset=utf-8").code(200).send(md);
    },
  );

  fastify.get<{
    Params: ScanIdParams;
    Reply: { 200: Scan; 404: ErrorResponse };
  }>(
    "/scans/:id",
    { preHandler: [optionalAuth] },
    async (request, reply) => {
      const id = String(request.params.id ?? "");
      const rows = await db
        .select()
        .from(scansTable)
        .where(eq(scansTable.id, id))
        .limit(1);
      if (rows.length === 0) {
        return reply.code(404).send({ error: "Scan not found" });
      }
      let row = rows[0];
      // Anonymous scans (userId=null) are viewable by anyone with the link.
      // User-owned scans are only viewable by the owner.
      if (row.userId && row.userId !== request.userId) {
        return reply.code(404).send({ error: "Scan not found" });
      }
      // Lazy stale-scan recovery: handles multi-replica crashes where another
      // instance died mid-scan without updating the row.
      if (isScanStale(row, fastify.config.lifecycle.staleScanTimeoutMs)) {
        const failedAt = new Date();
        const staleMsg =
          "Scan timed out or worker terminated unexpectedly. Click Re-scan to retry.";
        try {
          await db
            .update(scansTable)
            .set({
              status: "failed",
              progress: 0,
              currentStage: null,
              errorMessage: staleMsg,
              completedAt: failedAt,
            })
            .where(eq(scansTable.id, id));
        } catch (err) {
          logger.warn({ err, scanId: id }, "Lazy stale scan update failed");
        }
        metrics.scansReapedTotal.inc();
        row = {
          ...row,
          status: "failed",
          progress: 0,
          currentStage: null,
          errorMessage: staleMsg,
          completedAt: failedAt,
        };
      }
      const payload = GetScanResponse.parse(rowToScan(row));
      return reply.code(200).send(payload);
    },
  );
};

export default scansRoutes;
