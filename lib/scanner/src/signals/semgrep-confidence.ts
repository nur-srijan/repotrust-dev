/**
 * Semgrep Signal Confidence Model & Engine
 *
 * Converts raw Semgrep static analysis findings into calibrated risk signals.
 * Follows the Signal Confidence Model philosophy to eliminate false positives,
 * test folders, local utility scripts, redundant secrets scans, and security theater.
 */

import { LOW_CONFIDENCE_PATH_SEGMENTS, HIGH_CONFIDENCE_PATH_SEGMENTS } from "./config.js";

export type SemgrepFinding = {
  checkId: string;
  message: string;
  severity: "error" | "warning" | "info";
  file: string;
  startLine: number;
  endLine: number;
  primaryUrl: string | null;
  codeLines?: string; // Captured matching source lines
  cwe?: string[];     // CWE list associated with the rule
};

export type SemgrepFactorScores = {
  pathContext: number;
  sanitization: number;
  ruleQuality: number;
  executionScope: number;
  repoContext: number;
};

export type SemgrepConfidenceResult = {
  confidence: number;
  severityScore: number;
  impact: number;
  finalScore: number;
  reasons: string[];
  factorScores: SemgrepFactorScores;
};

export type EnrichedSemgrepFinding = SemgrepFinding & SemgrepConfidenceResult;

export type SemgrepConfidenceOutput = {
  rawCount: number;
  calibratedCount: number;
  enrichedFindings: EnrichedSemgrepFinding[];
};

// ── Weights (Must sum to 1.0) ────────────────────────────────────────────────
const SEMGREP_WEIGHTS: Record<keyof SemgrepFactorScores, number> = {
  pathContext: 0.25,
  sanitization: 0.25,
  ruleQuality: 0.25,
  executionScope: 0.15,
  repoContext: 0.10,
};

// ── CWE Impact Maps ──────────────────────────────────────────────────────────
const HIGH_IMPACT_CWES = new Set([
  "cwe-89",  // SQL Injection
  "cwe-78",  // OS Command Injection
  "cwe-94",  // Code Injection / Eval
  "cwe-502", // Deserialization of Untrusted Data
  "cwe-22",  // Path Traversal
  "cwe-611", // XML External Entity (XXE)
  "cwe-352", // CSRF
]);

const MEDIUM_IMPACT_CWES = new Set([
  "cwe-79",  // XSS (high potential for frontend but less runtime backend command risk)
  "cwe-327", // Use of a Broken or Risky Cryptographic Algorithm
  "cwe-200", // Exposure of Sensitive Information to an Unauthorized Actor
  "cwe-330", // Use of Insufficiently Random Values
]);

// ── Factor 1: Path Context ───────────────────────────────────────────────────
function getPathContext(filePath: string): { score: number; reason: string } {
  if (!filePath) {
    return { score: 0.5, reason: "Unknown file path" };
  }

  const segments = filePath
    .toLowerCase()
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);

  // Checks low-confidence directory segments (e.g. tests, fixtures, docs, etc.)
  for (const seg of segments) {
    if (LOW_CONFIDENCE_PATH_SEGMENTS.has(seg)) {
      return {
        score: 0.1,
        reason: `Located in low-trust directory/file context: "${seg}"`,
      };
    }

    // Also check token within the segment (e.g. "foo_test.ts" -> "foo", "test", "ts")
    const tokens = seg.split(/[-_.]/);
    for (const token of tokens) {
      if (LOW_CONFIDENCE_PATH_SEGMENTS.has(token)) {
        return {
          score: 0.1,
          reason: `Path contains low-trust keyword: "${token}"`,
        };
      }
    }
  }

  // Check high-confidence segments (e.g. src, app, lib, controllers, routes)
  for (const seg of segments) {
    if (HIGH_CONFIDENCE_PATH_SEGMENTS.has(seg)) {
      return {
        score: 1.0,
        reason: `Located in core source/execution folder: "${seg}"`,
      };
    }
  }

  return {
    score: 0.5,
    reason: "Neutral path classification",
  };
}

