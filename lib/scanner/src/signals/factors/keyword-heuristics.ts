/**
 * Confidence Factor: Keyword Heuristics
 *
 * Scans available text fields (file path, description, redacted preview,
 * rule ID) for keywords that commonly indicate the finding is a placeholder,
 * example, or test credential.
 *
 * Returns a score in [0.0, 1.0].
 */

import {
  KEYWORD_INDICATORS,
  KEYWORD_FOUND_SCORE,
  KEYWORD_CLEAN_SCORE,
} from "../config.js";

type KeywordInput = {
  file: string;
  description: string | null;
  redactedPreview: string | null;
  ruleId: string;
  secret?: string | null;
};

export function keywordFactor(finding: KeywordInput): {
  score: number;
  reason: string;
} {
  // Concatenate all inspectable text fields into a single lowercased corpus
  const corpus = [
    finding.file,
    finding.description ?? "",
    finding.redactedPreview ?? "",
    finding.ruleId,
  ]
    .join(" ")
    .toLowerCase();

  const matched: string[] = [];
  for (const keyword of KEYWORD_INDICATORS) {
    // Use word-boundary-ish check: keyword must be a standalone token
    // (preceded/followed by non-alphanumeric or start/end of string)
    const re = new RegExp(`(?<![a-z0-9])${keyword}(?![a-z0-9])`, "i");
    if (re.test(corpus)) {
      matched.push(keyword);
    }
  }

  // Explicit check for trailing dots or common placeholder strings inside the secret
  if (finding.secret) {
    if (finding.secret.includes("...")) {
      matched.push("...");
    }
    const secretLower = finding.secret.toLowerCase();
    if (
      secretLower.includes("your_api_key") ||
      secretLower.includes("your_token") ||
      secretLower.includes("your_secret")
    ) {
      matched.push("placeholder_secret");
    }
  }

  if (matched.length > 0) {
    return {
      score: KEYWORD_FOUND_SCORE,
      reason: `Keyword indicator(s) found: ${matched.slice(0, 3).join(", ")}`,
    };
  }

  return {
    score: KEYWORD_CLEAN_SCORE,
    reason: "No placeholder keyword indicators detected",
  };
}
