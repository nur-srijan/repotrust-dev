export type { ScannerLogger } from "./logger.js";
export { noopLogger } from "./logger.js";
export type { ScanDispatchPayload, ScanDispatcher } from "./dispatcher.js";

export {
  DEFAULT_POLICY_CONFIG,
  isAwesomeOrCuratedRepo,
  evaluateRepoPolicy,
  type AnalysisTier,
  type DenyCode,
  type RepoPolicyMeta,
  type RepoPolicyConfig,
  type RepoPolicyDecision,
} from "./policy.js";

export {
  parseRepoUrl,
  runBoundedSubprocess,
  fetchRepoMeta,
  fetchRepoHeadSha,
  fetchGitHubSignals,
  performScan,
  type RunResult,
  type RepoMeta,
  type GhSignals,
  type GitHubRateLimitInfo,
  type StageTimings,
  type RepoCoords,
  type ScanArtifacts,
  type StageReporter,
  type PerformScanOptions,
} from "./scanner.js";

export {
  computeScore,
  riskLevelFromScore,
  type ScoringResult,
} from "./scoring.js";

export {
  createScanConcurrency,
  configureScanConcurrencyLogger,
  getMaxConcurrentScans,
  getActiveScanCount,
  tryAcquireScanSlot,
  releaseScanSlot,
  type ScanConcurrencyLimiter,
} from "./scan-concurrency.js";

export {
  startTrivyWarmer,
  stopTrivyWarmer,
  waitForTrivyReady,
  isTrivyDbReady,
} from "./trivy-warmer.js";

export {
  generateUnifiedMarkdownReport,
  generateMarkdownReport,
} from "./signals/debug-reporter.js";
export { computeGitleaksConfidence } from "./signals/gitleaks-confidence.js";
export {
  computeSemgrepConfidence,
  type SemgrepFinding,
  type SemgrepFactorScores,
  type SemgrepConfidenceResult,
  type SemgrepConfidenceOutput,
  type EnrichedSemgrepFinding,
} from "./signals/semgrep-confidence.js";
export type {
  GitleaksFinding,
  FactorScores,
  ConfidenceResult,
  EnrichedFinding,
  GitleaksConfidenceOutput,
} from "./signals/types.js";
export {
  GITLEAKS_MAX_PENALTY,
  GITLEAKS_RISK_SCALE,
  LOW_CONFIDENCE_PATH_SEGMENTS,
  HIGH_CONFIDENCE_PATH_SEGMENTS,
} from "./signals/config.js";
