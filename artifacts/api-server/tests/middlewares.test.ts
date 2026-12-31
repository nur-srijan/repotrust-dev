import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";

const mockGetAuth = mock.fn<(req: FastifyRequest) => unknown>();

interface CapturedProxyOpts {
  target?: string;
  changeOrigin?: boolean;
  pathRewrite?: (path: string) => string;
  on?: {
    proxyReq?: (
      proxyReq: { setHeader: (k: string, v: string) => void },
      req: IncomingMessage,
    ) => void;
  };
}

interface CapturedProxyCall {
  req: IncomingMessage;
  res: ServerResponse;
  cb: (err?: unknown) => void;
}

const capturedProxyOpts: CapturedProxyOpts[] = [];
const capturedProxyCalls: CapturedProxyCall[] = [];

const mockCreateProxyMiddleware = mock.fn((opts: CapturedProxyOpts) => {
  capturedProxyOpts.push(opts);
  return (
    req: IncomingMessage,
    res: ServerResponse,
    cb: (err?: unknown) => void,
  ) => {
    capturedProxyCalls.push({ req, res, cb });
  };
});

mock.module("@clerk/fastify", {
  namedExports: {
    getAuth: mockGetAuth,
    clerkPlugin: async () => {},
  },
});

mock.module("http-proxy-middleware", {
  namedExports: {
    createProxyMiddleware: mockCreateProxyMiddleware,
  },
});

const { requireAuth, optionalAuth } = await import(
  "../src/middlewares/requireAuth"
);
const { createRateLimiter } = await import("../src/middlewares/rate-limit");
const { CLERK_PROXY_PATH, clerkProxyMiddleware } = await import(
  "../src/middlewares/clerkProxyMiddleware"
);

