/**
 * Gitleaks Confidence Model — Shared Types
 *
 * GitleaksFinding: a fully-enriched finding ready for confidence scoring.
 * The `secret` field is held only in-memory for entropy computation and is
 * NEVER persisted to the database; only `redactedPreview` is stored.
 *
 * ConfidenceResult: per-finding output from the confidence engine.
 * EnrichedFinding: the union stored in rawResults (secret stripped out).
 */

export type GitleaksFinding = {
  /** Gitleaks rule identifier (e.g. "aws-access-token") */
  ruleId: string;
  /** Relative file path within the repo */
  file: string;
  startLine: number;
  endLine: number;
  /** Raw secret — in-memory only, used for Shannon entropy. Never stored. */
  secret: string | null;
  /** Partially-masked preview safe to store */
  redactedPreview: string | null;
  description: string | null;

  // ── Enriched fields added before confidence scoring ──────────────────────
  /** Shannon entropy of the secret string (or null if unavailable) */
  entropy: number | null;
  /** How many findings in the scan share the exact same secret string */
  occurrences: number;
  /** Total number of findings detected in the same file */
  secretsInFile: number;
};

export type FactorScores = {
  pathContext: number;
  entropy: number;
  uniqueness: number;
  keywordContext: number;
  fileDensity: number;
};

export type ConfidenceResult = {
  /** Weighted aggregate of all factor scores — range [0.0, 1.0] */
  confidence: number;
  /** Severity of the credential type — range [0.0, 1.0] */
  severity: number;
  /** Potential blast-radius of this credential type — range [0.0, 1.0] */
  impact: number;
  /** severity × confidence × impact */
  finalScore: number;
  /** Human-readable explanation of each factor's contribution */
  reasons: string[];
  factorScores: FactorScores;
};

/** Safe-to-store finding (secret stripped; confidence metadata added) */
export type EnrichedFinding = Omit<GitleaksFinding, "secret"> &
  ConfidenceResult;

/**
 * Aggregate output of the confidence engine for a whole scan.
 * `aggregatedRisk` is the log-sum risk used directly by the scorer.
 */
export type GitleaksConfidenceOutput = {
  /** Raw Gitleaks finding count (for display only — does not drive scoring) */
  rawCount: number;
  /**
   * Σ log(1 + finalScore) across all findings.
   * Used by scoring.ts as the canonical "gitleaks risk" penalty input.
   */
  aggregatedRisk: number;
  /** Enriched findings (secret field removed) safe for DB storage */
  enrichedFindings: EnrichedFinding[];
};
