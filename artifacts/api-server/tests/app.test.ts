import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  GetCapabilitiesResponse,
  HealthCheckResponse,
} from "@workspace/api-zod";
import { createMockDb, makeScanRow, mockTables } from "./helpers/mock-db";

process.env.LOG_LEVEL = "silent";

const mockGetAuth = mock.fn<(req: FastifyRequest) => unknown>(() => ({
  userId: null,
  sessionClaims: {},
}));
const mockClerkPlugin = mock.fn(async () => {});

let dbShouldThrow = false;

const mockDb = createMockDb({
  selectRows: async () => {
    if (dbShouldThrow) {
      throw new Error("Simulated database failure");
    }
    return [makeScanRow({ id: "scan-1" })];
  },
  insertReturning: async (_table, values) => [
    makeScanRow({
      id: String(values.id),
      userId: (values.userId as string | null) ?? null,
      repoUrl: String(values.repoUrl),
      repoFullName: String(values.repoFullName),
    }),
  ],
});

const proxyHits: string[] = [];
const mockCreateProxyMiddleware = mock.fn(() => {
  return (
    req: IncomingMessage,
    res: ServerResponse,
    _cb: (err?: unknown) => void,
  ) => {
    proxyHits.push(req.url ?? "");
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ proxied: true, url: req.url }));
  };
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
    clerkPlugin: mockClerkPlugin,
  },
});

mock.module("http-proxy-middleware", {
  namedExports: {
    createProxyMiddleware: mockCreateProxyMiddleware,
  },
});

mock.module("../src/lib/scan-runner", {
  namedExports: {
    runScanJob: async () => {},
    createInProcessScanDispatcher: () => ({
      dispatch() {},
    }),
  },
});

const { buildApp } = await import("../src/app");
const { loadConfig } = await import("../src/config");

