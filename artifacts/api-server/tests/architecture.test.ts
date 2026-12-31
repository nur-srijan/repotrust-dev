import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { UserTokenRow } from "@workspace/db";
import {
  computeScore,
  createScanConcurrency,
  parseRepoUrl,
  riskLevelFromScore,
} from "@workspace/scanner";
import {
  createMockDb,
  makeUserTokenRow,
  mockTables,
} from "./helpers/mock-db";

process.env.LOG_LEVEL = "silent";

let dbRow: UserTokenRow | null = null;
let dbSelectShouldThrow = false;

const mockDb = createMockDb({
  selectRows: async () => {
    if (dbSelectShouldThrow) {
      throw new Error("DB unavailable");
    }
    return dbRow ? [dbRow] : [];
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

const { loadConfig } = await import("../src/config");
const { createAuthAdapter, localAuthAdapter, clerkAuthAdapter, LOCAL_USER_ID } =
  await import("../src/auth");
const { validateGithubToken } = await import("../src/lib/github");

describe("loadConfig", () => {
  it("defaults to port 8080, local authMode when CLERK_SECRET_KEY is absent, and open CORS", () => {
    const cfg = loadConfig({});
    assert.equal(cfg.port, 8080);
    assert.equal(cfg.host, "0.0.0.0");
    assert.equal(cfg.authMode, "local");
    assert.equal(cfg.clerkPublishableKey, null);
    assert.equal(cfg.clerkSecretKey, null);
    assert.equal(cfg.clerkProxyUrl, null);
    assert.equal(cfg.corsOrigin, true);
    assert.equal(cfg.serveStatic, true);
    assert.equal(cfg.githubOAuthEnabled, false);
    assert.deepEqual(cfg.capabilities, {
      authMode: "local",
      clerkPublishableKey: null,
      clerkProxyUrl: null,
      githubOAuthEnabled: false,
      patEnabled: true,
    });
  });

  it("auto-selects clerk authMode when CLERK_SECRET_KEY is set and supports VITE_CLERK_* fallback", () => {
    const cfg = loadConfig({
      PORT: "9090",
      CLERK_SECRET_KEY: "sk_live_abc",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_live_abc",
      VITE_CLERK_PROXY_URL: "https://example.com/api/__clerk",
      TRUST_PROXY: "2",
      CORS_ORIGIN: "https://a.example.com, https://b.example.com",
      SERVE_STATIC: "false",
      STATIC_DIR: "custom/public",
      GITHUB_TOKEN: "ghp_env_fallback",
    });

    assert.equal(cfg.port, 9090);
    assert.equal(cfg.authMode, "clerk");
    assert.equal(cfg.clerkPublishableKey, "pk_live_abc");
    assert.equal(cfg.clerkProxyUrl, "https://example.com/api/__clerk");
    assert.equal(typeof cfg.trustProxy, "function");
    if (typeof cfg.trustProxy === "function") {
      assert.equal(cfg.trustProxy("127.0.0.1", 0), true);
      assert.equal(cfg.trustProxy("127.0.0.1", 1), true);
      assert.equal(cfg.trustProxy("127.0.0.1", 2), false);
    }
    assert.deepEqual(cfg.corsOrigin, [
      "https://a.example.com",
      "https://b.example.com",
    ]);
    assert.equal(cfg.serveStatic, false);
    assert.equal(cfg.staticDir, "custom/public");
    assert.equal(cfg.githubToken, "ghp_env_fallback");
  });

  it("parses TRUST_PROXY boolean/CIDR and CORS_ORIGIN=false, and rejects invalid PORT or AUTH_MODE", () => {
    assert.equal(loadConfig({ TRUST_PROXY: "true" }).trustProxy, true);
    assert.equal(loadConfig({ TRUST_PROXY: "false" }).trustProxy, false);
    assert.equal(loadConfig({ TRUST_PROXY: "0" }).trustProxy, false);
    assert.equal(
      loadConfig({ TRUST_PROXY: "10.0.0.0/8" }).trustProxy,
      "10.0.0.0/8",
    );
    assert.equal(loadConfig({ CORS_ORIGIN: "false" }).corsOrigin, false);

    assert.throws(() => loadConfig({ PORT: "not-a-port" }), /Invalid PORT/);
    assert.throws(() => loadConfig({ PORT: "-1" }), /Invalid PORT/);
    assert.throws(
      () => loadConfig({ AUTH_MODE: "oauth2" }),
      /Invalid AUTH_MODE/,
    );
  });
});

describe("AuthAdapter (local vs clerk)", () => {
  beforeEach(() => {
    dbRow = null;
    dbSelectShouldThrow = false;
  });

  it("createAuthAdapter returns localAuthAdapter or clerkAuthAdapter based on config.authMode", () => {
    assert.equal(createAuthAdapter(loadConfig({})), localAuthAdapter);
    assert.equal(
      createAuthAdapter(loadConfig({ AUTH_MODE: "clerk" })),
      clerkAuthAdapter,
    );
  });

  it("localAuthAdapter resolves DB token first, falls back to config.githubToken, and survives DB errors", async () => {
    const cfg = loadConfig({ GITHUB_TOKEN: "ghp_env_default" });

    assert.deepEqual(localAuthAdapter.authenticate({} as never), {
      userId: LOCAL_USER_ID,
      mode: "local",
    });

    dbRow = makeUserTokenRow({
      userId: LOCAL_USER_ID,
      githubToken: "ghp_db_override",
    });
    assert.equal(
      await localAuthAdapter.resolveGithubToken(null, cfg),
      "ghp_db_override",
    );

    dbRow = null;
    assert.equal(
      await localAuthAdapter.resolveGithubToken(LOCAL_USER_ID, cfg),
      "ghp_env_default",
    );

    dbSelectShouldThrow = true;
    assert.equal(
      await localAuthAdapter.resolveGithubToken(LOCAL_USER_ID, cfg),
      "ghp_env_default",
    );
  });

  it("clerkAuthAdapter resolves DB token only for non-null userId and ignores GITHUB_TOKEN env", async () => {
    const cfg = loadConfig({
      AUTH_MODE: "clerk",
      GITHUB_TOKEN: "ghp_should_not_leak",
    });

    assert.equal(await clerkAuthAdapter.resolveGithubToken(null, cfg), null);

    dbRow = makeUserTokenRow({ userId: "user_1", githubToken: "ghp_user_1" });
    assert.equal(
      await clerkAuthAdapter.resolveGithubToken("user_1", cfg),
      "ghp_user_1",
    );

    dbSelectShouldThrow = true;
    assert.equal(
      await clerkAuthAdapter.resolveGithubToken("user_1", cfg),
      null,
    );
  });
});

describe("validateGithubToken shared helper", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("supports custom missingScopeMessage for OAuth vs default PAT message", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": "read:user",
        },
      })) as typeof fetch;

    const defaultRes = await validateGithubToken("ghp_1234567890");
    assert.equal(defaultRes.ok, false);
    if (!defaultRes.ok) {
      assert.match(defaultRes.error, /Create a new one/);
    }

    const customRes = await validateGithubToken("ghp_1234567890", {
      missingScopeMessage: "Custom OAuth missing scope message",
    });
    assert.deepEqual(customRes, {
      ok: false,
      error: "Custom OAuth missing scope message",
    });
  });
});

