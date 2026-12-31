export type AnalysisTier = "deny" | "light" | "standard" | "full";

export type DenyCode = "REPO_TOO_LARGE" | "REPO_EMPTY" | "REPO_DENIED";

export interface RepoPolicyMeta {
  fullName: string | null;
  repoName: string | null;
  primaryLanguage: string | null;
  stars: number;
  sizeKb: number;
  topics: string[];
}

export interface RepoPolicyConfig {
  /** Hard deny cutoff in KB (default: 300_000 KB = 300 MB). */
  maxRepoSizeKb: number;
  /** Repos strictly larger than this use "light" tier (default: 100_000 KB = 100 MB). */
  lightThresholdKb: number;
  /** Repos strictly larger than this use "standard" tier (default: 25_000 KB = 25 MB). */
  standardThresholdKb: number;
  /** Explicit deny patterns (exact owner/repo or substring/glob). */
  denyRepoPatterns: string[];
  /** Strictly-local escape hatch (ONLY honored when authMode === "local"). */
  allowUnlimitedLocal: boolean;
}

export interface RepoPolicyDecision {
  tier: AnalysisTier;
  reason: string;
  denyCode: DenyCode | null;
  cloneBlobLimit: string | null;
  runGitleaks: boolean;
  runTrivy: boolean;
  runSemgrep: boolean;
  semgrepTimeoutSec: number;
  gitleaksMaxTargetMb: number | null;
  skippedScanners: string[];
  isAwesomeOrCurated: boolean;
}

export const DEFAULT_POLICY_CONFIG: RepoPolicyConfig = {
  maxRepoSizeKb: 300_000,
  lightThresholdKb: 100_000,
  standardThresholdKb: 25_000,
  denyRepoPatterns: [],
  allowUnlimitedLocal: false,
};

const AWESOME_NAME_RE = /(?:^awesome(?:[-_]|$)|[-_]awesome$)/i;
const AWESOME_TOPICS = new Set([
  "awesome",
  "awesome-list",
  "awesome-lists",
  "curated-list",
  "lists",
]);

/**
 * Detects `awesome-*` and curated-list / docs-only repositories so they do not
 * squat in the weighted star cache or waste Semgrep CPU on Markdown lists.
 */
export function isAwesomeOrCuratedRepo(
  meta: Pick<
    RepoPolicyMeta,
    "repoName" | "fullName" | "topics" | "primaryLanguage" | "stars"
  >,
): boolean {
  const name =
    meta.repoName ??
    (meta.fullName ? meta.fullName.split("/")[1] ?? meta.fullName : "");
  if (name && AWESOME_NAME_RE.test(name)) {
    return true;
  }
  if (Array.isArray(meta.topics)) {
    for (const t of meta.topics) {
      if (AWESOME_TOPICS.has(t.trim().toLowerCase())) {
        return true;
      }
    }
  }
  const lang = meta.primaryLanguage?.trim().toLowerCase() ?? null;
  if ((lang === null || lang === "markdown") && meta.stars >= 1000) {
    return true;
  }
  return false;
}

function matchesDenyPattern(fullName: string | null, patterns: string[]): boolean {
  if (!fullName || patterns.length === 0) return false;
  const normalized = fullName.toLowerCase();
  for (const raw of patterns) {
    const p = raw.trim().toLowerCase();
    if (!p) continue;
    if (p.includes("*")) {
      const escaped = p
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*");
      if (new RegExp(`^${escaped}$`, "i").test(normalized)) return true;
    } else if (normalized === p) {
      return true;
    }
  }
  return false;
}

