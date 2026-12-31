/**
 * Confidence Factor: Uniqueness
 *
 * Repeated identical secrets across a repo are a strong signal of
 * copy-pasted example/fixture content. A genuinely-leaked credential
 * typically appears once (or very few times).
 *
 * Returns a score in [0.0, 1.0].
 */

import { UNIQUENESS_SCORES } from "../config.js";

export function uniquenessFactor(occurrences: number): {
  score: number;
  reason: string;
} {
  for (const { maxOccurrences, score } of UNIQUENESS_SCORES) {
    if (occurrences <= maxOccurrences) {
      if (occurrences <= 1) {
        return { score, reason: "Appears exactly once — unique finding" };
      }
      if (occurrences <= 5) {
        return {
          score,
          reason: `Repeated ${occurrences}× — possible boilerplate`,
        };
      }
      return {
        score,
        reason: `Repeated ${occurrences}× — highly likely fixture/example content`,
      };
    }
  }
  // Fallback (should not be reached due to Infinity sentinel)
  return { score: 0.1, reason: `Repeated ${occurrences}× (high repetition)` };
}