describe("@workspace/scanner core domain exports", () => {
  it("parses GitHub repo URLs and shorthands cleanly", () => {
    assert.deepEqual(parseRepoUrl("octocat/Hello-World"), {
      owner: "octocat",
      repo: "Hello-World",
    });
    assert.deepEqual(
      parseRepoUrl("https://github.com/vercel/next.js.git"),
      { owner: "vercel", repo: "next.js" },
    );
    assert.equal(parseRepoUrl("https://gitlab.com/org/repo"), null);
    assert.equal(parseRepoUrl(""), null);
  });

  it("computes trust scores and risk levels deterministically", () => {
    const clean = computeScore({
      criticalVulns: 0,
      highVulns: 0,
      mediumVulns: 0,
      lowVulns: 0,
      secretsFound: 0,
      gitleaksRisk: 0,
      staticIssues: 0,
      outdatedDependenciesRatio: 0,
      busFactor: 4,
      contributorCount: 15,
      commitCount: 200,
      lastCommitDays: 2,
      ciPresent: true,
      hasReadme: true,
      hasLicense: true,
      primaryLanguage: "TypeScript",
      repoSizeKb: 500,
      stars: 1200,
      forks: 150,
      openIssues: 12,
    });
    assert.equal(clean.score, 100);
    assert.equal(clean.riskLevel, "low");
    assert.equal(riskLevelFromScore(clean.score), "low");
    assert.equal(riskLevelFromScore(20), "critical");
  });

  it("isolates concurrency limiter instances", () => {
    const limiter = createScanConcurrency({ maxConcurrent: 1 });
    assert.equal(limiter.getMaxConcurrentScans(), 1);
    assert.equal(limiter.getActiveScanCount(), 0);
    assert.equal(limiter.tryAcquireScanSlot(), true);
    assert.equal(limiter.tryAcquireScanSlot(), false);
    limiter.releaseScanSlot();
    assert.equal(limiter.getActiveScanCount(), 0);
  });
});
