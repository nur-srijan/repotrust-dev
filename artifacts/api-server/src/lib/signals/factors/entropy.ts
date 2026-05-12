/**
 * Confidence Factor: Entropy
 *
 * Calculates the Shannon entropy of the secret string and maps it to a
 * confidence score. Real credentials are typically high-entropy random
 * strings; placeholder values like "example" or "changeme" are low-entropy.
 *
 * Returns a score in [0.0, 1.0].
 */

import {
  ENTROPY_HIGH_THRESHOLD,
  ENTROPY_LOW_THRESHOLD,
} from "../config.js";

/**
 * Computes Shannon entropy (bits per character) for a string.
 * H = -Σ p(c) * log2(p(c)) across all unique characters.
 */
export function shannonEntropy(s: string): number {
  if (!s || s.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of s) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = s.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function entropyFactor(secret: string | null): {
  score: number;
  entropy: number | null;
  reason: string;
} {
  if (secret === null || secret.length === 0) {
    // Gitleaks redacted the secret — we can't compute entropy. Use a moderate
    // default that does not strongly reward or penalise.
    return {
      score: 0.5,
      entropy: null,
      reason: "Secret value unavailable for entropy analysis",
    };
  }

  const entropy = shannonEntropy(secret);

  if (entropy >= ENTROPY_HIGH_THRESHOLD) {
    return {
      score: 1.0,
      entropy,
      reason: `High entropy (${entropy.toFixed(2)} bits) — consistent with a real credential`,
    };
  }

  if (entropy < ENTROPY_LOW_THRESHOLD) {
    return {
      score: 0.1,
      entropy,
      reason: `Low entropy (${entropy.toFixed(2)} bits) — likely a placeholder value`,
    };
  }

  // Linear interpolation between LOW and HIGH thresholds → [0.1, 1.0]
  const range = ENTROPY_HIGH_THRESHOLD - ENTROPY_LOW_THRESHOLD;
  const score = 0.1 + ((entropy - ENTROPY_LOW_THRESHOLD) / range) * 0.9;

  return {
    score: Math.min(1.0, Math.max(0.1, score)),
    entropy,
    reason: `Medium entropy (${entropy.toFixed(2)} bits) — ambiguous`,
  };
}
