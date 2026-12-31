import type { EnrichedFinding } from "./types";
import { GITLEAKS_MAX_PENALTY, GITLEAKS_RISK_SCALE } from "./config.js";
import type { EnrichedSemgrepFinding } from "./semgrep-confidence.js";

export function generateUnifiedMarkdownReport(
  repoFullName: string,
  // Gitleaks secrets scanning details
  secretsRawCount: number,
  secretsRisk: number,
  secretsPenalty: number,
  secretsFindings: EnrichedFinding[],
  // Semgrep static analysis details
  semgrepRawCount: number,
  semgrepCalibratedCount: number,
  semgrepPenalty: number,
  semgrepFindings: EnrichedSemgrepFinding[],
): string {
  const gitleaksTotalScore = secretsFindings.reduce((sum, f) => sum + f.finalScore, 0);
  const semgrepTotalScore = semgrepFindings.reduce((sum, f) => sum + f.finalScore, 0);

  let md = `# RepoTrust Scan Confidence Debug Report\n\n`;
  md += `**Repository**: \`${repoFullName}\`\n\n`;

  md += `## Overview & Penalties\n`;
  md += `| Category | Raw Findings | Confidence Mapped Metric | Penalty Applied | Max Possible Penalty |\n`;
  md += `| --- | :---: | :---: | :---: | :---: |\n`;
  md += `| **Gitleaks Secrets** | ${secretsRawCount} | ${secretsRisk.toFixed(3)} (Risk Score) | ${secretsPenalty.toFixed(1)} | ${GITLEAKS_MAX_PENALTY} |\n`;
  md += `| **Semgrep Static Analysis** | ${semgrepRawCount} | ${semgrepCalibratedCount} (Calibrated Count) | ${semgrepPenalty.toFixed(1)} | 25.0 |\n\n`;

  md += `---\n\n`;

  // ── PART 1: GITLEAKS SECRETS SCAN ──────────────────────────────────────────
  md += `## Part 1: Gitleaks Secrets Scan\n\n`;
  md += `* **Raw Gitleaks Findings**: ${secretsRawCount}\n`;
  md += `* **Sum of Secrets Final Scores (Σ finalScore)**: ${gitleaksTotalScore.toFixed(3)}\n`;
  md += `* **Aggregated Secrets Risk Score**: ${secretsRisk.toFixed(3)}\n`;
  md += `* **Secrets Penalty**: ${secretsPenalty.toFixed(1)} / ${GITLEAKS_MAX_PENALTY}\n\n`;

  if (secretsFindings.length === 0) {
    md += `*No secrets findings detected in the repository.*\n\n`;
  } else {
    md += `### Secrets Findings Breakdown\n\n`;
    secretsFindings.forEach((finding, idx) => {
      md += `#### Secret Finding ${idx + 1}\n`;
      md += `- **File**: \`${finding.file}\` (Lines: ${finding.startLine}-${finding.endLine})\n`;
      md += `- **Rule ID**: \`${finding.ruleId}\`\n`;
      md += `- **Redacted Preview**: \`${finding.redactedPreview}\`\n\n`;

      md += `##### Secrets Factor Scores:\n`;
      if (finding.factorScores) {
        md += `- **Path Context**: ${finding.factorScores.pathContext?.toFixed(2) ?? "N/A"}\n`;
        md += `- **Entropy**: ${finding.factorScores.entropy?.toFixed(2) ?? "N/A"}\n`;
        md += `- **Uniqueness**: ${finding.factorScores.uniqueness?.toFixed(2) ?? "N/A"}\n`;
        md += `- **Keyword Heuristics**: ${finding.factorScores.keywordContext?.toFixed(2) ?? "N/A"}\n`;
        md += `- **File Density**: ${finding.factorScores.fileDensity?.toFixed(2) ?? "N/A"}\n`;
      }

      md += `\n**Confidence Rationale**:\n`;
      finding.reasons.forEach((r: string) => {
        md += `- ${r}\n`;
      });

      md += `\n**Scoring Calibration**:\n`;
      md += `- **Confidence**: ${finding.confidence.toFixed(3)}\n`;
      md += `- **Severity**: ${finding.severity.toFixed(2)} | **Impact**: ${finding.impact.toFixed(2)}\n`;
      md += `- **Final Secret Score**: ${finding.finalScore.toFixed(3)}\n\n`;
      md += `---\n\n`;
    });
  }

  // ── PART 2: SEMGREP STATIC ANALYSIS SCAN ──────────────────────────────────
  md += `## Part 2: Semgrep Static Analysis Scan\n\n`;
  md += `* **Raw Semgrep Findings**: ${semgrepRawCount}\n`;
  md += `* **Sum of Semgrep Final Scores (Σ finalScore)**: ${semgrepTotalScore.toFixed(3)}\n`;
  md += `* **Confidence-Calibrated Static Issues Count**: ${semgrepCalibratedCount}\n`;
  md += `* **Static Analysis Penalty**: ${semgrepPenalty.toFixed(1)} / 25.0\n\n`;

  if (semgrepFindings.length === 0) {
    md += `*No static analysis findings detected in the repository.*\n\n`;
  } else {
    md += `### Static Analysis Findings Breakdown\n\n`;
    semgrepFindings.forEach((finding, idx) => {
      md += `#### Semgrep Finding ${idx + 1}\n`;
      md += `- **File**: \`${finding.file}\` (Lines: ${finding.startLine}-${finding.endLine})\n`;
      md += `- **Rule ID**: \`${finding.checkId}\`\n`;
      md += `- **Severity**: \`${finding.severity}\`\n`;
      if (finding.primaryUrl) {
        md += `- **Advisory / Rule Link**: [${finding.checkId}](${finding.primaryUrl})\n`;
      }
      if (finding.cwe && finding.cwe.length > 0) {
        md += `- **CWE Mappings**: ${finding.cwe.map((c) => `\`${c}\``).join(", ")}\n`;
      }
      md += `\n`;

      if (finding.codeLines) {
        md += `##### Matching Code Lines:\n`;
        md += `\`\`\`${getLanguageFromExtension(finding.file)}\n`;
        md += `${finding.codeLines.trim()}\n`;
        md += `\`\`\`\n\n`;
      }

      md += `##### Semgrep Factor Scores:\n`;
      if (finding.factorScores) {
        md += `- **Path Context (Weight: 25%)**: ${finding.factorScores.pathContext?.toFixed(2) ?? "N/A"}\n`;
        md += `- **Sanitization / Safe Wrapper (Weight: 25%)**: ${finding.factorScores.sanitization?.toFixed(2) ?? "N/A"}\n`;
        md += `- **Rule Quality (Weight: 25%)**: ${finding.factorScores.ruleQuality?.toFixed(2) ?? "N/A"}\n`;
        md += `- **Execution Scope (Weight: 15%)**: ${finding.factorScores.executionScope?.toFixed(2) ?? "N/A"}\n`;
        md += `- **Repo Context (Weight: 10%)**: ${finding.factorScores.repoContext?.toFixed(2) ?? "N/A"}\n`;
      }

      md += `\n**Confidence Rationale**:\n`;
      finding.reasons.forEach((r: string) => {
        md += `- ${r}\n`;
      });

      md += `\n**Scoring Calibration**:\n`;
      md += `- **Confidence**: ${finding.confidence.toFixed(3)}\n`;
      md += `- **Severity**: \`${finding.severity}\` (Score: ${finding.severityScore.toFixed(2)}) | **Impact**: ${finding.impact.toFixed(2)}\n`;
      md += `- **Final Finding Score**: ${finding.finalScore.toFixed(3)}\n\n`;
      md += `---\n\n`;
    });
  }

  return md;
}

// Thin backward compatibility layer if any other module tries to use this.
export function generateMarkdownReport(
  repoFullName: string,
  rawFindingsCount: number,
  aggregatedRisk: number,
  finalPenalty: number,
  findings: EnrichedFinding[],
): string {
  return generateUnifiedMarkdownReport(
    repoFullName,
    rawFindingsCount,
    aggregatedRisk,
    finalPenalty,
    findings,
    0,
    0,
    0,
    [],
  );
}

function getLanguageFromExtension(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "js":
    case "jsx":
      return "javascript";
    case "ts":
    case "tsx":
      return "typescript";
    case "py":
      return "python";
    case "go":
      return "go";
    case "rb":
      return "ruby";
    case "java":
      return "java";
    case "rs":
      return "rust";
    case "c":
    case "h":
    case "cpp":
    case "hpp":
      return "cpp";
    case "yml":
    case "yaml":
      return "yaml";
    default:
      return "";
  }
}
