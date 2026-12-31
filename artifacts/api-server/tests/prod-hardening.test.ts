import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
  evaluateRepoPolicy,
  isAwesomeOrCuratedRepo,
  runBoundedSubprocess,
  type RepoMeta,
} from "@workspace/scanner";
import type { ScanRow } from "@workspace/db";
import { createMockDb, makeScanRow, mockTables } from "./helpers/mock-db";

process.env.LOG_LEVEL = "silent";
process.env.SCAN_RATE_LIMIT_MAX = "50";
process.env.SCAN_RATE_LIMIT_WINDOW_MS = "60000";

let selectRowsResult: ScanRow[] = [];
let dbExecuteShouldFail = false;
const updatedPatches: Array<Record<string, unknown>> = [];
const insertedRows: Array<Record<string, unknown>> = [];
const dispatchedJobs: Array<Record<string, unknown>> = [];

const mockDb = createMockDb({
  execute: async () => {
    if (dbExecuteShouldFail) throw new Error("DB down");
    return { rows: [{ "?column?": 1 }] };
  },
  selectRows: async () => selectRowsResult,
  insertReturning: async (_table, values) => {
    insertedRows.push(values);
    return [
      makeScanRow({
        id: String(values.id),
        userId: (values.userId as string | null) ?? null,
        repoUrl: String(values.repoUrl),
        repoFullName: String(values.repoFullName),
        status: String(values.status),
        progress: Number(values.progress ?? 0),
        currentStage: (values.currentStage as string | null) ?? null,
        score: (values.score as number | null) ?? null,
        riskLevel: (values.riskLevel as string | null) ?? null,
        analysisTier: (values.analysisTier as string | null) ?? null,
        cacheHit: String(values.cacheHit ?? "false"),
        headCommitSha: (values.headCommitSha as string | null) ?? null,
        durationMs: (values.durationMs as number | null) ?? null,
        factors: (values.factors as unknown[]) ?? [],
        createdAt: (values.createdAt as Date) ?? new Date(),
        completedAt: (values.completedAt as Date | null) ?? null,
      }),
    ];
  },
  updateReturning: async (_table, values) => {
    updatedPatches.push(values);
    return [{ id: "reaped-1" }];
  },
});

mock.module("@workspace/db", {
  namedExports: {
    db: mockDb,
    scansTable: mockTables.scansTable,
    userTokensTable: mockTables.userTokensTable,
    getPoolStats: () => ({ totalCount: 4, idleCount: 3, waitingCount: 0 }),
    closeDb: async () => {},
  },
});

mock.module("../src/lib/scan-runner", {
  namedExports: {
    runScanJob: async () => {},
    createInProcessScanDispatcher: () => ({
      dispatch(payload: Record<string, unknown>) {
        dispatchedJobs.push(payload);
      },
    }),
  },
});

const { buildApp } = await import("../src/app");
const { loadConfig } = await import("../src/config");
const {
  WeightedScanCache,
  computeCachePriority,
} = await import("../src/lib/scan-cache");
const {
  isScanStale,
  recoverInterruptedScans,
  setShuttingDownForTests,
} = await import("../src/lib/lifecycle");
const { resetTelemetryForTests } = await import("../src/lib/telemetry");
const { logger } = await import("../src/lib/logger");
const concurrency = await import("../src/lib/scan-concurrency");

function makeMeta(overrides: Partial<RepoMeta> = {}): RepoMeta {
  return {
    fullName: "acme/service",
    defaultBranch: "main",
    primaryLanguage: "TypeScript",
    stars: 500,
    forks: 40,
    openIssues: 5,
    sizeKb: 5_000,
    hasLicense: true,
    ownerLogin: "acme",
    repoName: "service",
    isPrivate: false,
    topics: [],
    archived: false,
    isFork: false,
    ...overrides,
  };
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  selectRowsResult = [];
  dbExecuteShouldFail = false;
  updatedPatches.length = 0;
  insertedRows.length = 0;
  dispatchedJobs.length = 0;
  setShuttingDownForTests(false);
  resetTelemetryForTests();
  while (concurrency.getActiveScanCount() > 0) {
    concurrency.releaseScanSlot();
  }
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setShuttingDownForTests(false);
});