describe("requireAuth and optionalAuth middlewares", () => {
  beforeEach(() => {
    mockGetAuth.mock.resetCalls();
  });

  it("rejects with 401 when unauthenticated", async () => {
    mockGetAuth.mock.mockImplementation(() => ({
      userId: null,
      sessionClaims: {},
    }));

    const app = Fastify();
    app.decorateRequest("userId", undefined);
    app.get("/protected", { preHandler: requireAuth }, async (req) => ({
      userId: req.userId,
    }));

    const res = await app.inject({ method: "GET", url: "/protected" });
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.json(), { error: "Unauthorized" });
    await app.close();
  });

  it("prefers sessionClaims.userId over auth.userId in requireAuth", async () => {
    mockGetAuth.mock.mockImplementation(() => ({
      userId: "clerk_user_fallback",
      sessionClaims: { userId: "claim_user_123" },
    }));

    const app = Fastify();
    app.decorateRequest("userId", undefined);
    app.get("/protected", { preHandler: requireAuth }, async (req) => ({
      userId: req.userId,
    }));

    const res = await app.inject({ method: "GET", url: "/protected" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { userId: "claim_user_123" });
    await app.close();
  });

  it("falls back to auth.userId when sessionClaims.userId is absent", async () => {
    mockGetAuth.mock.mockImplementation(() => ({
      userId: "clerk_user_456",
      sessionClaims: {},
    }));

    const app = Fastify();
    app.decorateRequest("userId", undefined);
    app.get("/protected", { preHandler: requireAuth }, async (req) => ({
      userId: req.userId,
    }));

    const res = await app.inject({ method: "GET", url: "/protected" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { userId: "clerk_user_456" });
    await app.close();
  });

  it("optionalAuth allows unauthenticated requests with undefined userId", async () => {
    mockGetAuth.mock.mockImplementation(() => null);

    const app = Fastify();
    app.decorateRequest("userId", undefined);
    app.get("/public", { preHandler: optionalAuth }, async (req) => ({
      userId: req.userId ?? null,
    }));

    const res = await app.inject({ method: "GET", url: "/public" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { userId: null });
    await app.close();
  });

  it("optionalAuth populates request.userId when authenticated", async () => {
    mockGetAuth.mock.mockImplementation(() => ({
      userId: "clerk_opt_1",
      sessionClaims: {},
    }));

    const app = Fastify();
    app.decorateRequest("userId", undefined);
    app.get("/public", { preHandler: optionalAuth }, async (req) => ({
      userId: req.userId ?? null,
    }));

    const res = await app.inject({ method: "GET", url: "/public" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { userId: "clerk_opt_1" });
    await app.close();
  });
});

describe("createRateLimiter middleware", () => {
  beforeEach(() => {
    mock.timers.enable({
      apis: ["Date", "setInterval"],
      now: new Date("2026-01-01T00:00:00Z"),
    });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it("sets rate limit headers, enforces sliding window 429, isolates IPs, purges stale buckets, and resets after windowMs", async () => {
    const limiter = createRateLimiter({
      windowMs: 10_000,
      max: 2,
      message: "Custom rate limit exceeded",
    });

    const app = Fastify({
      trustProxy: (_addr: string, hop: number) => hop < 1,
    });
    app.post("/limited", { preHandler: limiter }, async () => ({ ok: true }));

    const r1 = await app.inject({
      method: "POST",
      url: "/limited",
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.headers["x-ratelimit-limit"], "2");
    assert.equal(r1.headers["x-ratelimit-remaining"], "1");

    const r2 = await app.inject({
      method: "POST",
      url: "/limited",
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.headers["x-ratelimit-limit"], "2");
    assert.equal(r2.headers["x-ratelimit-remaining"], "0");

    const r3 = await app.inject({
      method: "POST",
      url: "/limited",
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(r3.statusCode, 429);
    assert.equal(r3.headers["retry-after"], "10");
    assert.equal(r3.headers["x-ratelimit-remaining"], "0");
    assert.deepEqual(r3.json(), {
      error: "Custom rate limit exceeded",
      retryAfterSeconds: 10,
    });

    // Different client IP has its own bucket
    const otherIp = await app.inject({
      method: "POST",
      url: "/limited",
      headers: { "x-forwarded-for": "203.0.113.99" },
    });
    assert.equal(otherIp.statusCode, 200);
    assert.equal(otherIp.headers["x-ratelimit-remaining"], "1");

    // Advance past purgeIntervalMs (60_000ms) so stale buckets are purged too
    mock.timers.tick(60_001);

    const r4 = await app.inject({
      method: "POST",
      url: "/limited",
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(r4.statusCode, 200);
    assert.equal(r4.headers["x-ratelimit-remaining"], "1");

    await app.close();
  });

  it("supports custom keyGenerator and default error message", async () => {
    const limiter = createRateLimiter({
      windowMs: 5_000,
      max: 1,
      keyGenerator: (req) => String(req.headers["x-api-key"] ?? "anon"),
    });

    const app = Fastify();
    app.get("/k", { preHandler: limiter }, async () => ({ ok: true }));

    const okRes = await app.inject({
      method: "GET",
      url: "/k",
      headers: { "x-api-key": "key-1" },
    });
    assert.equal(okRes.statusCode, 200);

    const blockedRes = await app.inject({
      method: "GET",
      url: "/k",
      headers: { "x-api-key": "key-1" },
    });
    assert.equal(blockedRes.statusCode, 429);
    assert.deepEqual(blockedRes.json(), {
      error: "Too many requests. Please slow down and try again shortly.",
      retryAfterSeconds: 5,
    });

    await app.close();
  });
});

describe("clerkProxyMiddleware hook", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    mockCreateProxyMiddleware.mock.resetCalls();
    capturedProxyOpts.length = 0;
    capturedProxyCalls.length = 0;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("is a no-op outside production", async () => {
    process.env.NODE_ENV = "test";
    process.env.CLERK_SECRET_KEY = "sk_test_123";

    const hook = clerkProxyMiddleware();
    assert.equal(mockCreateProxyMiddleware.mock.callCount(), 0);

    const hijack = mock.fn();
    await hook.call(
      {} as never,
      { url: `${CLERK_PROXY_PATH}/v1/client` } as FastifyRequest,
      { hijack } as unknown as FastifyReply,
    );
    assert.equal(hijack.mock.callCount(), 0);
  });

  it("is a no-op in production when CLERK_SECRET_KEY is missing", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.CLERK_SECRET_KEY;

    const hook = clerkProxyMiddleware();
    assert.equal(mockCreateProxyMiddleware.mock.callCount(), 0);

    const hijack = mock.fn();
    await hook.call(
      {} as never,
      { url: `${CLERK_PROXY_PATH}/v1/client` } as FastifyRequest,
      { hijack } as unknown as FastifyReply,
    );
    assert.equal(hijack.mock.callCount(), 0);
  });

  it("hijacks /api/__clerk requests in production and forwards Clerk headers", async () => {
    process.env.NODE_ENV = "production";
    process.env.CLERK_SECRET_KEY = "sk_live_secret";

    const hook = clerkProxyMiddleware();
    assert.equal(mockCreateProxyMiddleware.mock.callCount(), 1);

    const opts = capturedProxyOpts[0];
    assert.equal(opts.target, "https://frontend-api.clerk.dev");
    assert.equal(opts.changeOrigin, true);
    assert.equal(
      opts.pathRewrite?.("/api/__clerk/v1/client?foo=bar"),
      "/v1/client?foo=bar",
    );
    assert.equal(opts.pathRewrite?.("/api/__clerk"), "");

    // Non-matching path is ignored
    const nonMatchingHijack = mock.fn();
    await hook.call(
      {} as never,
      { url: "/api/__clerk_other/foo" } as FastifyRequest,
      { hijack: nonMatchingHijack } as unknown as FastifyReply,
    );
    assert.equal(nonMatchingHijack.mock.callCount(), 0);

    // Matching path hijacks and delegates raw streams
    const rawReq = {
      headers: {
        host: "app.example.com",
        "x-forwarded-proto": "https",
        "x-forwarded-for": "198.51.100.7, 10.0.0.1",
      },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as IncomingMessage;

    const endMock = mock.fn();
    const rawRes = {
      headersSent: false,
      writableEnded: false,
      statusCode: 200,
      end: endMock,
    } as unknown as ServerResponse;

    const hijack = mock.fn();
    await hook.call(
      {} as never,
      { url: "/api/__clerk/v1/environment?x=1", raw: rawReq } as FastifyRequest,
      { hijack, raw: rawRes } as unknown as FastifyReply,
    );

    assert.equal(hijack.mock.callCount(), 1);
    assert.equal(capturedProxyCalls.length, 1);
    assert.equal(capturedProxyCalls[0].req, rawReq);
    assert.equal(capturedProxyCalls[0].res, rawRes);

    // Verify proxyReq header injection
    const setHeader = mock.fn<(k: string, v: string) => void>();
    opts.on?.proxyReq?.({ setHeader }, rawReq);
    assert.deepEqual(
      setHeader.mock.calls.map((c) => c.arguments),
      [
        ["Clerk-Proxy-Url", "https://app.example.com/api/__clerk"],
        ["Clerk-Secret-Key", "sk_live_secret"],
        ["X-Forwarded-For", "198.51.100.7"],
      ],
    );

    // Verify proxy error callback sets 502 Bad Gateway
    capturedProxyCalls[0].cb(new Error("upstream error"));
    assert.equal(rawRes.statusCode, 502);
    assert.equal(endMock.mock.callCount(), 1);
    assert.deepEqual(endMock.mock.calls[0].arguments, ["Bad Gateway"]);
  });
});
