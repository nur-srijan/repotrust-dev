# Signal Confidence Model Spec (for Gitleaks)

## Objective

Convert noisy scanner findings into weighted, explainable risk signals with calibrated confidence.

---

# 1. Signal Schema

Every raw finding must normalize into:

```json
{
  "type": "secret",
  "subtype": "aws_key",
  "severity": 0.9,
  "confidence": null,
  "impact": null,
  "final_score": null,
  "context": {
    "path": "tests/fixtures/sample.env",
    "entropy": 4.8,
    "occurrences": 12,
    "secrets_in_file": 40,
    "surrounding_text": "dummy test credential"
  }
}
```

---

# 2. Confidence Factors

Each factor outputs a normalized score in range `0.0–1.0`.

## Required Factors

| Factor          | Purpose                                    |
| --------------- | ------------------------------------------ |
| Path Context    | Evaluate likelihood based on file location |
| Entropy         | Detect realistic secret randomness         |
| Uniqueness      | Penalize repeated values                   |
| Keyword Context | Detect dummy/example indicators            |
| File Density    | Penalize unusually dense findings          |
| Repo Context    | Adjust using repo-level trust metadata     |

---

# 3. Path Weighting Rules

## Low-confidence paths

* `tests/`
* `fixtures/`
* `examples/`
* `docs/`

Suggested multiplier:

```text
0.2–0.4
```

## High-confidence paths

* `src/`
* `app/`
* `lib/`
* production configs

Suggested multiplier:

```text
0.8–1.0
```

No directories should be fully excluded by default.

---

# 4. Entropy Rules

## High confidence

* entropy > 4.5

## Medium confidence

* entropy 3.0–4.5

## Low confidence

* entropy < 3.0

---

# 5. Repetition Rules

Repeated findings reduce confidence.

Example:

```text
1 occurrence   → high confidence
2–5            → medium confidence
>5             → low confidence
```

Repeated identical secrets should collapse into clusters.

---

# 6. File Density Rules

Large concentrations of findings in one file reduce confidence.

Example:

```text
>20 findings in one file
→ likely fixture/example/test corpus
```

Apply bulk discount instead of linear penalties.

---

# 7. Keyword Heuristics

Reduce confidence if surrounding text contains:

* `example`
* `dummy`
* `test`
* `fake`
* `sample`
* `placeholder`

---

# 8. Confidence Aggregation

Confidence must be composable and weighted.

Example:

```text
confidence =
    Σ(factor_score × factor_weight)
```

All factor weights must be externally configurable.

---

# 9. Impact Model

Impact is independent from confidence.

Example mapping:

| Signal          | Impact |
| --------------- | ------ |
| AWS Root Key    | 1.0    |
| Generic API Key | 0.6    |
| Test Credential | 0.2    |

---

# 10. Final Signal Score

```text
final_signal_score =
    severity × confidence × impact
```

---

# 11. Risk Aggregation

Do not sum findings linearly.

Use diminishing-return aggregation.

Example:

```text
risk = Σ log(1 + signal_score)
```

Purpose:

* prevent spam amplification
* reduce scanner noise dominance
* improve score stability

---

# 12. Explainability Requirements

Every signal must include:

* contributing factors
* factor scores
* reasoning summary

Example:

```json
{
  "confidence": 0.22,
  "reasons": [
    "Located in tests/fixtures",
    "Repeated 40 times",
    "Contains keyword: dummy"
  ]
}
```

---

# 13. Repo-Level Adjustments

Optional modifiers:

* archived repo
* inactive maintenance
* missing CI
* missing security policy
* contributor diversity
* signed commits
* release cadence

Repo-level modifiers should affect aggregate trust, not individual findings.

---

# 14. Architecture Requirements

## Directory Structure

```text
/signals
/confidence
/confidence/factors
/scoring
/config
```

## Requirements

* modular factor system
* async-safe
* scanner-agnostic
* externally configurable
* deterministic scoring

---

# 15. Non-Goals

The system must NOT:

* claim absolute safety
* fully suppress findings automatically
* rely solely on AI reasoning
* use hardcoded repo exclusions globally

---

# 16. Design Philosophy

Scanners produce findings.
The confidence model produces judgment.
