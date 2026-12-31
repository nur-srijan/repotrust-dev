/**
 * Confidence Factor: File Density
 *
 * A file with an unusually large number of findings is almost certainly a
 * test fixture or corpus dump, not a production source file. Findings from
 * such files receive a bulk discount via a stepped score lookup.
 *
 * Returns a score in [0.0, 1.0].
 */

import { FILE_DENSITY_SCORES } from "../config.js";

export function fileDensityFactor(secretsInFile: number): {
  score: number;
  reason: string;
} {
  for (const { maxFindings, score } of FILE_DENSITY_SCORES) {
    if (secretsInFile <= maxFindings) {
      if (secretsInFile <= 1) {
        return { score, reason: "Only finding in this file" };
      }
      if (secretsInFile <= 5) {
        return {
          score,
          reason: `${secretsInFile} findings in this file — slightly elevated density`,
        };
      }
      if (secretsInFile <= 10) {
        return {
          score,
          reason: `${secretsInFile} findings in this file — elevated density`,
        };
      }
      if (secretsInFile <= 20) {
        return {
          score,
          reason: `${secretsInFile} findings in this file — likely fixture content`,
        };
      }
      return {
        score,
        reason: `${secretsInFile} findings in this file — bulk discount applied (probable test corpus)`,
      };
    }
  }
  return {
    score: 0.1,
    reason: `${secretsInFile} findings in this file (extreme density)`,
  };
}