describe("Repo analysis policy gate & local bypass hatch", () => {
  it("denies mega-repos (>300 MB) and empty repos (0 KB)", () => {
    const linux = evaluateRepoPolicy(
      makeMeta({ fullName: "torvalds/linux", repoName: "linux", sizeKb: 4_500_000 }),
    );
    assert.equal(linux.tier, "deny");
    assert.equal(linux.denyCode, "REPO_TOO_LARGE");
    assert.equal(linux.runSemgrep, false);

    const empty = evaluateRepoPolicy(makeMeta({ sizeKb: 0 }));
    assert.equal(empty.tier, "deny");
    assert.equal(empty.denyCode, "REPO_EMPTY");
  });

  it("routes sizes cleanly across full, standard, and light tiers", () => {
    const full = evaluateRepoPolicy(makeMeta({ sizeKb: 10_000 }));
    assert.equal(full.tier, "full");
    assert.equal(full.runSemgrep, true);

    const standard = evaluateRepoPolicy(makeMeta({ sizeKb: 50_000 }));
    assert.equal(standard.tier, "standard");
    assert.equal(standard.runSemgrep, true);
    assert.equal(standard.semgrepTimeoutSec, 30);

    const light = evaluateRepoPolicy(makeMeta({ sizeKb: 180_000 }));
    assert.equal(light.tier, "light");
    assert.equal(light.runSemgrep, false);
    assert.deepEqual(light.skippedScanners, ["semgrep"]);
  });

  it("detects awesome-* and curated-list repos and routes them to light tier", () => {
    const awesome = makeMeta({
      fullName: "sindresorhus/awesome",
      repoName: "awesome",
      stars: 350_000,
      primaryLanguage: null,
      topics: ["awesome", "lists"],
      sizeKb: 4_000,
    });
    assert.equal(isAwesomeOrCuratedRepo(awesome), true);
    const decision = evaluateRepoPolicy(awesome);
    assert.equal(decision.tier, "light");
    assert.equal(decision.isAwesomeOrCurated, true);
  });

  it("honors ALLOW_UNLIMITED_LOCAL_SCANS ONLY in local authMode, never in clerk mode", () => {
    const localCfg = loadConfig({
      AUTH_MODE: "local",
      ALLOW_UNLIMITED_LOCAL_SCANS: "true",
    });
    assert.equal(localCfg.policy.allowUnlimitedLocal, true);

    const clerkCfg = loadConfig({
      AUTH_MODE: "clerk",
      CLERK_SECRET_KEY: "sk_test_123",
      ALLOW_UNLIMITED_LOCAL_SCANS: "true",
    });
    assert.equal(clerkCfg.policy.allowUnlimitedLocal, false);

    const linuxMeta = makeMeta({
      fullName: "torvalds/linux",
      sizeKb: 4_500_000,
    });
    assert.equal(evaluateRepoPolicy(linuxMeta, localCfg.policy).tier, "full");
    assert.equal(evaluateRepoPolicy(linuxMeta, clerkCfg.policy).tier, "deny");
  });
});