export function evaluateRepoPolicy(
  meta: RepoPolicyMeta,
  overrides?: Partial<RepoPolicyConfig>,
): RepoPolicyDecision {
  const cfg: RepoPolicyConfig = {
    ...DEFAULT_POLICY_CONFIG,
    ...overrides,
  };
  const isAwesomeOrCurated = isAwesomeOrCuratedRepo(meta);

  if (meta.sizeKb <= 0) {
    return {
      tier: "deny",
      denyCode: "REPO_EMPTY",
      reason: "Repository appears to be empty (0 KB) and has nothing to scan.",
      cloneBlobLimit: null,
      runGitleaks: false,
      runTrivy: false,
      runSemgrep: false,
      semgrepTimeoutSec: 0,
      gitleaksMaxTargetMb: null,
      skippedScanners: ["gitleaks", "semgrep", "trivy"],
      isAwesomeOrCurated,
    };
  }

  if (cfg.allowUnlimitedLocal) {
    return {
      tier: "full",
      denyCode: null,
      reason: "Local unlimited scan bypass enabled.",
      cloneBlobLimit: "2m",
      runGitleaks: true,
      runTrivy: true,
      runSemgrep: true,
      semgrepTimeoutSec: 60,
      gitleaksMaxTargetMb: null,
      skippedScanners: [],
      isAwesomeOrCurated,
    };
  }

  if (matchesDenyPattern(meta.fullName, cfg.denyRepoPatterns)) {
    return {
      tier: "deny",
      denyCode: "REPO_DENIED",
      reason: `Repository "${meta.fullName}" is excluded by server scan policy.`,
      cloneBlobLimit: null,
      runGitleaks: false,
      runTrivy: false,
      runSemgrep: false,
      semgrepTimeoutSec: 0,
      gitleaksMaxTargetMb: null,
      skippedScanners: ["gitleaks", "semgrep", "trivy"],
      isAwesomeOrCurated,
    };
  }

  if (meta.sizeKb > cfg.maxRepoSizeKb) {
    const sizeMb = Math.round(meta.sizeKb / 1024);
    const maxMb = Math.round(cfg.maxRepoSizeKb / 1024);
    return {
      tier: "deny",
      denyCode: "REPO_TOO_LARGE",
      reason: `Repository is too large to scan safely (${sizeMb} MB exceeds the ${maxMb} MB limit).`,
      cloneBlobLimit: null,
      runGitleaks: false,
      runTrivy: false,
      runSemgrep: false,
      semgrepTimeoutSec: 0,
      gitleaksMaxTargetMb: null,
      skippedScanners: ["gitleaks", "semgrep", "trivy"],
      isAwesomeOrCurated,
    };
  }

  if (meta.sizeKb > cfg.lightThresholdKb || isAwesomeOrCurated) {
    const reason = isAwesomeOrCurated
      ? "Curated/documentation repository: running light analysis (Semgrep skipped)."
      : `Large repository (${Math.round(meta.sizeKb / 1024)} MB): running light analysis (Semgrep skipped to protect memory/latency).`;
    return {
      tier: "light",
      denyCode: null,
      reason,
      cloneBlobLimit: "512k",
      runGitleaks: true,
      runTrivy: true,
      runSemgrep: false,
      semgrepTimeoutSec: 0,
      gitleaksMaxTargetMb: 1,
      skippedScanners: ["semgrep"],
      isAwesomeOrCurated,
    };
  }

  if (meta.sizeKb > cfg.standardThresholdKb) {
    return {
      tier: "standard",
      denyCode: null,
      reason: `Medium repository (${Math.round(meta.sizeKb / 1024)} MB): running standard analysis with scoped Semgrep.`,
      cloneBlobLimit: "1m",
      runGitleaks: true,
      runTrivy: true,
      runSemgrep: true,
      semgrepTimeoutSec: 30,
      gitleaksMaxTargetMb: 2,
      skippedScanners: [],
      isAwesomeOrCurated,
    };
  }

  return {
    tier: "full",
    denyCode: null,
    reason: "Full security analysis pipeline.",
    cloneBlobLimit: "2m",
    runGitleaks: true,
    runTrivy: true,
    runSemgrep: true,
    semgrepTimeoutSec: 60,
    gitleaksMaxTargetMb: null,
    skippedScanners: [],
    isAwesomeOrCurated,
  };
}