// ── Factor 2: Sanitization / Safe-Wrapper Heuristics ──────────────────────────
function getSanitization(finding: SemgrepFinding): { score: number; reason: string } {
  const code = finding.codeLines ?? "";
  const msg = finding.message ?? "";
  const corpus = `${code} ${msg}`.toLowerCase();

  const matchedKeywords: string[] = [];

  // Check for common escaping/validation wrappers
  const sanitizers = [
    "escape(",
    "sanitize(",
    "validate(",
    "clean(",
    "safe(",
    "check(",
    "encodeuricomponent(",
    "parseint(",
    "number(",
    "filter(",
    "safe_exec(",
    "validated_input",
  ];

  for (const kw of sanitizers) {
    if (corpus.includes(kw)) {
      matchedKeywords.push(kw.replace("(", ""));
    }
  }

  // Check for standard SQL parameterization placeholders
  const sqlPlaceholders = ["?", "$1", ":id", ":name", "prepare(", "bind("];
  const isSQLFinding = finding.checkId.toLowerCase().includes("sql") || msg.toLowerCase().includes("sql");
  if (isSQLFinding) {
    for (const p of sqlPlaceholders) {
      if (corpus.includes(p)) {
        matchedKeywords.push(`SQL parameter: "${p}"`);
      }
    }
  }

  if (matchedKeywords.length > 0) {
    return {
      score: 0.05,
      reason: `Sanitization or parameterized wrapper indicator(s) found: ${matchedKeywords.slice(0, 3).join(", ")}`,
    };
  }

  return {
    score: 1.0,
    reason: "No obvious sanitization/parameterization pattern detected in code or description",
  };
}

// ── Factor 3: Rule Quality & Overlapping Secrets ─────────────────────────────
function getRuleQuality(finding: SemgrepFinding): { score: number; reason: string } {
  const ruleId = finding.checkId.toLowerCase();

  // Category 1: Redundant Secret/Credential Rule (covered with high precision by Gitleaks)
  const secretsKeywords = [
    "secret",
    "key",
    "password",
    "jwt",
    "token",
    "credential",
    "private-key",
    "auth-token",
    "aws-access",
  ];
  if (secretsKeywords.some((kw) => ruleId.includes(kw))) {
    return {
      score: 0.0,
      reason: "Redundant credential/secret detection rule (covered in Gitleaks confidence engine)",
    };
  }

  // Category 2: Audit/Security Theater Rule (recall-optimized, noisy audit warnings)
  const auditKeywords = [
    ".audit.",
    ".dangerous.",
    ".triage.",
    ".detect.",
    ".smell.",
    ".low.",
    ".info.",
    "audit-",
    "dangerous-",
  ];
  if (auditKeywords.some((kw) => ruleId.includes(kw)) || finding.severity === "info") {
    return {
      score: 0.3,
      reason: "Audit/security theater rule detected (high recall, low precision)",
    };
  }

  // Category 3: High Precision Rules
  const highPrecisionKeywords = [
    "injection",
    "deserialization",
    "xss",
    "rce",
    "sqli",
    "vuln",
    "cve",
    "command-injection",
    "path-traversal",
  ];
  if (highPrecisionKeywords.some((kw) => ruleId.includes(kw))) {
    return {
      score: 1.0,
      reason: "High-precision security/vulnerability rule",
    };
  }

  return {
    score: 0.7,
    reason: "Standard static analysis rule",
  };
}

// ── Factor 4: Execution Context ──────────────────────────────────────────────
function getExecutionContext(filePath: string): { score: number; reason: string } {
  if (!filePath) {
    return { score: 0.7, reason: "Neutral execution scope" };
  }

  const filePathLower = filePath.toLowerCase().replace(/\\/g, "/");

  // Local build scripting/config files
  const toolingKeywords = [
    "webpack.config",
    "gulpfile",
    "setup.",
    "config.",
    "vite.config",
    "rollup.config",
    "scripts/",
    "tools/",
    "utils/",
    "build/",
    "tasks/",
    "pipeline/",
    ".github/",
  ];

  if (toolingKeywords.some((kw) => filePathLower.includes(kw))) {
    return {
      score: 0.2,
      reason: "Located in local tooling, build, setup, or config script context (non-production runtime API)",
    };
  }

  // High-risk execution surfaces (core servers/APIs)
  const runtimeKeywords = [
    "controllers/",
    "routes/",
    "api/",
    "handlers/",
    "server/",
    "middleware/",
  ];

  if (runtimeKeywords.some((kw) => filePathLower.includes(kw))) {
    return {
      score: 1.0,
      reason: "Core runtime execution surface (API, route, or controller handler)",
    };
  }

  return {
    score: 0.7,
    reason: "Standard codebase execution scope",
  };
}

