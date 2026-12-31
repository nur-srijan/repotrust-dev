import { configureScanConcurrencyLogger } from "@workspace/scanner";
import { logger } from "./logger";

configureScanConcurrencyLogger(logger);

export {
  createScanConcurrency,
  getMaxConcurrentScans,
  getActiveScanCount,
  tryAcquireScanSlot,
  releaseScanSlot,
  type ScanConcurrencyLimiter,
} from "@workspace/scanner";
