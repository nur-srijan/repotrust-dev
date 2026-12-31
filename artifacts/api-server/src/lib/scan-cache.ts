import { and, desc, eq, gte } from "drizzle-orm";
import { db, scansTable, type ScanRow } from "@workspace/db";

const DECAY_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface CachedScanSnapshot {
  repoFullName: string;
  repoUrl: string;
  headCommitSha: string | null;
  analysisTier: string | null;
  score: number | null;
  riskLevel: string | null;
  signals: unknown;
  factors: unknown;
  summary: string | null;
  rawResults: unknown;
  durationMs: number | null;
  stageTimings: unknown;
  completedAt: Date | null;
}

export interface WeightedCacheEntry {
  key: string;
  repoFullName: string;
  headCommitSha: string | null;
  stars: number;
  isAwesomeOrCurated: boolean;
  decayedHits: number;
  lastAccessedAt: number;
  cachedAt: number;
  approxBytes: number;
  snapshot: CachedScanSnapshot;
}

export interface WeightedCacheOptions {
  ttlMs: number;
  maxEntries: number;
  maxBytes: number;
  frequencyWeight?: number;
  starWeight?: number;
  onEvict?: (entry: WeightedCacheEntry, priority: number) => void;
}

export interface WeightedCachePutInput {
  repoFullName: string;
  headCommitSha: string | null;
  stars: number;
  isPrivate: boolean;
  isAwesomeOrCurated: boolean;
  snapshot: CachedScanSnapshot;
  nowMs?: number;
}

export interface WeightedCacheStats {
  entries: number;
  totalBytes: number;
  maxEntries: number;
  maxBytes: number;
}

export function normalizeRepoKey(repoFullName: string): string {
  return repoFullName.trim().toLowerCase();
}

/**
 * Computes weighted retention priority balancing exponentially decayed request
 * frequency and repository star gravity, while zeroing out star gravity for
 * `awesome-*` / curated-list repos so vanity stars cannot evict real codebases.
 */
export function computeCachePriority(
  entry: Pick<
    WeightedCacheEntry,
    "decayedHits" | "lastAccessedAt" | "stars" | "isAwesomeOrCurated"
  >,
  nowMs = Date.now(),
  weights = { frequencyWeight: 0.65, starWeight: 0.35 },
): number {
  const elapsedMs = Math.max(0, nowMs - entry.lastAccessedAt);
  const decayFactor = Math.pow(2, -elapsedMs / DECAY_HALF_LIFE_MS);
  const effectiveHits = Math.max(0, entry.decayedHits * decayFactor);
  const freqScore = Math.log2(1 + effectiveHits);
  const awesomeMultiplier = entry.isAwesomeOrCurated ? 0 : 1;
  const starScore =
    Math.log10(1 + Math.max(0, entry.stars)) * awesomeMultiplier;
  return weights.frequencyWeight * freqScore + weights.starWeight * starScore;
}

export class WeightedScanCache {
  private readonly entries = new Map<string, WeightedCacheEntry>();
  private totalBytes = 0;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly frequencyWeight: number;
  private readonly starWeight: number;
  private readonly onEvict?: (
    entry: WeightedCacheEntry,
    priority: number,
  ) => void;

  constructor(opts: WeightedCacheOptions) {
    this.ttlMs = opts.ttlMs;
    this.maxEntries = opts.maxEntries;
    this.maxBytes = opts.maxBytes;
    this.frequencyWeight = opts.frequencyWeight ?? 0.65;
    this.starWeight = opts.starWeight ?? 0.35;
    this.onEvict = opts.onEvict;
  }

  get(
    repoFullName: string,
    headCommitSha: string | null,
    nowMs = Date.now(),
  ): { entry: WeightedCacheEntry; priority: number } | null {
    const key = normalizeRepoKey(repoFullName);
    const entry = this.entries.get(key);
    if (!entry) return null;

    if (nowMs - entry.cachedAt > this.ttlMs) {
      this.deleteKey(key);
      return null;
    }

    if (
      headCommitSha &&
      entry.headCommitSha &&
      entry.headCommitSha !== headCommitSha
    ) {
      // Upstream repository advanced to a newer commit — invalidate stale entry.
      this.deleteKey(key);
      return null;
    }

    // Update exponentially decayed hit counter.
    const elapsedMs = Math.max(0, nowMs - entry.lastAccessedAt);
    const decayFactor = Math.pow(2, -elapsedMs / DECAY_HALF_LIFE_MS);
    entry.decayedHits = entry.decayedHits * decayFactor + 1;
    entry.lastAccessedAt = nowMs;

    const priority = computeCachePriority(entry, nowMs, {
      frequencyWeight: this.frequencyWeight,
      starWeight: this.starWeight,
    });
    return { entry, priority };
  }

