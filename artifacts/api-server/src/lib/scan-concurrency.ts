import { logger } from "./logger";

const DEFAULT_MAX = 3;

function readMaxConcurrent(): number {
  const raw = process.env.MAX_CONCURRENT_SCANS;
  if (!raw) return DEFAULT_MAX;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    logger.warn(
      { value: raw },
      "Invalid MAX_CONCURRENT_SCANS; falling back to default.",
    );
    return DEFAULT_MAX;
  }
  return parsed;
}

const maxConcurrent = readMaxConcurrent();
let active = 0;

export function getMaxConcurrentScans(): number {
  return maxConcurrent;
}

export function getActiveScanCount(): number {
  return active;
}

export function tryAcquireScanSlot(): boolean {
  if (active >= maxConcurrent) return false;
  active += 1;
  return true;
}

export function releaseScanSlot(): void {
  active = Math.max(0, active - 1);
}
