import type { ScanSignals, ScoreFactor, RiskLevel } from "@workspace/api-zod";
import {
  GITLEAKS_MAX_PENALTY,
  GITLEAKS_RISK_SCALE,
} from "./signals/config.js";

type Signals = {
  criticalVulns: number;
  highVulns: number;
  mediumVulns: number;
  lowVulns: number;
  /** Raw Gitleaks count — used for display only */
  secretsFound: number;
  /**
   * Log-sum aggregated risk from the Gitleaks confidence engine.
   * Drives the secrets penalty in scoring; replaces the old `15 + count * 3` formula.
   * For repos scanned without Gitleaks (heuristic fallback) this is a proxy estimate.
   */
  gitleaksRisk: number;
  staticIssues: number;
  outdatedDependenciesRatio: number;
  busFactor: number;
  contributorCount: number;
  commitCount: number;
  lastCommitDays: number;
  ciPresent: boolean;
  hasReadme: boolean;
  hasLicense: boolean;
  primaryLanguage: string | null;
  repoSizeKb: number;
  stars: number;
  forks: number;
  openIssues: number;
};

export type ScoringResult = {
  score: number;
  riskLevel: RiskLevel;
  factors: ScoreFactor[];
  summary: string;
};

const clamp = (n: number, min = 0, max = 100) =>
  Math.max(min, Math.min(max, n));

export function riskLevelFromScore(score: number): RiskLevel {
  if (score >= 80) return "low";
  if (score >= 60) return "medium";
  if (score >= 35) return "high";
  return "critical";
}

