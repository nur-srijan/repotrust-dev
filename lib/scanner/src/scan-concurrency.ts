import { noopLogger, type ScannerLogger } from "./logger.js";

const DEFAULT_MAX = 3;

function readMaxConcurrent(log: ScannerLogger): number {
  const raw = process.env.MAX_CONCURRENT_SCANS;
  if (!raw) return DEFAULT_MAX;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    log.warn(
      { value: raw },
      "Invalid MAX_CONCURRENT_SCANS; falling back to default.",
    );
    return DEFAULT_MAX;
  }
  return parsed;
}

export interface ScanConcurrencyLimiter {
  getMaxConcurrentScans(): number;
  getActiveScanCount(): number;
  tryAcquireScanSlot(): boolean;
  releaseScanSlot(): void;
}

export function createScanConcurrency(opts?: {
  maxConcurrent?: number;
  logger?: ScannerLogger;
}): ScanConcurrencyLimiter {
  const log = opts?.logger ?? noopLogger;
  const max =
    opts?.maxConcurrent && opts.maxConcurrent > 0
      ? opts.maxConcurrent
      : readMaxConcurrent(log);
  let active = 0;

  return {
    getMaxConcurrentScans: () => max,
    getActiveScanCount: () => active,
    tryAcquireScanSlot: () => {
      if (active >= max) return false;
      active += 1;
      return true;
    },
    releaseScanSlot: () => {
      active = Math.max(0, active - 1);
    },
  };
}

let activeLogger: ScannerLogger = noopLogger;
const maxConcurrent = readMaxConcurrent(activeLogger);
let active = 0;

export function configureScanConcurrencyLogger(logger: ScannerLogger): void {
  activeLogger = logger;
}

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