describe("Fastify app integration (health, capabilities, CORS, parsing, SPA fallback, proxy, errors)", () => {
  const originalEnv = { ...process.env };
  const originalCwd = process.cwd();

  beforeEach(() => {
    dbShouldThrow = false;
    proxyHits.length = 0;
    mockClerkPlugin.mock.resetCalls();
    mockCreateProxyMiddleware.mock.resetCalls();
    mockGetAuth.mock.mockImplementation(() => ({
      userId: null,
      sessionClaims: {},
    }));
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    process.chdir(originalCwd);
  });

  it("buildApp() returns a FastifyInstance and GET /api/healthz validates via HealthCheckResponse", async () => {
    const app: FastifyInstance = await buildApp(loadConfig({}));
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/healthz",
      });
      assert.equal(res.statusCode, 200);
      const body = HealthCheckResponse.parse(res.json());
      assert.deepEqual(body, { status: "ok" });
    } finally {
      await app.close();
    }
  });

  it("GET /api/capabilities reflects local vs clerk mode and omits Clerk plugin in local mode", async () => {
    const localApp = await buildApp(loadConfig({}));
    try {
      assert.equal(mockClerkPlugin.mock.callCount(), 0);
      const res = await localApp.inject({
        method: "GET",
        url: "/api/capabilities",
      });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(GetCapabilitiesResponse.parse(res.json()), {
        authMode: "local",
        clerkPublishableKey: null,
        clerkProxyUrl: null,
        githubOAuthEnabled: false,
        patEnabled: true,
      });
    } finally {
      await localApp.close();
    }

    const clerkApp = await buildApp(
      loadConfig({
        CLERK_SECRET_KEY: "sk_test_123",
        CLERK_PUBLISHABLE_KEY: "pk_test_123",
        CLERK_PROXY_URL: "https://app.example.com/api/__clerk",
        GITHUB_CLIENT_ID: "cid",
        GITHUB_CLIENT_SECRET: "csec",
        GITHUB_OAUTH_STATE_SECRET: "ssec",
        APP_URL: "https://app.example.com",
      }),
    );
    try {
      assert.equal(mockClerkPlugin.mock.callCount(), 1);
      const res = await clerkApp.inject({
        method: "GET",
        url: "/api/capabilities",
      });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(GetCapabilitiesResponse.parse(res.json()), {
        authMode: "clerk",
        clerkPublishableKey: "pk_test_123",
        clerkProxyUrl: "https://app.example.com/api/__clerk",
        githubOAuthEnabled: true,
        patEnabled: true,
      });
    } finally {
      await clerkApp.close();
    }
  });

  it("sets CORS headers on preflight OPTIONS and API responses, and respects CORS_ORIGIN", async () => {
    const app = await buildApp(loadConfig({}));
    try {
      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/healthz",
        headers: {
          origin: "https://repotrust.example.com",
          "access-control-request-method": "POST",
        },
      });
      assert.equal(preflight.statusCode, 204);
      assert.equal(
        preflight.headers["access-control-allow-origin"],
        "https://repotrust.example.com",
      );
      assert.equal(preflight.headers["access-control-allow-credentials"], "true");

      const getRes = await app.inject({
        method: "GET",
        url: "/api/healthz",
        headers: { origin: "https://repotrust.example.com" },
      });
      assert.equal(getRes.statusCode, 200);
      assert.equal(
        getRes.headers["access-control-allow-origin"],
        "https://repotrust.example.com",
      );
      assert.equal(getRes.headers["access-control-allow-credentials"], "true");
    } finally {
      await app.close();
    }

    const restrictedApp = await buildApp(
      loadConfig({ CORS_ORIGIN: "https://a.example.com,https://b.example.com" }),
    );
    try {
      const disallowed = await restrictedApp.inject({
        method: "GET",
        url: "/api/healthz",
        headers: { origin: "https://evil.example.com" },
      });
      assert.equal(disallowed.statusCode, 200);
      assert.equal(disallowed.headers["access-control-allow-origin"], undefined);

      const allowed = await restrictedApp.inject({
        method: "GET",
        url: "/api/healthz",
        headers: { origin: "https://b.example.com" },
      });
      assert.equal(allowed.statusCode, 200);
      assert.equal(
        allowed.headers["access-control-allow-origin"],
        "https://b.example.com",
      );
    } finally {
      await restrictedApp.close();
    }
  });

  it("parses JSON and urlencoded bodies and rejects malformed JSON with 400", async () => {
    const app = await buildApp(loadConfig({}));
    try {
      const urlencodedRes = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-forwarded-for": "198.51.100.201",
        },
        payload: "repoUrl=https%3A%2F%2Fgithub.com%2Foctocat%2FHello-World",
      });
      assert.equal(urlencodedRes.statusCode, 201);
      assert.equal(urlencodedRes.json().repoFullName, "octocat/Hello-World");

      const invalidJsonRes = await app.inject({
        method: "POST",
        url: "/api/scans",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.202",
        },
        payload: "{invalid json",
      });
      assert.equal(invalidJsonRes.statusCode, 400);
    } finally {
      await app.close();
    }
  });

  it("returns 404 JSON in API-only mode for unknown /api and non-/api routes", async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "repotrust-api-only-"));
    try {
      process.chdir(emptyDir);
      const app = await buildApp(loadConfig({}));
      try {
        const apiNotFound = await app.inject({
          method: "GET",
          url: "/api/does-not-exist",
        });
        assert.equal(apiNotFound.statusCode, 404);
        assert.equal(apiNotFound.json().statusCode, 404);

        const webNotFound = await app.inject({
          method: "GET",
          url: "/dashboard",
        });
        assert.equal(webNotFound.statusCode, 404);
      } finally {
        await app.close();
      }
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("serves static assets and SPA index.html fallback while keeping /api 404 JSON, and respects SERVE_STATIC=false", async () => {
    const spaRoot = fs.mkdtempSync(path.join(os.tmpdir(), "repotrust-spa-"));
    const publicDir = path.join(spaRoot, "artifacts/repotrust-web/dist/public");
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(
      path.join(publicDir, "index.html"),
      "<!doctype html><html><body>SPA SHELL</body></html>",
    );
    fs.writeFileSync(path.join(publicDir, "hello.txt"), "static asset ok");

    try {
      process.chdir(spaRoot);
      const app = await buildApp(loadConfig({}));
      try {
        const assetRes = await app.inject({
          method: "GET",
          url: "/hello.txt",
        });
        assert.equal(assetRes.statusCode, 200);
        assert.equal(assetRes.body, "static asset ok");

        const spaGet = await app.inject({
          method: "GET",
          url: "/settings/github",
        });
        assert.equal(spaGet.statusCode, 200);
        assert.match(spaGet.headers["content-type"] ?? "", /text\/html/);
        assert.match(spaGet.body, /SPA SHELL/);

        const spaHead = await app.inject({
          method: "HEAD",
          url: "/scans/abc-123",
        });
        assert.equal(spaHead.statusCode, 200);

        const apiMissing = await app.inject({
          method: "GET",
          url: "/api/nonexistent?foo=1",
        });
        assert.equal(apiMissing.statusCode, 404);
        assert.deepEqual(apiMissing.json(), {
          message: "Route GET:/api/nonexistent?foo=1 not found",
          error: "Not Found",
          statusCode: 404,
        });

        const nonGetMissing = await app.inject({
          method: "POST",
          url: "/settings/github",
        });
        assert.equal(nonGetMissing.statusCode, 404);
        assert.equal(nonGetMissing.json().error, "Not Found");
      } finally {
        await app.close();
      }

      const apiOnlyApp = await buildApp(loadConfig({ SERVE_STATIC: "false" }));
      try {
        const spaDisabled = await apiOnlyApp.inject({
          method: "GET",
          url: "/settings/github",
        });
        assert.equal(spaDisabled.statusCode, 404);
      } finally {
        await apiOnlyApp.close();
      }
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(spaRoot, { recursive: true, force: true });
    }
  });

  it("mounts Clerk proxy onRequest before body parsing in production clerk mode", async () => {
    process.env.NODE_ENV = "production";
    process.env.CLERK_SECRET_KEY = "sk_test_proxy_secret";

    const app = await buildApp(
      loadConfig({
        NODE_ENV: "production",
        AUTH_MODE: "clerk",
        CLERK_SECRET_KEY: "sk_test_proxy_secret",
      }),
    );
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/__clerk/v1/client",
        headers: { "content-type": "application/json" },
        payload: "raw-non-json-stream-bytes",
      });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json(), {
        proxied: true,
        url: "/api/__clerk/v1/client",
      });
      assert.deepEqual(proxyHits, ["/api/__clerk/v1/client"]);
    } finally {
      await app.close();
    }
  });

  it("returns 500 JSON when an unhandled error occurs in a route", async () => {
    dbShouldThrow = true;
    const app = await buildApp(loadConfig({}));
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/scans/scan-1",
      });
      assert.equal(res.statusCode, 500);
      const json = res.json();
      assert.equal(json.statusCode, 500);
      assert.equal(json.message, "Simulated database failure");
    } finally {
      await app.close();
    }
  });
});