export function computeScore(signals: Signals): ScoringResult {
  const factors: ScoreFactor[] = [];

  // Critical vulnerabilities — most heavily penalized
  if (signals.criticalVulns > 0) {
    const impact = Math.min(40, signals.criticalVulns * 12);
    factors.push({
      key: "critical_vulns",
      label: "Critical vulnerabilities",
      impact,
      severity: "critical",
      explanation: `${signals.criticalVulns} critical-severity dependency vulnerabilities were detected. These are the highest-risk issues — exploitable in production and demanding immediate remediation.`,
      value: String(signals.criticalVulns),
    });
  }

  // High vulnerabilities
  if (signals.highVulns > 0) {
    const impact = Math.min(25, signals.highVulns * 4);
    factors.push({
      key: "high_vulns",
      label: "High-severity vulnerabilities",
      impact,
      severity: "high",
      explanation: `${signals.highVulns} high-severity issues found. These typically require attention soon, especially if they affect runtime dependencies.`,
      value: String(signals.highVulns),
    });
  }

  // Medium vulnerabilities — light penalty
  if (signals.mediumVulns > 5) {
    const impact = Math.min(8, Math.floor(signals.mediumVulns / 4));
    factors.push({
      key: "medium_vulns",
      label: "Medium-severity vulnerabilities",
      impact,
      severity: "medium",
      explanation: `${signals.mediumVulns} medium-severity issues across dependencies. Individually low risk, but high counts indicate poor dependency hygiene.`,
      value: String(signals.mediumVulns),
    });
  }

  // ── Secrets — confidence-weighted risk penalty ──────────────────────────
  // `gitleaksRisk` is the Σ log(1 + finalScore) aggregate from the Gitleaks
  // confidence engine. It already accounts for test fixtures, entropy,
  // repetition, and keyword indicators, so we map it to a penalty with a
  // simple sigmoid-like clamp: penalty = min(MAX, risk / SCALE * MAX).
  if (signals.gitleaksRisk > 0) {
    const rawPenalty =
      (signals.gitleaksRisk / GITLEAKS_RISK_SCALE) * GITLEAKS_MAX_PENALTY;
    const impact = Math.min(GITLEAKS_MAX_PENALTY, Math.round(rawPenalty));

    // Build a human-readable label based on the effective risk level
    const riskRatio = signals.gitleaksRisk / GITLEAKS_RISK_SCALE;
    const severityLabel: ScoreFactor["severity"] =
      riskRatio >= 0.75
        ? "critical"
        : riskRatio >= 0.4
          ? "high"
          : riskRatio >= 0.15
            ? "medium"
            : "low";

    const displayCount = signals.secretsFound;
    factors.push({
      key: "secrets_found",
      label: "Secrets detected in repo",
      impact,
      severity: severityLabel,
      explanation:
        displayCount === 0
          ? `Potential secret(s) detected via heuristic analysis. Confidence-weighted risk score: ${signals.gitleaksRisk.toFixed(2)}.`
          : `${displayCount} raw finding(s) from Gitleaks, reduced to a confidence-weighted risk of ${signals.gitleaksRisk.toFixed(2)} after accounting for test fixtures, entropy, and repetition. Even if rotated, this signals weak secret hygiene.`,
      value: String(displayCount),
    });
  }

  // Static analysis findings
  if (signals.staticIssues > 0) {
    const impact = Math.min(25, Math.ceil(signals.staticIssues / 2));
    factors.push({
      key: "static_issues",
      label: "Static analysis findings",
      impact,
      severity: signals.staticIssues > 40 ? "critical" : signals.staticIssues > 20 ? "high" : "medium",
      explanation: `${signals.staticIssues} pattern matches from static code analysis. Includes security smells, anti-patterns, and code-quality flags.`,
      value: String(signals.staticIssues),
    });
  }

  // CI/CD presence
  if (!signals.ciPresent) {
    factors.push({
      key: "no_ci",
      label: "No CI/CD configured",
      impact: 10,
      severity: "medium",
      explanation:
        "No continuous integration configuration was found (GitHub Actions, CircleCI, Travis, etc.). Repos without CI are far more likely to ship regressions.",
      value: "missing",
    });
  }

  // Bus factor
  if (signals.busFactor <= 1 && signals.commitCount > 5) {
    factors.push({
      key: "bus_factor",
      label: "Bus factor of 1",
      impact: 15,
      severity: "high",
      explanation:
        "A single contributor accounts for the vast majority of recent commits. If they walk away, the project effectively dies — major sustainability risk.",
      value: "1 maintainer",
    });
  } else if (signals.busFactor <= 2 && signals.commitCount > 5) {
    factors.push({
      key: "bus_factor_low",
      label: "Low bus factor",
      impact: 6,
      severity: "medium",
      explanation:
        "Only a small number of contributors do meaningful work here. Limited resilience if any of them leave.",
      value: `${signals.busFactor} maintainers`,
    });
  }

  // Last commit recency
  if (signals.lastCommitDays > 365) {
    factors.push({
      key: "stale_repo",
      label: "Repository is stale",
      impact: 18,
      severity: "high",
      explanation: `Last commit was ${signals.lastCommitDays} days ago — this codebase is effectively unmaintained. Vulnerabilities and incompatibilities will accumulate.`,
      value: `${signals.lastCommitDays} days`,
    });
  } else if (signals.lastCommitDays > 180) {
    factors.push({
      key: "inactive_repo",
      label: "Inactive recently",
      impact: 10,
      severity: "medium",
      explanation: `Last commit was ${signals.lastCommitDays} days ago. Low recent activity is a yellow flag — expect slow response on issues and PRs.`,
      value: `${signals.lastCommitDays} days`,
    });
  } else if (signals.lastCommitDays > 90) {
    factors.push({
      key: "slowing_repo",
      label: "Slowing down",
      impact: 4,
      severity: "low",
      explanation: `Last commit was ${signals.lastCommitDays} days ago. Not abandoned, but momentum has cooled.`,
      value: `${signals.lastCommitDays} days`,
    });
  }

  // Outdated deps
  if (signals.outdatedDependenciesRatio > 0.5) {
    factors.push({
      key: "outdated_deps",
      label: "Outdated dependencies",
      impact: 10,
      severity: "high",
      explanation: `Over half of declared dependencies appear out of date. Heavy upgrade burden ahead, plus more chances of unpatched CVEs.`,
      value: `${Math.round(signals.outdatedDependenciesRatio * 100)}%`,
    });
  } else if (signals.outdatedDependenciesRatio > 0.3) {
    factors.push({
      key: "outdated_deps_some",
      label: "Some outdated dependencies",
      impact: 5,
      severity: "medium",
      explanation: `About ${Math.round(signals.outdatedDependenciesRatio * 100)}% of dependencies are out of date. Manageable but worth a sweep.`,
      value: `${Math.round(signals.outdatedDependenciesRatio * 100)}%`,
    });
  }

  // No license
  if (!signals.hasLicense) {
    factors.push({
      key: "no_license",
      label: "No license declared",
      impact: 6,
      severity: "medium",
      explanation:
        "No LICENSE file was found. Without an explicit license, the code is technically all-rights-reserved — risky to depend on commercially.",
      value: "missing",
    });
  }

  // No README
  if (!signals.hasReadme) {
    factors.push({
      key: "no_readme",
      label: "No README",
      impact: 3,
      severity: "low",
      explanation:
        "No README file was found. Onboarding will be painful, and it suggests low overall project polish.",
      value: "missing",
    });
  }

  // Small contributor count
  if (signals.contributorCount > 0 && signals.contributorCount < 3) {
    factors.push({
      key: "few_contributors",
      label: "Very few contributors",
      impact: 4,
      severity: "low",
      explanation: `Only ${signals.contributorCount} contributor(s) total. Small projects can still be excellent, but reduced second-set-of-eyes review.`,
      value: String(signals.contributorCount),
    });
  }

  // Sort by impact descending so the top-of-page list reads worst-first
  factors.sort((a, b) => b.impact - a.impact);

  const totalDeduction = factors.reduce((sum, f) => sum + f.impact, 0);
  const score = clamp(100 - totalDeduction);
  const riskLevel = riskLevelFromScore(score);

  let summary: string;
  if (riskLevel === "low") {
    summary = `Trust score of ${score}. This repository looks healthy — well-maintained, low vulnerability exposure, and active development. Reasonable to depend on.`;
  } else if (riskLevel === "medium") {
    summary = `Trust score of ${score}. Mixed signals: this repo is functional but has rough edges worth reviewing before adopting it in critical paths.`;
  } else if (riskLevel === "high") {
    summary = `Trust score of ${score}. Several risk signals stack up here. Treat with caution — review the breakdown before depending on this project.`;
  } else {
    summary = `Trust score of ${score}. Significant risk signals detected. This repo carries serious sustainability or security concerns; avoid without thorough review.`;
  }

  return { score, riskLevel, factors, summary };
}

export type { Signals as ScanSignalsInternal };
export type { ScanSignals };
