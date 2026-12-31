import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";
import type { FastifyRequest } from "fastify";
import type { ScanRow } from "@workspace/db";
import { GetScanResponse, ListScansResponse } from "@workspace/api-zod";
import { createMockDb, makeScanRow, mockTables } from "./helpers/mock-db";

process.env.LOG_LEVEL = "silent";
process.env.SCAN_RATE_LIMIT_MAX = "2";
process.env.SCAN_RATE_LIMIT_WINDOW_MS = "60000";
process.env.MAX_CONCURRENT_SCANS = "2";

const mockGetAuth = mock.fn<(req: FastifyRequest) => unknown>(() => ({
  userId: null,
  sessionClaims: {},
}));

let selectRowsResult: ScanRow[] = [];
let insertShouldFail = false;
const capturedInserts: Array<Record<string, unknown>> = [];
const capturedSelectLimits: Array<number | undefined> = [];
const dispatchCalls: Array<{
  scanId: string;
  repoUrl: string;
  userId: string | null;
}> = [];

const mockDb = createMockDb({
  selectRows: async (_table, state) => {
    capturedSelectLimits.push(state.limit);
    return selectRowsResult;
  },
  insertReturning: async (_table, values) => {
    if (insertShouldFail) {
      throw new Error("DB insert error");
    }
    capturedInserts.push(values);
    return [
      makeScanRow({
        id: String(values.id),
        userId: (values.userId as string | null) ?? null,
        repoUrl: String(values.repoUrl),
        repoFullName: String(values.repoFullName),
        status: String(values.status),
        progress: Number(values.progress),
        currentStage: String(values.currentStage),
        factors: values.factors as unknown[],
        createdAt: values.createdAt as Date,
      }),
    ];
  },
});

mock.module("@workspace/db", {
  namedExports: {
    db: mockDb,
    scansTable: mockTables.scansTable,
    userTokensTable: mockTables.userTokensTable,
    getPoolStats: () => ({ totalCount: 1, idleCount: 1, waitingCount: 0 }),
    closeDb: async () => {},
  },
});

mock.module("@clerk/fastify", {
  namedExports: {
    getAuth: mockGetAuth,
    clerkPlugin: async () => {},
  },
});

mock.module("../src/lib/scan-runner", {
  namedExports: {
    runScanJob: async () => {},
    createInProcessScanDispatcher: () => ({
      dispatch(payload: {
        scanId: string;
        repoUrl: string;
        userId: string | null;
      }) {
        dispatchCalls.push(payload);
      },
    }),
  },
});

const { buildApp } = await import("../src/app");
const { loadConfig } = await import("../src/config");
const concurrency = await import("../src/lib/scan-concurrency");

const clerkConfig = () =>
  loadConfig({
    AUTH_MODE: "clerk",
    CLERK_SECRET_KEY: "sk_test_scans",
  });

const localConfig = () => loadConfig({});

