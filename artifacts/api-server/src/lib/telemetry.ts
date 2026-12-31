import { monitorEventLoopDelay } from "node:perf_hooks";
import { getPoolStats } from "@workspace/db";
import {
  getActiveScanCount,
  type GitHubRateLimitInfo,
  type StageTimings,
} from "@workspace/scanner";
import { logger } from "./logger";
import type { WeightedCacheStats } from "./scan-cache";

type Labels = Record<string, string>;

function labelKey(labels: Labels): string {
  const keys = Object.keys(labels).sort();
  return keys.map((k) => `${k}="${String(labels[k]).replace(/"/g, '\\"')}"`).join(",");
}

class CounterMetric {
  private readonly values = new Map<string, number>();

  constructor(
    public readonly name: string,
    public readonly help: string,
  ) {}

  inc(labels: Labels = {}, delta = 1): void {
    const key = labelKey(labels);
    this.values.set(key, (this.values.get(key) ?? 0) + delta);
  }

  render(): string {
    const lines = [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} counter`,
    ];
    for (const [k, v] of this.values) {
      lines.push(k ? `${this.name}{${k}} ${v}` : `${this.name} ${v}`);
    }
    return lines.join("\n");
  }

  reset(): void {
    this.values.clear();
  }
}

interface HistogramEntry {
  bucketCounts: number[];
  sum: number;
  count: number;
}

class HistogramMetric {
  private readonly values = new Map<string, HistogramEntry>();

  constructor(
    public readonly name: string,
    public readonly help: string,
    private readonly buckets: number[],
  ) {}

  observe(value: number, labels: Labels = {}): void {
    if (!Number.isFinite(value) || value < 0) return;
    const key = labelKey(labels);
    let entry = this.values.get(key);
    if (!entry) {
      entry = {
        bucketCounts: new Array<number>(this.buckets.length).fill(0),
        sum: 0,
        count: 0,
      };
      this.values.set(key, entry);
    }
    for (let i = 0; i < this.buckets.length; i++) {
      if (value <= this.buckets[i]) {
        entry.bucketCounts[i] += 1;
      }
    }
    entry.sum += value;
    entry.count += 1;
  }

  render(): string {
    const lines = [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} histogram`,
    ];
    for (const [k, entry] of this.values) {
      const prefix = k ? `${k},` : "";
      for (let i = 0; i < this.buckets.length; i++) {
        lines.push(
          `${this.name}_bucket{${prefix}le="${this.buckets[i]}"} ${entry.bucketCounts[i]}`,
        );
      }
      lines.push(`${this.name}_bucket{${prefix}le="+Inf"} ${entry.count}`);
      lines.push(
        k
          ? `${this.name}_sum{${k}} ${entry.sum}`
          : `${this.name}_sum ${entry.sum}`,
      );
      lines.push(
        k
          ? `${this.name}_count{${k}} ${entry.count}`
          : `${this.name}_count ${entry.count}`,
      );
    }
    return lines.join("\n");
  }

  reset(): void {
    this.values.clear();
  }
}

const elHistogram = monitorEventLoopDelay({ resolution: 20 });
elHistogram.enable();

export const metrics = {
  scansTotal: new CounterMetric(
    "repotrust_scans_total",
    "Total scans finished or started by status and analysis tier",
  ),
  scansDeniedTotal: new CounterMetric(
    "repotrust_scans_denied_total",
    "Total scan requests denied before cloning by reason",
  ),
  cacheRequestsTotal: new CounterMetric(
    "repotrust_cache_requests_total",
    "Total scan cache lookups by result (hit_l1, hit_l2, miss, bypass)",
  ),
  cacheEvictionsTotal: new CounterMetric(
    "repotrust_cache_evictions_total",
    "Total L1 weighted cache evictions",
  ),
  scannerErrorsTotal: new CounterMetric(
    "repotrust_scanner_errors_total",
    "Scanner subprocess errors or timeouts by tool and reason",
  ),
  scansReapedTotal: new CounterMetric(
    "repotrust_scans_reaped_total",
    "Total orphaned/stale scans recovered to failed state",
  ),
  scanDurationSeconds: new HistogramMetric(
    "repotrust_scan_duration_seconds",
    "Scan stage and total duration in seconds",
    [0.5, 1, 2, 5, 10, 20, 45, 90, 180],
  ),
  repoSizeKb: new HistogramMetric(
    "repotrust_repo_size_kb",
    "Repository size in KB seen by scan policy gate",
    [100, 1000, 5000, 25000, 100000, 300000, 1000000],
  ),
};

