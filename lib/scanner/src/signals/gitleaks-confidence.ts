/**
 * Gitleaks Confidence Engine
 *
 * Converts raw Gitleaks findings into calibrated risk signals following the
 * Signal Confidence Model Spec (CONFIDENCE_MODEL_SPECS.md).
 *
 * Pipeline:
 *   1. Enrich raw findings (entropy, occurrences, secretsInFile)
 *   2. Run 5 factor modules per finding → weighted confidence score
 *   3. Compute finalScore = severity × confidence × impact per finding
 *   4. Aggregate with log-sum (diminishing returns): risk = Σ log(1 + finalScore)
 *   5. Return { aggregatedRisk, rawCount, enrichedFindings } to scanner.ts
 *
 * The `aggregatedRisk` value flows directly into scoring.ts and is mapped to
 * a penalty via a configurable scale, replacing the old `15 + count * 3` formula.
 */

import { pathContextFactor } from "./factors/path-context.js";
import { entropyFactor, shannonEntropy } from "./factors/entropy.js";
import { uniquenessFactor } from "./factors/uniqueness.js";
import { keywordFactor } from "./factors/keyword-heuristics.js";
import { fileDensityFactor } from "./factors/file-density.js";
import {
  CONFIDENCE_WEIGHTS,
  RULE_IMPACT,
  DEFAULT_IMPACT,
  DEFAULT_SEVERITY,
} from "./config.js";
import type {
  GitleaksFinding,
  ConfidenceResult,
  EnrichedFinding,
  GitleaksConfidenceOutput,
  FactorScores,
} from "./types.js";

// ── Step 1: Enrich ────────────────────────────────────────────────────────────

/**
 * Adds derived fields to each raw finding before confidence scoring:
 * - Shannon entropy (computed from raw secret, then secret is discarded)
 * - occurrences: how many findings share the exact same secret string
 * - secretsInFile: how many findings exist in the same file
 */
function enrichFindings(
  rawFindings: Array<{
    ruleId: string;
    file: string;
    startLine: number;
    endLine: number;
    secret: string | null;
    redactedPreview: string | null;
    description: string | null;
  }>,
): GitleaksFinding[] {
  // Count occurrences of each unique secret value
  const secretCount = new Map<string, number>();
  for (const f of rawFindings) {
    if (f.secret) {
      secretCount.set(f.secret, (secretCount.get(f.secret) ?? 0) + 1);
    }
  }

  // Count findings per file
  const fileCount = new Map<string, number>();
  for (const f of rawFindings) {
    fileCount.set(f.file, (fileCount.get(f.file) ?? 0) + 1);
  }

  return rawFindings.map((f) => ({
    ...f,
    entropy: f.secret ? shannonEntropy(f.secret) : null,
    occurrences: f.secret ? (secretCount.get(f.secret) ?? 1) : 1,
    secretsInFile: fileCount.get(f.file) ?? 1,
  }));
}

// ── Step 2 & 3: Score each finding ───────────────────────────────────────────

function normaliseRuleId(ruleId: string): string {
  return ruleId.toLowerCase().replace(/[_\s]+/g, "-");
}

function computeFindingConfidence(finding: GitleaksFinding): ConfidenceResult {
  const path = pathContextFactor(finding.file);
  const entropyResult = entropyFactor(finding.secret);
  const uniqueness = uniquenessFactor(finding.occurrences);
  const keyword = keywordFactor(finding);
  const density = fileDensityFactor(finding.secretsInFile);

  const factorScores: FactorScores = {
    pathContext: path.score,
    entropy: entropyResult.score,
    uniqueness: uniqueness.score,
    keywordContext: keyword.score,
    fileDensity: density.score,
  };

  // Weighted sum across all factors
  let confidence = Object.entries(factorScores).reduce((acc, [key, score]) => {
    return acc + score * (CONFIDENCE_WEIGHTS[key] ?? 0);
  }, 0);

  const reasons = [
    path.reason,
    entropyResult.reason,
    uniqueness.reason,
    keyword.reason,
    density.reason,
  ].filter(Boolean);

  // Hard override: If the path strongly indicates a fixture AND
  // (it has fixture keywords OR it is highly repeated), cap the maximum
  // confidence to virtually eliminate its impact.
  if (path.score === 0.0 && (keyword.score === 0.0 || uniqueness.score === 0.0)) {
    confidence = Math.min(confidence, 0.01);
    reasons.push("Confidence strictly capped (0.01) due to low-trust path combined with fixture keywords or high repetition.");
  }

  const normalisedRuleId = normaliseRuleId(finding.ruleId);
  const impact = RULE_IMPACT[normalisedRuleId] ?? DEFAULT_IMPACT;
  const severity = DEFAULT_SEVERITY;

  const finalScore = severity * confidence * impact;

  return {
    confidence: Math.min(1.0, Math.max(0.0, confidence)),
    severity,
    impact,
    finalScore: Math.min(1.0, Math.max(0.0, finalScore)),
    reasons,
    factorScores,
  };
}

// ── Step 4 & 5: Aggregate and export ─────────────────────────────────────────

export function computeGitleaksConfidence(
  rawFindings: Array<{
    ruleId: string;
    file: string;
    startLine: number;
    endLine: number;
    secret: string | null;
    redactedPreview: string | null;
    description: string | null;
  }>,
): GitleaksConfidenceOutput {
  if (rawFindings.length === 0) {
    return { rawCount: 0, aggregatedRisk: 0, enrichedFindings: [] };
  }

  const enriched = enrichFindings(rawFindings);

  const enrichedFindings: EnrichedFinding[] = enriched.map((finding) => {
    const confidence = computeFindingConfidence(finding);
    // Strip the raw secret before building the storable finding
    const { secret: _secret, ...safeFields } = finding;
    void _secret; // explicitly discard
    return { ...safeFields, ...confidence };
  });

  // Diminishing-return aggregation across all findings
  // We sum the scores first, then apply log() so that 100 low-confidence findings
  // don't linearly stack up and hit the maximum penalty limit.
  const totalScore = enrichedFindings.reduce((sum, f) => sum + f.finalScore, 0);
  const aggregatedRisk = Math.log(1 + totalScore);

  return {
    rawCount: rawFindings.length,
    aggregatedRisk,
    enrichedFindings,
  };
}