describe("Weighted frequency + stars cache (excluding awesome-* star boost)", () => {
  it("prioritizes frequent real repos over high-star awesome-* repos on eviction", () => {
    const now = 1_700_000_000_000;
    const cache = new WeightedScanCache({
      ttlMs: 24 * 60 * 60 * 1000,
      maxEntries: 2,
      maxBytes: 1024 * 1024,
    });

    const baseSnap = {
      repoUrl: "https://github.com/a/b",
      headCommitSha: "abc1234",
      analysisTier: "full",
      score: 90,
      riskLevel: "low",
      signals: null,
      factors: [],
      summary: "ok",
      rawResults: null,
      durationMs: 1000,
      stageTimings: null,
      completedAt: new Date(now),
    };

    // High-star awesome repo (star boost zeroed out!)
    cache.set({
      repoFullName: "vinta/awesome-python",
      headCommitSha: "sha1",
      stars: 220_000,
      isPrivate: false,
      isAwesomeOrCurated: true,
      snapshot: { ...baseSnap, repoFullName: "vinta/awesome-python" },
      nowMs: now,
    });

    // Real software repo with moderate stars
    cache.set({
      repoFullName: "fastify/fastify",
      headCommitSha: "sha2",
      stars: 32_000,
      isPrivate: false,
      isAwesomeOrCurated: false,
      snapshot: { ...baseSnap, repoFullName: "fastify/fastify" },
      nowMs: now,
    });

    // Inserting a third repo should evict awesome-python, NOT fastify/fastify
    cache.set({
      repoFullName: "drizzle-team/drizzle-orm",
      headCommitSha: "sha3",
      stars: 25_000,
      isPrivate: false,
      isAwesomeOrCurated: false,
      snapshot: { ...baseSnap, repoFullName: "drizzle-team/drizzle-orm" },
      nowMs: now,
    });

    assert.equal(cache.get("vinta/awesome-python", "sha1", now), null);
    assert.ok(cache.get("fastify/fastify", "sha2", now));
    assert.ok(cache.get("drizzle-team/drizzle-orm", "sha3", now));
  });

  it("never caches private repos and invalidates when HEAD commit SHA changes", () => {
    const now = 1_700_000_000_000;
    const cache = new WeightedScanCache({
      ttlMs: 60_000,
      maxEntries: 10,
      maxBytes: 1024 * 1024,
    });

    const snap = {
      repoFullName: "acme/secret",
      repoUrl: "https://github.com/acme/secret",
      headCommitSha: "1111111",
      analysisTier: "full",
      score: 80,
      riskLevel: "low",
      signals: null,
      factors: [],
      summary: null,
      rawResults: null,
      durationMs: 100,
      stageTimings: null,
      completedAt: new Date(now),
    };

    assert.equal(
      cache.set({
        repoFullName: "acme/secret",
        headCommitSha: "1111111",
        stars: 1000,
        isPrivate: true,
        isAwesomeOrCurated: false,
        snapshot: snap,
        nowMs: now,
      }),
      false,
    );

    cache.set({
      repoFullName: "acme/public",
      headCommitSha: "1111111",
      stars: 100,
      isPrivate: false,
      isAwesomeOrCurated: false,
      snapshot: { ...snap, repoFullName: "acme/public" },
      nowMs: now,
    });

    assert.ok(cache.get("acme/public", "1111111", now));
    // Commit SHA changed -> instant invalidation
    assert.equal(cache.get("acme/public", "2222222", now), null);
    // Priority calculation gives higher score to non-awesome repos
    const pAwesome = computeCachePriority(
      { decayedHits: 1, lastAccessedAt: now, stars: 100_000, isAwesomeOrCurated: true },
      now,
    );
    const pReal = computeCachePriority(
      { decayedHits: 1, lastAccessedAt: now, stars: 10_000, isAwesomeOrCurated: false },
      now,
    );
    assert.ok(pReal > pAwesome);
  });
});

