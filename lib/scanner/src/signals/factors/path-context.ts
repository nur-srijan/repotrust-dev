/**
 * Confidence Factor: Path Context
 *
 * Evaluates the likelihood that a finding is real based on where in the repo
 * the file lives. Test fixtures, examples, and docs get a heavy discount;
 * production source directories get a boost.
 *
 * Returns a score in [0.0, 1.0].
 */

import {
  LOW_CONFIDENCE_PATH_SEGMENTS,
  HIGH_CONFIDENCE_PATH_SEGMENTS,
  PATH_LOW_SCORE,
  PATH_HIGH_SCORE,
  PATH_NEUTRAL_SCORE,
} from "../config.js";

export function pathContextFactor(filePath: string): {
  score: number;
  reason: string;
} {
  if (!filePath) {
    return { score: PATH_NEUTRAL_SCORE, reason: "Unknown file path" };
  }

  const segments = filePath
    .toLowerCase()
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);

  // Check every segment — a single low-confidence segment anywhere in the
  // path (e.g. src/tests/fixtures/...) is enough to trigger the discount.
  for (const seg of segments) {
    if (LOW_CONFIDENCE_PATH_SEGMENTS.has(seg)) {
      return {
        score: PATH_LOW_SCORE,
        reason: `Located in low-trust path segment: "${seg}"`,
      };
    }
    // Also check tokens within the segment (e.g. "foo_test.rs" -> "foo", "test", "rs")
    const tokens = seg.split(/[-_.]/);
    for (const token of tokens) {
      if (LOW_CONFIDENCE_PATH_SEGMENTS.has(token)) {
        return {
          score: PATH_LOW_SCORE,
          reason: `Path contains low-trust keyword: "${token}"`,
        };
      }
    }
  }

  // High-confidence match on the first meaningful segment
  for (const seg of segments) {
    if (HIGH_CONFIDENCE_PATH_SEGMENTS.has(seg)) {
      return {
        score: PATH_HIGH_SCORE,
        reason: `Located in high-trust path segment: "${seg}"`,
      };
    }
  }

  return {
    score: PATH_NEUTRAL_SCORE,
    reason: "Path has no strong classification signal",
  };
}