let lastGitHubRateLimit: GitHubRateLimitInfo = {
  remaining: null,
  limit: null,
  resetAt: null,
};

let cacheStatsProvider: (() => WeightedCacheStats) | null = null;

export function registerCacheStatsProvider(
  fn: () => WeightedCacheStats,
): void {
  cacheStatsProvider = fn;
}

export function recordGitHubRateLimit(info: GitHubRateLimitInfo): void {
  lastGitHubRateLimit = info;
  if (info.remaining !== null && info.remaining <= 10) {
    logger.warn(
      {
        event: "github.ratelimit.low",
        remaining: info.remaining,
        limit: info.limit,
        resetAt: info.resetAt,
      },
      "GitHub API rate limit is low",
    );
  }
}

export function recordScanCompleted(params: {
  scanId: string;
  repoFullName: string;
  tier: string;
  status: "complete" | "failed";
  cacheHit: boolean;
  sizeKb: number;
  durationMs: number;
  stageTimings?: StageTimings | null;
}): void {
  metrics.scansTotal.inc({ status: params.status, tier: params.tier });
  metrics.scanDurationSeconds.observe(params.durationMs / 1000, {
    tier: params.tier,
    stage: "total",
  });
  if (params.stageTimings) {
    const stages: Array<[string, number]> = [
      ["meta", params.stageTimings.metaMs],
      ["github_signals", params.stageTimings.githubSignalsMs],
      ["clone", params.stageTimings.cloneMs],
      ["gitleaks", params.stageTimings.gitleaksMs],
      ["semgrep", params.stageTimings.semgrepMs],
      ["trivy", params.stageTimings.trivyMs],
      ["scoring", params.stageTimings.scoringMs],
    ];
    for (const [stage, ms] of stages) {
      if (ms > 0) {
        metrics.scanDurationSeconds.observe(ms / 1000, {
          tier: params.tier,
          stage,
        });
      }
    }
  }
  const mem = process.memoryUsage();
  logger.info(
    {
      event: "scan.completed",
      scanId: params.scanId,
      repoFullName: params.repoFullName,
      tier: params.tier,
      status: params.status,
      cacheHit: params.cacheHit,
      sizeKb: params.sizeKb,
      durationMs: params.durationMs,
      stageTimings: params.stageTimings ?? undefined,
      rssMb: Math.round(mem.rss / (1024 * 1024)),
    },
    "Scan telemetry event",
  );
}

export function recordScanDenied(params: {
  repoFullName: string;
  reason: string;
  sizeKb: number;
}): void {
  metrics.scansDeniedTotal.inc({ reason: params.reason });
  if (params.sizeKb > 0) {
    metrics.repoSizeKb.observe(params.sizeKb);
  }
  logger.info(
    {
      event: "scan.denied",
      repoFullName: params.repoFullName,
      reason: params.reason,
      sizeKb: params.sizeKb,
    },
    "Scan denied by policy gate",
  );
}

export function recordCacheDecision(params: {
  repoFullName: string;
  result: "hit_l1" | "hit_l2" | "miss" | "bypass";
  priority?: number;
  isAwesomeOrCurated?: boolean;
}): void {
  metrics.cacheRequestsTotal.inc({ result: params.result });
  logger.info(
    {
      event: "scan.cache_decision",
      ...params,
    },
    "Scan cache decision",
  );
}

