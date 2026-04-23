import { spawn } from "node:child_process";
import { logger } from "./logger";

const DAILY_MS = 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

let warming = false;
let refreshTimer: NodeJS.Timeout | null = null;

function downloadTrivyDb(): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(
      "trivy",
      ["image", "--download-db-only", "--quiet"],
      { env: process.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    const timer = setTimeout(() => {
      if (!settled) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }, DOWNLOAD_TIMEOUT_MS);
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      logger.warn({ err: String(err) }, "Trivy DB download failed to start");
      resolve(false);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve(true);
      } else {
        logger.warn(
          { code, stderr: stderr.slice(0, 500) },
          "Trivy DB download exited non-zero",
        );
        resolve(false);
      }
    });
  });
}

async function runWarm(reason: string): Promise<void> {
  if (warming) {
    logger.debug({ reason }, "Trivy DB warm already in progress; skipping");
    return;
  }
  warming = true;
  const start = Date.now();
  logger.info({ reason }, "Pre-warming Trivy vulnerability database");
  try {
    const ok = await downloadTrivyDb();
    const durationMs = Date.now() - start;
    if (ok) {
      logger.info({ durationMs, reason }, "Trivy vulnerability DB ready");
    } else {
      logger.warn(
        { durationMs, reason },
        "Trivy DB warm did not complete; first scan may download it",
      );
    }
  } finally {
    warming = false;
  }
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

export function startTrivyWarmer(): void {
  // Fire-and-forget: never block server startup.
  void (async () => {
    if (!(await trivyAvailable())) {
      logger.info(
        "Trivy CLI not installed; skipping vulnerability DB pre-warm",
      );
      return;
    }
    await runWarm("startup");
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      void runWarm("scheduled-refresh");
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