// ── Factor 5: Code Intent & Repo Context ─────────────────────────────────────
function getRepoContext(repoFullName: string): { score: number; reason: string } {
  if (!repoFullName) {
    return { score: 1.0, reason: "Standard repository context" };
  }

  const nameLower = repoFullName.toLowerCase();
  const labKeywords = [
    "vulnerable",
    "exploit",
    "playground",
    "malware",
    "ctf",
    "tutorial",
    "benchmark",
    "lab",
    "training",
    "learn",
    "sandbox",
    "demo",
    "test-",
  ];

  if (labKeywords.some((kw) => nameLower.includes(kw))) {
    return {
      score: 0.1,
      reason: "Repository name contains educational, sandbox, lab, or vulnerability demo indicator",
    };
  }

  return {
    score: 1.0,
    reason: "Standard repository context",
  };
}

// ── Step 2 & 3: Score each finding ───────────────────────────────────────────
function computeFindingConfidence(
  finding: SemgrepFinding,
  repoFullName: string,
): SemgrepConfidenceResult {
  const path = getPathContext(finding.file);
  const sanitization = getSanitization(finding);
  const ruleQuality = getRuleQuality(finding);
  const executionScope = getExecutionContext(finding.file);
  const repoContext = getRepoContext(repoFullName);

  const factorScores: SemgrepFactorScores = {
    pathContext: path.score,
    sanitization: sanitization.score,
    ruleQuality: ruleQuality.score,
    executionScope: executionScope.score,
    repoContext: repoContext.score,
  };

  // Weighted sum across all factors
  let confidence = Object.entries(factorScores).reduce((acc, [key, score]) => {
    return acc + score * (SEMGREP_WEIGHTS[key as keyof SemgrepFactorScores] ?? 0);
  }, 0);

  const reasons = [
    path.reason,
    sanitization.reason,
    ruleQuality.reason,
    executionScope.reason,
    repoContext.reason,
  ].filter(Boolean);

  // Hard Capping overrides:
  // If the path strongly indicates test/fixture AND sanitization or low rule quality matches, strictly cap.
  if (path.score === 0.1 && (sanitization.score <= 0.1 || ruleQuality.score <= 0.3)) {
    confidence = Math.min(confidence, 0.01);
    reasons.push("Confidence strictly capped (0.01) due to low-trust path combined with code validation or noisy audit rule.");
  }

  // If Gitleaks-redundant rule is detected, cap to 0
  if (ruleQuality.score === 0.0) {
    confidence = 0.0;
    reasons.push("Confidence fully discounted (0.0) due to redundant hardcoded secrets check already handled by Gitleaks.");
  }

  // severityWeight
  let severityScore = 0.6; // warning
  if (finding.severity === "error") severityScore = 1.0;
  else if (finding.severity === "info") severityScore = 0.2;

  // impact
  let impact = 0.6; // default security smell
  const cwes = finding.cwe ?? [];
  for (const cweRaw of cwes) {
    const cwe = cweRaw.toLowerCase().trim();
    if (HIGH_IMPACT_CWES.has(cwe)) {
      impact = 1.0;
      break;
    } else if (MEDIUM_IMPACT_CWES.has(cwe)) {
      impact = 0.8;
    }
  }

  const finalScore = severityScore * confidence * impact;

  return {
    confidence: Math.min(1.0, Math.max(0.0, confidence)),
    severityScore,
    impact,
    finalScore: Math.min(1.0, Math.max(0.0, finalScore)),
    reasons,
    factorScores,
  };
}

// ── Aggregation & Export ─────────────────────────────────────────────────────
export function computeSemgrepConfidence(
  rawFindings: SemgrepFinding[],
  repoFullName: string,
): SemgrepConfidenceOutput {
  if (rawFindings.length === 0) {
    return { rawCount: 0, calibratedCount: 0, enrichedFindings: [] };
  }

  const enrichedFindings: EnrichedSemgrepFinding[] = rawFindings.map((finding) => {
    const confidence = computeFindingConfidence(finding, repoFullName);
    return { ...finding, ...confidence };
  });

  // Calculate calibrated staticIssues count as the sum of finalScores.
  // Each high-confidence finding contributes near 1.0, and low-confidence ones contribute near 0.0.
  const totalScore = enrichedFindings.reduce((sum, f) => sum + f.finalScore, 0);
  const calibratedCount = Math.ceil(totalScore);

  return {
    rawCount: rawFindings.length,
    calibratedCount,
    enrichedFindings,
  };
}
