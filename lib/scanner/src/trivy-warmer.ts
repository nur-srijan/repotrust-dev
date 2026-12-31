import { spawn } from "node:child_process";
import { noopLogger, type ScannerLogger } from "./logger.js";

const DAILY_MS = 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

let warming = false;
let dbReady = false;
let activeWarmPromise: Promise<boolean> | null = null;
let refreshTimer: NodeJS.Timeout | null = null;

function downloadTrivyDb(log: ScannerLogger): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(
      "trivy",
      ["image", "--download-db-only", "--quiet"],
      {
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      },
    );
    let stderr = "";
    child.stderr.on("data", (d) => {
      if (stderr.length < 4096) stderr += d.toString();
    });
    const timer = setTimeout(() => {
      if (!settled) {
        try {
          if (process.platform !== "win32" && child.pid) {
            process.kill(-child.pid, "SIGKILL");
          } else {
            child.kill("SIGKILL");
          }
        } catch {
          /* ignore */
        }
      }
    }, DOWNLOAD_TIMEOUT_MS);
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      log.warn({ err: String(err) }, "Trivy DB download failed to start");
      resolve(false);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve(true);
      } else {
        log.warn(
          { code, stderr: stderr.slice(0, 500) },
          "Trivy DB download exited non-zero",
        );
        resolve(false);
      }
    });
  });
}

async function runWarm(reason: string, log: ScannerLogger): Promise<boolean> {
  if (warming && activeWarmPromise) {
    log.debug({ reason }, "Trivy DB warm already in progress; awaiting");
    return activeWarmPromise;
  }
  warming = true;
  const start = Date.now();
  log.info({ reason }, "Pre-warming Trivy vulnerability database");
  const promise = (async () => {
    try {
      const ok = await downloadTrivyDb(log);
      const durationMs = Date.now() - start;
      if (ok) {
        dbReady = true;
        log.info({ durationMs, reason }, "Trivy vulnerability DB ready");
      } else {
        log.warn(
          { durationMs, reason },
          "Trivy DB warm did not complete; first scan may download it",
        );
      }
      return ok;
    } finally {
      warming = false;
      activeWarmPromise = null;
    }
  })();
  activeWarmPromise = promise;
  return promise;
}

function trivyAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("which", ["trivy"], {
      env: process.env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.on("error", () => resolve(false));
    child.on("close", (code) =>
      resolve(code === 0 && out.trim().length > 0),
    );
  });
}

export function isTrivyDbReady(): boolean {
  return dbReady;
}

/**
 * Waits up to `maxWaitMs` for an in-flight Trivy DB warm to finish so concurrent
 * scans do not collide on Trivy's cache lockfile right after container boot.
 */
export async function waitForTrivyReady(maxWaitMs = 15_000): Promise<boolean> {
  if (dbReady) return true;
  if (!activeWarmPromise) return false;
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      activeWarmPromise,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(dbReady), maxWaitMs);
        if (typeof timer.unref === "function") timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function startTrivyWarmer(log: ScannerLogger = noopLogger): void {
  // Fire-and-forget: never block server startup.
  void (async () => {
    if (!(await trivyAvailable())) {
      log.info(
        "Trivy CLI not installed; skipping vulnerability DB pre-warm",
      );
      return;
    }
    await runWarm("startup", log);
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      void runWarm("scheduled-refresh", log);
    }, DAILY_MS);
    // Allow process to exit even if timer is still pending.
    if (typeof refreshTimer.unref === "function") refreshTimer.unref();
  })();
}

export function stopTrivyWarmer(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}