export function renderPrometheusMetrics(): string {
  const mem = process.memoryUsage();
  const poolStats = getPoolStats();
  const cacheStats = cacheStatsProvider?.() ?? {
    entries: 0,
    totalBytes: 0,
    maxEntries: 0,
    maxBytes: 0,
  };
  const elMeanMs = Number.isFinite(elHistogram.mean)
    ? +(elHistogram.mean / 1e6).toFixed(3)
    : 0;

  const gauges = [
    "# HELP repotrust_active_scans Currently executing in-process scans",
    "# TYPE repotrust_active_scans gauge",
    `repotrust_active_scans ${getActiveScanCount()}`,
    "# HELP repotrust_cache_entries Number of entries in L1 weighted scan cache",
    "# TYPE repotrust_cache_entries gauge",
    `repotrust_cache_entries ${cacheStats.entries}`,
    "# HELP repotrust_cache_bytes Approximate bytes stored in L1 weighted scan cache",
    "# TYPE repotrust_cache_bytes gauge",
    `repotrust_cache_bytes ${cacheStats.totalBytes}`,
    "# HELP repotrust_event_loop_lag_ms Mean Node.js event loop delay in milliseconds",
    "# TYPE repotrust_event_loop_lag_ms gauge",
    `repotrust_event_loop_lag_ms ${elMeanMs}`,
    "# HELP repotrust_process_rss_bytes Process resident set size in bytes",
    "# TYPE repotrust_process_rss_bytes gauge",
    `repotrust_process_rss_bytes ${mem.rss}`,
    "# HELP repotrust_process_heap_used_bytes V8 heap used in bytes",
    "# TYPE repotrust_process_heap_used_bytes gauge",
    `repotrust_process_heap_used_bytes ${mem.heapUsed}`,
    "# HELP repotrust_db_pool_total Total pg pool clients",
    "# TYPE repotrust_db_pool_total gauge",
    `repotrust_db_pool_total ${poolStats.totalCount}`,
    "# HELP repotrust_db_pool_idle Idle pg pool clients",
    "# TYPE repotrust_db_pool_idle gauge",
    `repotrust_db_pool_idle ${poolStats.idleCount}`,
    "# HELP repotrust_db_pool_waiting Waiting pg pool requests",
    "# TYPE repotrust_db_pool_waiting gauge",
    `repotrust_db_pool_waiting ${poolStats.waitingCount}`,
  ];

  if (lastGitHubRateLimit.remaining !== null) {
    gauges.push(
      "# HELP repotrust_github_ratelimit_remaining Last observed GitHub API remaining quota",
      "# TYPE repotrust_github_ratelimit_remaining gauge",
      `repotrust_github_ratelimit_remaining ${lastGitHubRateLimit.remaining}`,
    );
  }

  return [
    metrics.scansTotal.render(),
    metrics.scansDeniedTotal.render(),
    metrics.cacheRequestsTotal.render(),
    metrics.cacheEvictionsTotal.render(),
    metrics.scannerErrorsTotal.render(),
    metrics.scansReapedTotal.render(),
    metrics.scanDurationSeconds.render(),
    metrics.repoSizeKb.render(),
    gauges.join("\n"),
  ].join("\n\n") + "\n";
}

export function resetTelemetryForTests(): void {
  metrics.scansTotal.reset();
  metrics.scansDeniedTotal.reset();
  metrics.cacheRequestsTotal.reset();
  metrics.cacheEvictionsTotal.reset();
  metrics.scannerErrorsTotal.reset();
  metrics.scansReapedTotal.reset();
  metrics.scanDurationSeconds.reset();
  metrics.repoSizeKb.reset();
  lastGitHubRateLimit = { remaining: null, limit: null, resetAt: null };
}
