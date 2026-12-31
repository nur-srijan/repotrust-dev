import { runMigrations } from "@workspace/db";
import { startTrivyWarmer } from "@workspace/scanner";
import { buildApp } from "./app";
import { loadConfig } from "./config";
import {
  cleanupStaleTempDirs,
  gracefulShutdown,
  recoverInterruptedScans,
  startStaleScanWatchdog,
} from "./lib/lifecycle";
import { logger } from "./lib/logger";

async function start(): Promise<void> {
  const config = loadConfig();

  // Initialize database schema automatically so fresh Docker/Cloud Run volumes
  // work out-of-the-box without manual drizzle-kit push.
  await runMigrations();

  // Sweep orphaned /tmp/repotrust-* dirs (critical on Cloud Run RAM-backed tmpfs).
  await cleanupStaleTempDirs(logger);

  // Recover scans left in pending/running by a previous container crash/restart.
  // In local/single-node mode, reap all in-flight rows immediately; in hosted
  // multi-replica mode, reap rows whose heartbeat is stale.
  await recoverInterruptedScans({
    log: logger,
    staleTimeoutMs: config.lifecycle.staleScanTimeoutMs,
    reapAllInFlight: config.authMode === "local",
  });

  // Periodic stale-scan watchdog for multi-instance Cloud Run resilience.
  startStaleScanWatchdog({
    log: logger,
    staleTimeoutMs: config.lifecycle.staleScanTimeoutMs,
  });

  // Kick off the Trivy DB warm before binding the port so the download
  // has a head start. It is fire-and-forget and never blocks startup.
  startTrivyWarmer(logger);

  const app = await buildApp(config);

  const onSignal = (signalName: string) => {
    void gracefulShutdown({
      app,
      log: logger,
      graceMs: config.lifecycle.shutdownGraceMs,
      signalName,
    });
  };
  process.once("SIGTERM", () => onSignal("SIGTERM"));
  process.once("SIGINT", () => onSignal("SIGINT"));

  await app.listen({ port: config.port, host: config.host });
}

start().catch((err) => {
  logger.error({ err }, "Error starting server");
  process.exit(1);
});
