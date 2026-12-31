import { db, scansTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  computeScore,
  isAwesomeOrCuratedRepo,
  parseRepoUrl,
  performScan,
  releaseScanSlot,
  type RepoMeta,
  type RepoPolicyDecision,
  type ScanDispatcher,
} from "@workspace/scanner";
import { createAuthAdapter } from "../auth";
import { loadConfig, type AppConfig } from "../config";
import {
  registerActiveScan,
  unregisterActiveScan,
} from "./lifecycle";
import { logger } from "./logger";
import type { WeightedScanCache } from "./scan-cache";
import {
  recordGitHubRateLimit,
  recordScanCompleted,
} from "./telemetry";

export interface RunScanJobDeps {
  config?: AppConfig;
  resolveGithubToken?: (userId: string | null) => Promise<string | null>;
  cache?: WeightedScanCache;
}

export interface RunScanJobOptions {
  precomputedMeta?: RepoMeta | null;
  policy?: RepoPolicyDecision;
  headCommitSha?: string | null;
}

export async function runScanJob(
  scanId: string,
  repoUrl: string,
  userId: string | null,
  deps?: RunScanJobDeps,
  options?: RunScanJobOptions,
): Promise<void> {
  const startMs = Date.now();
  const config = deps?.config ?? loadConfig();
  const resolveGithubToken =
    deps?.resolveGithubToken ??
    ((uid: string | null) =>
      createAuthAdapter(config).resolveGithubToken(uid, config));

  const signal = registerActiveScan(scanId);
  let heartbeatTimer: NodeJS.Timeout | null = null;

  const persistUpdate = async (patch: Record<string, unknown>) => {
    try {
      await db
        .update(scansTable)
        .set({ ...patch, heartbeatAt: new Date() })
        .where(eq(scansTable.id, scanId));
    } catch (err) {
      logger.error({ err, scanId }, "failed to persist scan update");
    }
  };

  let repoFullName = repoUrl;
  let analysisTier = options?.policy?.tier ?? "full";
  let repoSizeKb = options?.precomputedMeta?.sizeKb ?? 0;

  try {
    const coords = parseRepoUrl(repoUrl);
    if (!coords) {
      await persistUpdate({
        status: "failed",
        progress: 0,
        currentStage: null,
        errorMessage: "Could not parse repository URL.",
        completedAt: new Date(),
      });
      return;
    }

    repoFullName =
      options?.precomputedMeta?.fullName ?? `${coords.owner}/${coords.repo}`;

    await persistUpdate({
      status: "running",
      progress: 5,
      currentStage: "Initializing scan",
      workerInstanceId: config.lifecycle.instanceId,
    });

    // Periodic heartbeat so stale-scan watchdog knows this worker is alive.
    heartbeatTimer = setInterval(() => {
      void db
        .update(scansTable)
        .set({ heartbeatAt: new Date() })
        .where(eq(scansTable.id, scanId))
        .catch(() => undefined);
    }, config.lifecycle.heartbeatIntervalMs);
    if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();

    const reporter = async (stage: string, progress: number) => {
      await persistUpdate({ currentStage: stage, progress });
    };

    const userToken = await resolveGithubToken(userId);
    const effectiveToken = userToken ?? config.githubPublicToken;

    const artifacts = await performScan(coords, reporter, effectiveToken, {
      logger,
      signal,
      precomputedMeta: options?.precomputedMeta,
      policy: options?.policy,
      policyConfig: config.policy,
      onGitHubRateLimit: recordGitHubRateLimit,
    });

    const scoringStart = Date.now();
    const result = computeScore(artifacts.signals);
    const scoringMs = Date.now() - scoringStart;
    const durationMs = Date.now() - startMs;
    const stageTimings = {
      ...artifacts.stageTimings,
      scoringMs,
      totalMs: durationMs,
    };

    repoFullName =
      artifacts.meta?.fullName ?? `${coords.owner}/${coords.repo}`;
    analysisTier = artifacts.analysisTier;
    repoSizeKb = artifacts.meta?.sizeKb ?? artifacts.signals.repoSizeKb ?? 0;
    const headCommitSha =
      artifacts.headCommitSha ?? options?.headCommitSha ?? null;
    const isPrivate = Boolean(artifacts.meta?.isPrivate);
    const completedAt = new Date();

    await persistUpdate({
      status: "complete",
      progress: 100,
      currentStage: null,
      score: result.score,
      riskLevel: result.riskLevel,
      signals: artifacts.signals,
      factors: result.factors,
      summary: result.summary,
      rawResults: artifacts.raw,
      repoFullName,
      isPrivate: isPrivate ? "true" : "false",
      headCommitSha,
      analysisTier,
      cacheHit: "false",
      durationMs,
      stageTimings,
      completedAt,
    });

    // Populate L1 weighted cache for public completed scans.
    if (deps?.cache && config.cache.enabled && !isPrivate) {
      const isAwesome = artifacts.meta
        ? isAwesomeOrCuratedRepo(artifacts.meta)
        : false;
      deps.cache.set({
        repoFullName,
        headCommitSha,
        stars: artifacts.meta?.stars ?? artifacts.signals.stars ?? 0,
        isPrivate,
        isAwesomeOrCurated: isAwesome,
        snapshot: {
          repoFullName,
          repoUrl,
          headCommitSha,
          analysisTier,
          score: result.score,
          riskLevel: result.riskLevel,
          signals: artifacts.signals,
          factors: result.factors,
          summary: result.summary,
          rawResults: artifacts.raw,
          durationMs,
          stageTimings,
          completedAt,
        },
      });
    }

    recordScanCompleted({
      scanId,
      repoFullName,
      tier: analysisTier,
      status: "complete",
      cacheHit: false,
      sizeKb: repoSizeKb,
      durationMs,
      stageTimings,
    });
  } catch (err) {
    const durationMs = Date.now() - startMs;
    logger.error({ err, scanId, repoFullName }, "scan job failed");
    await persistUpdate({
      status: "failed",
      progress: 0,
      currentStage: null,
      errorMessage:
        err instanceof Error ? err.message : "Unknown scan failure.",
      durationMs,
      completedAt: new Date(),
    });
    recordScanCompleted({
      scanId,
      repoFullName,
      tier: analysisTier,
      status: "failed",
      cacheHit: false,
      sizeKb: repoSizeKb,
      durationMs,
    });
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    unregisterActiveScan(scanId);
    releaseScanSlot();
  }
}

export function createInProcessScanDispatcher(
  deps?: RunScanJobDeps,
): ScanDispatcher {
  return {
    dispatch({ scanId, repoUrl, userId, precomputedMeta, policy, headCommitSha }) {
      void runScanJob(scanId, repoUrl, userId, deps, {
        precomputedMeta,
        policy,
        headCommitSha,
      });
    },
  };
}