describe("Subprocess bounds, lifecycle recovery, /api/readyz, /metrics & 422 gate", () => {
  it("caps stdout bytes in runBoundedSubprocess to prevent OOM", async () => {
    const res = await runBoundedSubprocess(
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(20000))"],
      { maxStdoutBytes: 1024, timeoutMs: 5000 },
    );
    assert.equal(res.code, 0);
    assert.equal(res.stdoutTruncated, true);
    assert.equal(res.stdout.length, 1024);
  });

  it("detects stale running scans and recovers them via recoverInterruptedScans", async () => {
    const now = Date.now();
    const staleRow = makeScanRow({
      status: "running",
      heartbeatAt: new Date(now - 10 * 60 * 1000),
      createdAt: new Date(now - 12 * 60 * 1000),
    });
    const freshRow = makeScanRow({
      status: "running",
      heartbeatAt: new Date(now - 5_000),
      createdAt: new Date(now - 10_000),
    });
    assert.equal(isScanStale(staleRow, 5 * 60 * 1000, now), true);
    assert.equal(isScanStale(freshRow, 5 * 60 * 1000, now), false);

    const count = await recoverInterruptedScans({
      log: logger,
      staleTimeoutMs: 5 * 60 * 1000,
      reapAllInFlight: true,
    });
    assert.equal(count, 1);
    assert.equal(updatedPatches[0]?.status, "failed");
  });

  it("lazily transitions stale running scan to failed on GET /api/scans/:id", async () => {
    const oldDate = new Date(Date.now() - 10 * 60 * 1000);
    selectRowsResult = [
      makeScanRow({
        id: "stale-scan-1",
        status: "running",
        progress: 45,
        currentStage: "Cloning repository",
        heartbeatAt: oldDate,
        createdAt: oldDate,
      }),
    ];

    const app = await buildApp(loadConfig({ AUTH_MODE: "local", SERVE_STATIC: "false" }));
    try {
      const res = await app.inject({ method: "GET", url: "/api/scans/stale-scan-1" });
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.status, "failed");
      assert.match(body.errorMessage, /timed out|terminated/i);
      assert.equal(updatedPatches.length, 1);
    } finally {
      await app.close();
    }
  });

  it("returns 422 before cloning for mega-repos and serves cached hits with cacheHit=true", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("torvalds/linux")) {
        return new Response(
          JSON.stringify({
            full_name: "torvalds/linux",
            name: "linux",
            default_branch: "master",
            language: "C",
            stargazers_count: 180000,
            forks_count: 50000,
            open_issues_count: 500,
            size: 4_500_000,
            license: { key: "gpl-2.0" },
            owner: { login: "torvalds" },
            private: false,
            topics: ["kernel"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/commits/")) {
        return new Response("abcdef1234567890", { status: 200 });
      }
      return new Response(
        JSON.stringify({
          full_name: "acme/small",
          name: "small",
          default_branch: "main",
          language: "TypeScript",
          stargazers_count: 420,
          forks_count: 10,
          open_issues_count: 1,
          size: 1200,
          license: { key: "mit" },
          owner: { login: "acme" },
          private: false,
          topics: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const app = await buildApp(loadConfig({ AUTH_MODE: "local", SERVE_STATIC: "false" }));
    try {
      // 1. Mega-repo denied with 422 and zero concurrency slot taken
      const denyRes = await app.inject({
        method: "POST",
        url: "/api/scans",
        payload: { repoUrl: "https://github.com/torvalds/linux" },
      });
      assert.equal(denyRes.statusCode, 422);
      assert.equal(denyRes.json().code, "REPO_TOO_LARGE");
      assert.equal(concurrency.getActiveScanCount(), 0);
      assert.equal(dispatchedJobs.length, 0);

      // 2. Seed L1 cache and verify instant 201 cacheHit=true response
      app.scanCache.set({
        repoFullName: "acme/small",
        headCommitSha: "abcdef1234567890",
        stars: 420,
        isPrivate: false,
        isAwesomeOrCurated: false,
        snapshot: {
          repoFullName: "acme/small",
          repoUrl: "https://github.com/acme/small",
          headCommitSha: "abcdef1234567890",
          analysisTier: "full",
          score: 94,
          riskLevel: "low",
          signals: null,
          factors: [],
          summary: "Clean repo",
          rawResults: null,
          durationMs: 1200,
          stageTimings: null,
          completedAt: new Date(),
        },
      });

      const hitRes = await app.inject({
        method: "POST",
        url: "/api/scans",
        payload: { repoUrl: "https://github.com/acme/small" },
      });
      assert.equal(hitRes.statusCode, 201);
      assert.equal(hitRes.json().cacheHit, true);
      assert.equal(hitRes.json().score, 94);
      assert.equal(dispatchedJobs.length, 0);

      // 3. forceRefresh: true bypasses cache and dispatches fresh scan
      const bypassRes = await app.inject({
        method: "POST",
        url: "/api/scans",
        payload: { repoUrl: "https://github.com/acme/small", forceRefresh: true },
      });
      assert.equal(bypassRes.statusCode, 201);
      assert.equal(bypassRes.json().cacheHit, false);
      assert.equal(dispatchedJobs.length, 1);
    } finally {
      await app.close();
    }
  });

  it("exposes /api/readyz, /metrics (with optional token), and 503 during shutdown", async () => {
    const app = await buildApp(
      loadConfig({
        AUTH_MODE: "local",
        SERVE_STATIC: "false",
        METRICS_TOKEN: "secret-scrape-token",
      }),
    );
    try {
      const readyOk = await app.inject({ method: "GET", url: "/api/readyz" });
      assert.equal(readyOk.statusCode, 200);
      assert.equal(readyOk.headers["x-content-type-options"], "nosniff");

      const metricsUnauth = await app.inject({ method: "GET", url: "/metrics" });
      assert.equal(metricsUnauth.statusCode, 401);

      const metricsOk = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: { authorization: "Bearer secret-scrape-token" },
      });
      assert.equal(metricsOk.statusCode, 200);
      assert.match(metricsOk.body, /repotrust_active_scans/);
      assert.match(metricsOk.body, /repotrust_cache_entries/);
      assert.match(metricsOk.body, /repotrust_db_pool_total 4/);

      setShuttingDownForTests(true);
      const readyDown = await app.inject({ method: "GET", url: "/api/readyz" });
      assert.equal(readyDown.statusCode, 503);
      const postDown = await app.inject({
        method: "POST",
        url: "/api/scans",
        payload: { repoUrl: "https://github.com/acme/small" },
      });
      assert.equal(postDown.statusCode, 503);
    } finally {
      await app.close();
    }
  });
});