  set(input: WeightedCachePutInput): boolean {
    // Privacy invariant: private repos NEVER enter the shared L1 cache.
    if (input.isPrivate) return false;

    const nowMs = input.nowMs ?? Date.now();
    const key = normalizeRepoKey(input.repoFullName);
    const approxBytes = Buffer.byteLength(
      JSON.stringify(input.snapshot),
      "utf8",
    );

    // Don't let a single huge payload monopolize L1 memory.
    if (approxBytes > Math.floor(this.maxBytes / 2)) {
      return false;
    }

    const existing = this.entries.get(key);
    let carriedHits = 1;
    if (existing) {
      const elapsedMs = Math.max(0, nowMs - existing.lastAccessedAt);
      carriedHits =
        existing.decayedHits * Math.pow(2, -elapsedMs / DECAY_HALF_LIFE_MS) + 1;
      this.deleteKey(key);
    }

    // Evict lowest-priority entries until within both entry and byte budgets.
    while (
      this.entries.size > 0 &&
      (this.entries.size >= this.maxEntries ||
        this.totalBytes + approxBytes > this.maxBytes)
    ) {
      let victimKey: string | null = null;
      let victimPriority = Infinity;
      let victimEntry: WeightedCacheEntry | null = null;

      for (const [k, candidate] of this.entries) {
        // Evict expired entries immediately.
        if (nowMs - candidate.cachedAt > this.ttlMs) {
          victimKey = k;
          victimPriority = -1;
          victimEntry = candidate;
          break;
        }
        const p = computeCachePriority(candidate, nowMs, {
          frequencyWeight: this.frequencyWeight,
          starWeight: this.starWeight,
        });
        if (p < victimPriority) {
          victimPriority = p;
          victimKey = k;
          victimEntry = candidate;
        }
      }

      if (!victimKey || !victimEntry) break;
      this.deleteKey(victimKey);
      this.onEvict?.(victimEntry, victimPriority);
    }

    const entry: WeightedCacheEntry = {
      key,
      repoFullName: input.repoFullName,
      headCommitSha: input.headCommitSha,
      stars: input.stars,
      isAwesomeOrCurated: input.isAwesomeOrCurated,
      decayedHits: carriedHits,
      lastAccessedAt: nowMs,
      cachedAt: nowMs,
      approxBytes,
      snapshot: input.snapshot,
    };

    this.entries.set(key, entry);
    this.totalBytes += approxBytes;
    return true;
  }

  delete(repoFullName: string): boolean {
    return this.deleteKey(normalizeRepoKey(repoFullName));
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  stats(): WeightedCacheStats {
    return {
      entries: this.entries.size,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }

  private deleteKey(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) return false;
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - existing.approxBytes);
    return true;
  }
}

export function scanRowToSnapshot(row: ScanRow): CachedScanSnapshot {
  return {
    repoFullName: row.repoFullName ?? "",
    repoUrl: row.repoUrl,
    headCommitSha: row.headCommitSha ?? null,
    analysisTier: row.analysisTier ?? null,
    score: row.score ?? null,
    riskLevel: row.riskLevel ?? null,
    signals: row.signals ?? null,
    factors: row.factors ?? [],
    summary: row.summary ?? null,
    rawResults: row.rawResults ?? null,
    durationMs: row.durationMs ?? null,
    stageTimings: row.stageTimings ?? null,
    completedAt: row.completedAt ?? null,
  };
}

/**
 * L2 PostgreSQL cache lookup — survives Cloud Run scale-to-zero cold starts.
 * Only matches completed, non-private scans within TTL (and matching HEAD SHA
 * when known).
 */
export async function lookupL2CachedScan(
  repoFullName: string,
  headCommitSha: string | null,
  ttlMs: number,
): Promise<CachedScanSnapshot | null> {
  const cutoff = new Date(Date.now() - ttlMs);
  const conditions = [
    eq(scansTable.repoFullName, repoFullName),
    eq(scansTable.status, "complete"),
    eq(scansTable.isPrivate, "false"),
    gte(scansTable.completedAt, cutoff),
  ];
  if (headCommitSha) {
    conditions.push(eq(scansTable.headCommitSha, headCommitSha));
  }

  const rows = await db
    .select()
    .from(scansTable)
    .where(and(...conditions))
    .orderBy(desc(scansTable.completedAt))
    .limit(1);

  if (rows.length === 0) return null;
  return scanRowToSnapshot(rows[0]);
}