describe("/api/scans routes", () => {
  beforeEach(() => {
    selectRowsResult = [];
    insertShouldFail = false;
    capturedInserts.length = 0;
    capturedSelectLimits.length = 0;
    dispatchCalls.length = 0;
    mockGetAuth.mock.mockImplementation(() => ({
      userId: null,
      sessionClaims: {},
    }));
    while (concurrency.getActiveScanCount() > 0) {
      concurrency.releaseScanSlot();
    }
  });

  it("GET /api/scans requires authentication in clerk mode and defaults to local user in local mode", async () => {
    const clerkApp = await buildApp(clerkConfig());
    try {
      const res = await clerkApp.inject({ method: "GET", url: "/api/scans" });
      assert.equal(res.statusCode, 401);
      assert.deepEqual(res.json(), { error: "Unauthorized" });
    } finally {
      await clerkApp.close();
    }

    const localApp = await buildApp(localConfig());
    try {
      selectRowsResult = [
        makeScanRow({ id: "scan-local", userId: "local", status: "pending" }),
      ];
      const res = await localApp.inject({ method: "GET", url: "/api/scans" });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().length, 1);
      assert.equal(res.json()[0].id, "scan-local");
    } finally {
      await localApp.close();
    }
  });

  it("GET /api/scans validates query params and returns ScanSummary array", async () => {
    mockGetAuth.mock.mockImplementation(() => ({
      userId: "user_1",
      sessionClaims: {},
    }));
    selectRowsResult = [
      makeScanRow({
        id: "scan-a",
        userId: "user_1",
        status: "complete",
        score: 88,
        riskLevel: "low",
        completedAt: new Date("2026-01-01T00:05:00.000Z"),
      }),
    ];

    const app = await buildApp(clerkConfig());
    try {
      const invalidLimit = await app.inject({
        method: "GET",
        url: "/api/scans?limit=0",
      });
      assert.equal(invalidLimit.statusCode, 400);
      assert.deepEqual(invalidLimit.json(), {
        error: "Invalid query parameters",
      });

      const overMaxLimit = await app.inject({
        method: "GET",
        url: "/api/scans?limit=101",
      });
      assert.equal(overMaxLimit.statusCode, 400);

      const res = await app.inject({
        method: "GET",
        url: "/api/scans?limit=5&repoFullName=octocat/Hello-World",
      });
      assert.equal(res.statusCode, 200);
      assert.equal(capturedSelectLimits.at(-1), 5);
      const parsed = ListScansResponse.parse(res.json());
      assert.equal(parsed.length, 1);
      assert.equal(parsed[0].id, "scan-a");
      assert.equal(parsed[0].score, 88);
      assert.equal(parsed[0].riskLevel, "low");
    } finally {
      await app.close();
    }
  });

  it("POST /api/scans validates body and GitHub repository URL", async () => {
    const app = await buildApp(clerkConfig());
    try {
      const badBody = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": "198.51.100.1" },
        payload: { invalid: true },
      });
      assert.equal(badBody.statusCode, 400);
      assert.deepEqual(badBody.json(), { error: "Invalid request body" });

      const badUrl = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": "198.51.100.2" },
        payload: { repoUrl: "https://gitlab.com/org/repo" },
      });
      assert.equal(badUrl.statusCode, 400);
      assert.deepEqual(badUrl.json(), {
        error: "Could not parse the GitHub repository URL.",
      });
    } finally {
      await app.close();
    }
  });

  it("POST /api/scans creates anonymous, clerk-authenticated, and local scans with 201 and dispatches job", async () => {
    const clerkApp = await buildApp(clerkConfig());
    try {
      // Anonymous scan using owner/repo shorthand
      const anonRes = await clerkApp.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": "198.51.100.3" },
        payload: { repoUrl: "octocat/Hello-World" },
      });
      assert.equal(anonRes.statusCode, 201);
      const anonScan = GetScanResponse.parse(anonRes.json());
      assert.equal(anonScan.repoFullName, "octocat/Hello-World");
      assert.equal(anonScan.status, "pending");
      assert.equal(capturedInserts[0].userId, null);
      assert.equal(dispatchCalls[0].userId, null);

      // Authenticated scan
      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_auth_99",
        sessionClaims: {},
      }));
      const authRes = await clerkApp.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": "198.51.100.4" },
        payload: { repoUrl: "https://github.com/vercel/next.js.git" },
      });
      assert.equal(authRes.statusCode, 201);
      assert.equal(authRes.json().repoFullName, "vercel/next.js");
      assert.equal(capturedInserts[1].userId, "user_auth_99");
      assert.equal(dispatchCalls[1].userId, "user_auth_99");
    } finally {
      await clerkApp.close();
    }

    const localApp = await buildApp(localConfig());
    try {
      while (concurrency.getActiveScanCount() > 0) {
        concurrency.releaseScanSlot();
      }
      const localRes = await localApp.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": "198.51.100.14" },
        payload: { repoUrl: "octocat/Hello-World" },
      });
      assert.equal(localRes.statusCode, 201);
      assert.equal(capturedInserts[2].userId, "local");
      assert.equal(dispatchCalls[2].userId, "local");
    } finally {
      await localApp.close();
    }
  });

  it("POST /api/scans enforces concurrency slot limits (429 + Retry-After: 30) and releases slot on DB failure", async () => {
    const app = await buildApp(clerkConfig());
    try {
      assert.equal(concurrency.tryAcquireScanSlot(), true);
      assert.equal(concurrency.tryAcquireScanSlot(), true);

      const busyRes = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": "198.51.100.5" },
        payload: { repoUrl: "https://github.com/octocat/Hello-World" },
      });
      assert.equal(busyRes.statusCode, 429);
      assert.equal(busyRes.headers["retry-after"], "30");
      assert.deepEqual(busyRes.json(), {
        error:
          "The scanner is busy running other jobs. Please retry in a few moments.",
        activeScans: 2,
        maxConcurrentScans: 2,
        retryAfterSeconds: 30,
      });

      concurrency.releaseScanSlot();
      concurrency.releaseScanSlot();
      assert.equal(concurrency.getActiveScanCount(), 0);

      insertShouldFail = true;
      const errRes = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": "198.51.100.6" },
        payload: { repoUrl: "https://github.com/octocat/Hello-World" },
      });
      assert.equal(errRes.statusCode, 500);
      assert.equal(concurrency.getActiveScanCount(), 0);
    } finally {
      await app.close();
    }
  });

  it("POST /api/scans enforces per-IP rate limiting (429) using trustProxy X-Forwarded-For", async () => {
    const app = await buildApp(clerkConfig());
    try {
      const ip = "198.51.100.77";
      const r1 = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": ip },
        payload: { repoUrl: "octocat/Hello-World" },
      });
      assert.equal(r1.statusCode, 201);
      assert.equal(r1.headers["x-ratelimit-limit"], "2");
      assert.equal(r1.headers["x-ratelimit-remaining"], "1");

      const r2 = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": ip },
        payload: { repoUrl: "octocat/Hello-World" },
      });
      assert.equal(r2.statusCode, 201);
      assert.equal(r2.headers["x-ratelimit-remaining"], "0");

      const r3 = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: { "x-forwarded-for": ip },
        payload: { repoUrl: "octocat/Hello-World" },
      });
      assert.equal(r3.statusCode, 429);
      assert.ok(Number(r3.headers["retry-after"]) >= 1);
      assert.equal(
        r3.json().error,
        "Too many scan requests from this IP. Please wait a moment and try again.",
      );
      assert.equal(concurrency.getActiveScanCount(), 2);
    } finally {
      await app.close();
    }
  });

  it("GET /api/scans/:id handles 404, ownership authorization, and derives scanners/findings", async () => {
    const app = await buildApp(clerkConfig());
    try {
      selectRowsResult = [];
      const missingRes = await app.inject({
        method: "GET",
        url: "/api/scans/nonexistent",
      });
      assert.equal(missingRes.statusCode, 404);
      assert.deepEqual(missingRes.json(), { error: "Scan not found" });

      selectRowsResult = [
        makeScanRow({
          id: "scan-anon",
          userId: null,
          rawResults: null,
        }),
      ];
      const anonView = await app.inject({
        method: "GET",
        url: "/api/scans/scan-anon",
      });
      assert.equal(anonView.statusCode, 200);
      const anonParsed = GetScanResponse.parse(anonView.json());
      assert.equal(anonParsed.scanners, null);
      assert.equal(anonParsed.findings, null);

      selectRowsResult = [
        makeScanRow({
          id: "scan-priv",
          userId: "user_owner",
          status: "complete",
          score: 72,
          riskLevel: "medium",
          rawResults: {
            gitleaks: { available: true, version: "8.26.0", findings: [] },
            trivy: { available: false, findings: [] },
            semgrep: { available: true, version: "1.90.0", findings: [] },
          },
        }),
      ];

      const unauthPriv = await app.inject({
        method: "GET",
        url: "/api/scans/scan-priv",
      });
      assert.equal(unauthPriv.statusCode, 404);

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_other",
        sessionClaims: {},
      }));
      const otherPriv = await app.inject({
        method: "GET",
        url: "/api/scans/scan-priv",
      });
      assert.equal(otherPriv.statusCode, 404);

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_owner",
        sessionClaims: {},
      }));
      const ownerRes = await app.inject({
        method: "GET",
        url: "/api/scans/scan-priv",
      });
      assert.equal(ownerRes.statusCode, 200);
      const parsed = GetScanResponse.parse(ownerRes.json());
      assert.deepEqual(parsed.scanners, {
        secrets: { tool: "gitleaks", available: true, version: "8.26.0" },
        dependencies: { tool: "heuristic", available: false, version: null },
        staticAnalysis: { tool: "semgrep", available: true, version: "1.90.0" },
      });
      assert.deepEqual(parsed.findings, {
        vulnerabilities: [],
        secrets: [],
        staticIssues: [],
      });
    } finally {
      await app.close();
    }
  });

  it("GET /api/scans/:id/debug enforces ownership and returns text/markdown report", async () => {
    const app = await buildApp(clerkConfig());
    try {
      selectRowsResult = [];
      const missing = await app.inject({
        method: "GET",
        url: "/api/scans/missing/debug",
      });
      assert.equal(missing.statusCode, 404);

      selectRowsResult = [
        makeScanRow({
          id: "scan-dbg",
          userId: "user_owner",
          repoFullName: "octocat/Hello-World",
          factors: [
            { key: "secrets_found", impact: 15 },
            { key: "static_issues", impact: 8 },
          ],
          signals: { gitleaksRisk: 0.42, staticIssues: 2 },
          rawResults: {
            gitleaks: { findings: [] },
            semgrep: { count: 3, findings: [] },
          },
        }),
      ];

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "stranger",
        sessionClaims: {},
      }));
      const forbidden = await app.inject({
        method: "GET",
        url: "/api/scans/scan-dbg/debug",
      });
      assert.equal(forbidden.statusCode, 404);

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_owner",
        sessionClaims: {},
      }));
      const okRes = await app.inject({
        method: "GET",
        url: "/api/scans/scan-dbg/debug",
      });
      assert.equal(okRes.statusCode, 200);
      assert.equal(
        okRes.headers["content-type"],
        "text/markdown; charset=utf-8",
      );
      assert.match(okRes.body, /RepoTrust Scan Confidence Debug Report/);
      assert.match(okRes.body, /octocat\/Hello-World/);
    } finally {
      await app.close();
    }
  });
});
