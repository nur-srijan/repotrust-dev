import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { and, inArray, isNull, lt, or } from "drizzle-orm";
import { closeDb, db, scansTable, type ScanRow } from "@workspace/db";
import { stopTrivyWarmer, type ScannerLogger } from "@workspace/scanner";
import { metrics } from "./telemetry";

const TEMP_PREFIXES = ["repotrust-", "repotrust-auth-", "repotrust-gl-"];

let shuttingDown = false;
const activeControllers = new Map<string, AbortController>();
let watchdogTimer: NodeJS.Timeout | null = null;

export function isShuttingDown(): boolean {
  return shuttingDown;
}

export function setShuttingDownForTests(value: boolean): void {
  shuttingDown = value;
}

export function registerActiveScan(scanId: string): AbortSignal {
  const controller = new AbortController();
  activeControllers.set(scanId, controller);
  return controller.signal;
}

export function unregisterActiveScan(scanId: string): void {
  activeControllers.delete(scanId);
}

export function getActiveScanIds(): string[] {
  return [...activeControllers.keys()];
}

export function isScanStale(
  row: Pick<ScanRow, "status" | "heartbeatAt" | "createdAt">,
  staleTimeoutMs: number,
  nowMs = Date.now(),
): boolean {
  if (row.status !== "pending" && row.status !== "running") return false;
  const refTime = (row.heartbeatAt ?? row.createdAt)?.getTime?.() ?? 0;
  return nowMs - refTime > staleTimeoutMs;
}

/**
 * Removes orphaned temporary clone/auth/report directories from os.tmpdir()
 * (critical on Cloud Run where /tmp is RAM-backed tmpfs).
 */
export async function cleanupStaleTempDirs(
  log: ScannerLogger,
  opts?: { maxAgeMs?: number },
): Promise<number> {
  const maxAgeMs = opts?.maxAgeMs ?? 0;
  const now = Date.now();
  let removed = 0;
  try {
    const base = tmpdir();
    const entries = await readdir(base);
    for (const name of entries) {
      if (!TEMP_PREFIXES.some((p) => name.startsWith(p))) continue;
      const full = path.join(base, name);
      try {
        if (maxAgeMs > 0) {
          const st = await stat(full);
          if (now - st.mtimeMs < maxAgeMs) continue;
        }
        await rm(full, { recursive: true, force: true });
        removed += 1;
      } catch {
        /* ignore individual removal errors */
      }
    }
    if (removed > 0) {
      log.info({ removed }, "Cleaned up stale temporary scan directories");
    }
  } catch (err) {
    log.warn({ err }, "Failed to sweep temp directory");
  }
  return removed;
}

/**
 * Marks orphaned `pending` / `running` scans as `failed` so containers restarted
 * mid-scan never leave the frontend polling "Running" forever.
 *
 * - `mode: "startup"`: marks all in-flight rows whose heartbeat is stale OR all
 *   rows when `reapAllOnStartup` is true (single-node Docker / local restart).
 * - `mode: "watchdog"`: marks rows whose `heartbeatAt` (or `createdAt` if null)
 *   is older than `staleTimeoutMs`.
 */
export async function recoverInterruptedScans(opts: {
  log: ScannerLogger;
  staleTimeoutMs: number;
  reapAllInFlight?: boolean;
  reason?: string;
}): Promise<number> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - opts.staleTimeoutMs);
  const errorMessage =
    opts.reason ??
    "Scan was interrupted by a server restart or timeout. Click Re-scan to try again.";

  const statusCond = inArray(scansTable.status, ["pending", "running"]);
  const whereCond = opts.reapAllInFlight
    ? statusCond
    : and(
        statusCond,
        or(
          lt(scansTable.heartbeatAt, cutoff),
          and(isNull(scansTable.heartbeatAt), lt(scansTable.createdAt, cutoff)),
        ),
      );

  try {
    const updated = await db
      .update(scansTable)
      .set({
        status: "failed",
        progress: 0,
        currentStage: null,
        errorMessage,
        completedAt: now,
      })
      .where(whereCond)
      .returning({ id: scansTable.id });

    if (updated.length > 0) {
      metrics.scansReapedTotal.inc({}, updated.length);
      opts.log.warn(
        {
          event: "scan.reaped",
          count: updated.length,
          scanIds: updated.map((r) => r.id),
        },
        "Recovered interrupted/stale scans to failed state",
      );
    }
    return updated.length;
  } catch (err) {
    opts.log.error({ err }, "Failed to recover interrupted scans");
    return 0;
  }
}

export function startStaleScanWatchdog(opts: {
  log: ScannerLogger;
  staleTimeoutMs: number;
  intervalMs?: number;
}): void {
  stopStaleScanWatchdog();
  const intervalMs = opts.intervalMs ?? 60_000;
  watchdogTimer = setInterval(() => {
    void recoverInterruptedScans({
      log: opts.log,
      staleTimeoutMs: opts.staleTimeoutMs,
      reapAllInFlight: false,
      reason: "Scan timed out or worker terminated unexpectedly. Click Re-scan to retry.",
    });
  }, intervalMs);
  if (typeof watchdogTimer.unref === "function") watchdogTimer.unref();
}

export function stopStaleScanWatchdog(): void {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

export async function gracefulShutdown(opts: {
  app: FastifyInstance;
  log: ScannerLogger;
  graceMs: number;
  signalName: string;
}): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  opts.log.info(
    {
      signal: opts.signalName,
      inFlightScans: activeControllers.size,
    },
    "Graceful shutdown initiated",
  );

  // Force-exit safety net within Cloud Run's 10s SIGTERM window.
  const forceTimer = setTimeout(() => {
    opts.log.error("Graceful shutdown timed out; forcing exit");
    process.exit(1);
  }, opts.graceMs);
  if (typeof forceTimer.unref === "function") forceTimer.unref();

  stopStaleScanWatchdog();
  stopTrivyWarmer();

  const inFlightIds = [...activeControllers.keys()];
  for (const controller of activeControllers.values()) {
    controller.abort();
  }
  activeControllers.clear();

  if (inFlightIds.length > 0) {
    try {
      await db
        .update(scansTable)
        .set({
          status: "failed",
          progress: 0,
          currentStage: null,
          errorMessage:
            "Scan was interrupted because the server shut down. Click Re-scan to try again.",
          completedAt: new Date(),
        })
        .where(
          and(
            inArray(scansTable.id, inFlightIds),
            inArray(scansTable.status, ["pending", "running"]),
          ),
        );
    } catch (err) {
      opts.log.warn({ err }, "Failed to mark in-flight scans failed on shutdown");
    }
  }

  try {
    await opts.app.close();
  } catch (err) {
    opts.log.warn({ err }, "Error closing Fastify server");
  }

  await cleanupStaleTempDirs(opts.log);

  try {
    await closeDb();
  } catch (err) {
    opts.log.warn({ err }, "Error closing DB pool");
  }

  clearTimeout(forceTimer);
  opts.log.info("Graceful shutdown complete");
  process.exit(0);
}
