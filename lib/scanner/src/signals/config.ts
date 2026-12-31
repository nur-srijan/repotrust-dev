/**
 * Gitleaks Confidence Model — Configuration
 *
 * All weights, thresholds, and impact maps are defined here so they can be
 * tuned without touching factor logic. In a future iteration these could be
 * loaded from a JSON/YAML config file at startup.
 */

// ── Factor weights ────────────────────────────────────────────────────────────
// Must sum to 1.0. Adjust to change which factors dominate confidence.

export const CONFIDENCE_WEIGHTS: Record<string, number> = {
  pathContext: 0.30,
  entropy: 0.25,
  uniqueness: 0.20,
  keywordContext: 0.15,
  fileDensity: 0.10,
};

// ── Path classification ───────────────────────────────────────────────────────
// Matched against each path segment (case-insensitive).

export const LOW_CONFIDENCE_PATH_SEGMENTS = new Set([
  "test",
  "tests",
  "__tests__",
  "spec",
  "specs",
  "fixture",
  "fixtures",
  "example",
  "examples",
  "docs",
  "doc",
  "mock",
  "mocks",
  "stub",
  "stubs",
  "sample",
  "samples",
  "sandbox",
  "demo",
  "demos",
  "testdata",
  "testcases",
  "bundled",
  "mcp",
  "skill",
  "skills",
  "md",
  "mdx",
  "txt",
  "csv",
]);

export const HIGH_CONFIDENCE_PATH_SEGMENTS = new Set([
  "src",
  "app",
  "lib",
  "server",
  "api",
  "backend",
  "service",
  "services",
  "config",
  "configs",
  "infra",
  "infrastructure",
  "deploy",
  "deployment",
]);

/** Score multiplier when a path matches a low-confidence segment */
export const PATH_LOW_SCORE = 0.0;
/** Score multiplier when a path matches a high-confidence segment */
export const PATH_HIGH_SCORE = 1.0;
/** Score when the path has no classification signal */
export const PATH_NEUTRAL_SCORE = 0.5;

// ── Entropy thresholds ────────────────────────────────────────────────────────

export const ENTROPY_HIGH_THRESHOLD = 4.5; // → score 1.0
export const ENTROPY_LOW_THRESHOLD = 3.0; // → score 0.0
// Between 3.0 and 4.5 → linearly interpolated to [0.0, 1.0]

// ── Uniqueness (occurrence count) ─────────────────────────────────────────────

export const UNIQUENESS_SCORES: Array<{ maxOccurrences: number; score: number }> =
  [
    { maxOccurrences: 1, score: 1.0 },
    { maxOccurrences: 5, score: 0.5 },
    { maxOccurrences: Infinity, score: 0.0 },
  ];

// ── Keyword indicators ────────────────────────────────────────────────────────
// If any of these appear in the path, description, or redacted preview, the
// confidence of that finding is heavily discounted.

export const KEYWORD_INDICATORS = new Set([
  "example",
  "dummy",
  "test",
  "tests",
  "testdata",
  "fixture",
  "fixtures",
  "mock",
  "mocks",
  "stubs",
  "fake",
  "sample",
  "placeholder",
  "changeme",
  "replace",
  "insert",
  "your",
  "todo",
  "fixme",
  "xxxx",
  "1234",
  "abcd",
  "bundled",
  "mcp",
  "skill",
]);

export const KEYWORD_FOUND_SCORE = 0.0;
export const KEYWORD_CLEAN_SCORE = 1.0;

// ── File density ──────────────────────────────────────────────────────────────

export const FILE_DENSITY_SCORES: Array<{
  maxFindings: number;
  score: number;
}> = [
  { maxFindings: 1, score: 1.0 },
  { maxFindings: 5, score: 0.8 },
  { maxFindings: 10, score: 0.5 },
  { maxFindings: 20, score: 0.2 },
  { maxFindings: Infinity, score: 0.0 },
];

// ── Rule impact map ───────────────────────────────────────────────────────────
// Maps Gitleaks rule IDs → potential blast-radius impact [0.0, 1.0].
// Partial match: the lookup normalises the ruleId to lowercase with hyphens
// before checking.

export const RULE_IMPACT: Record<string, number> = {
  "aws-access-token": 1.0,
  "aws-secret-access-key": 1.0,
  "aws-account-id": 0.7,
  "github-pat": 0.9,
  "github-fine-grained-pat": 0.85,
  "github-oauth": 0.85,
  "github-app-token": 0.8,
  "github-refresh-token": 0.75,
  "stripe-secret-key": 0.9,
  "stripe-publishable-key": 0.3,
  "google-api-key": 0.75,
  "google-service-account": 0.95,
  "slack-token": 0.7,
  "slack-webhook": 0.6,
  "jwt": 0.65,
  "private-key": 0.95,
  "rsa-private-key": 0.95,
  "ssh-private-key": 0.95,
  "sendgrid-api-token": 0.75,
  "twilio-api-key": 0.7,
  "heroku-api-key": 0.8,
  "digitalocean-access-token": 0.8,
  "npm-access-token": 0.7,
  "pypi-upload-token": 0.65,
  "generic-api-key": 0.55,
  "generic-secret": 0.5,
  "password-in-url": 0.8,
  "hardcoded-password": 0.85,
};

export const DEFAULT_IMPACT = 0.5;
export const DEFAULT_SEVERITY = 0.7;

// ── Aggregate risk scaling ────────────────────────────────────────────────────
// The maximum penalty (in trust-score points) that Gitleaks findings can
// contribute. This replaces the old `15 + secretsFound * 3` formula.

export const GITLEAKS_MAX_PENALTY = 15;
/**
 * The risk value at which the full MAX_PENALTY is applied.
 * Tuned so that ~5 high-confidence real credentials hit max penalty,
 * and fixture-only repos stay well below.
 */
export const GITLEAKS_RISK_SCALE = 1.8;
