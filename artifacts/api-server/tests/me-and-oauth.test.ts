import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { FastifyRequest } from "fastify";
import type { UserTokenRow } from "@workspace/db";
import {
  GetMyGithubTokenResponse,
  SetMyGithubTokenResponse,
} from "@workspace/api-zod";
import {
  createMockDb,
  makeUserTokenRow,
  mockTables,
} from "./helpers/mock-db";

process.env.LOG_LEVEL = "silent";

const mockGetAuth = mock.fn<(req: FastifyRequest) => unknown>(() => ({
  userId: null,
  sessionClaims: {},
}));

let tokenRow: UserTokenRow | null = null;
const upsertedTokens: Array<Record<string, unknown>> = [];
const deletedCalls: number[] = [];

const mockDb = createMockDb({
  selectRows: async () => (tokenRow ? [tokenRow] : []),
  onConflictUpdate: async (_table, values) => {
    upsertedTokens.push(values);
    tokenRow = makeUserTokenRow({
      userId: String(values.userId),
      githubToken: String(values.githubToken),
      githubLogin: String(values.githubLogin),
      createdAt: values.createdAt as Date,
      updatedAt: values.updatedAt as Date,
    });
  },
  deleteWhere: async () => {
    deletedCalls.push(1);
    tokenRow = null;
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

const { buildApp } = await import("../src/app");
const { loadConfig } = await import("../src/config");

const clerkConfig = (extra: Record<string, string> = {}) =>
  loadConfig({
    AUTH_MODE: "clerk",
    CLERK_SECRET_KEY: "sk_test_me_oauth",
    ...extra,
  });

const oauthEnv = {
  GITHUB_CLIENT_ID: "gh_client_123",
  GITHUB_CLIENT_SECRET: "gh_secret_123",
  GITHUB_OAUTH_STATE_SECRET: "state_hmac_secret",
  APP_URL: "https://repotrust.app/",
};

describe("/api/me/github-token and /api/auth/github/* routes", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    tokenRow = null;
    upsertedTokens.length = 0;
    deletedCalls.length = 0;
    mockGetAuth.mock.mockImplementation(() => ({
      userId: null,
      sessionClaims: {},
    }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("GET /api/me/github-token works in local mode without Clerk and enforces auth in clerk mode", async () => {
    const localApp = await buildApp(loadConfig({}));
    try {
      tokenRow = makeUserTokenRow({ userId: "local", githubLogin: "selfhost" });
      const localRes = await localApp.inject({
        method: "GET",
        url: "/api/me/github-token",
      });
      assert.equal(localRes.statusCode, 200);
      assert.equal(localRes.json().connected, true);
      assert.equal(localRes.json().githubLogin, "selfhost");
    } finally {
      await localApp.close();
    }

    tokenRow = null;
    const app = await buildApp(clerkConfig());
    try {
      const unauth = await app.inject({
        method: "GET",
        url: "/api/me/github-token",
      });
      assert.equal(unauth.statusCode, 401);

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_1",
        sessionClaims: {},
      }));
      const empty = await app.inject({
        method: "GET",
        url: "/api/me/github-token",
      });
      assert.equal(empty.statusCode, 200);
      assert.deepEqual(GetMyGithubTokenResponse.parse(empty.json()), {
        connected: false,
        githubLogin: null,
        updatedAt: null,
      });

      tokenRow = makeUserTokenRow();
      const connected = await app.inject({
        method: "GET",
        url: "/api/me/github-token",
      });
      assert.equal(connected.statusCode, 200);
      const parsed = GetMyGithubTokenResponse.parse(connected.json());
      assert.equal(parsed.connected, true);
      assert.equal(parsed.githubLogin, "octocat");
      assert.equal("githubToken" in connected.json(), false);
    } finally {
      await app.close();
    }
  });

  it("PUT /api/me/github-token validates body, GitHub API errors, scope checks, and upserts valid tokens", async () => {
    mockGetAuth.mock.mockImplementation(() => ({
      userId: "user_1",
      sessionClaims: {},
    }));
    const app = await buildApp(clerkConfig());
    try {
      const invalidBody = await app.inject({
        method: "PUT",
        url: "/api/me/github-token",
        payload: { token: "short" },
      });
      assert.equal(invalidBody.statusCode, 400);
      assert.deepEqual(invalidBody.json(), { error: "Invalid request body" });

      globalThis.fetch = (async () =>
        new Response(null, { status: 401 })) as typeof fetch;
      const gh401 = await app.inject({
        method: "PUT",
        url: "/api/me/github-token",
        payload: { token: "ghp_valid_length_token" },
      });
      assert.equal(gh401.statusCode, 400);
      assert.match(gh401.json().error, /GitHub rejected this token/);

      globalThis.fetch = (async () =>
        new Response(null, { status: 500 })) as typeof fetch;
      const gh500 = await app.inject({
        method: "PUT",
        url: "/api/me/github-token",
        payload: { token: "ghp_valid_length_token" },
      });
      assert.equal(gh500.statusCode, 400);
      assert.equal(
        gh500.json().error,
        "GitHub returned an unexpected status (500).",
      );

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch;
      const noLogin = await app.inject({
        method: "PUT",
        url: "/api/me/github-token",
        payload: { token: "ghp_valid_length_token" },
      });
      assert.equal(noLogin.statusCode, 400);
      assert.equal(noLogin.json().error, "GitHub did not return a user login.");

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ login: "octocat" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-oauth-scopes": "read:user",
          },
        })) as typeof fetch;
      const missingScope = await app.inject({
        method: "PUT",
        url: "/api/me/github-token",
        payload: { token: "ghp_valid_length_token" },
      });
      assert.equal(missingScope.statusCode, 400);
      assert.match(missingScope.json().error, /missing the `repo` scope/);

      globalThis.fetch = (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch;
      const netErr = await app.inject({
        method: "PUT",
        url: "/api/me/github-token",
        payload: { token: "ghp_valid_length_token" },
      });
      assert.equal(netErr.statusCode, 400);
      assert.match(netErr.json().error, /Could not reach GitHub/);

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ login: "octocat" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch;
      const ok = await app.inject({
        method: "PUT",
        url: "/api/me/github-token",
        payload: { token: "  github_pat_1234567890  " },
      });
      assert.equal(ok.statusCode, 200);
      const parsed = SetMyGithubTokenResponse.parse(ok.json());
      assert.equal(parsed.connected, true);
      assert.equal(parsed.githubLogin, "octocat");
      assert.equal(upsertedTokens[0].githubToken, "github_pat_1234567890");
    } finally {
      await app.close();
    }
  });

  it("DELETE /api/me/github-token requires auth in clerk mode and returns 204 empty response", async () => {
    const app = await buildApp(clerkConfig());
    try {
      const unauth = await app.inject({
        method: "DELETE",
        url: "/api/me/github-token",
      });
      assert.equal(unauth.statusCode, 401);

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_1",
        sessionClaims: {},
      }));
      const res = await app.inject({
        method: "DELETE",
        url: "/api/me/github-token",
      });
      assert.equal(res.statusCode, 204);
      assert.equal(res.body, "");
      assert.equal(deletedCalls.length, 1);
    } finally {
      await app.close();
    }
  });

  it("GET /api/auth/github/start enforces auth, 503 when unconfigured, and 302 redirect when configured", async () => {
    const unconfiguredApp = await buildApp(clerkConfig());
    try {
      const unauth = await unconfiguredApp.inject({
        method: "GET",
        url: "/api/auth/github/start",
      });
      assert.equal(unauth.statusCode, 401);

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_oauth_1",
        sessionClaims: {},
      }));
      const unconfigured = await unconfiguredApp.inject({
        method: "GET",
        url: "/api/auth/github/start",
      });
      assert.equal(unconfigured.statusCode, 503);
      assert.deepEqual(unconfigured.json(), {
        error: "GitHub OAuth is not configured on this server.",
      });
    } finally {
      await unconfiguredApp.close();
    }

    const configuredApp = await buildApp(clerkConfig(oauthEnv));
    try {
      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_oauth_1",
        sessionClaims: {},
      }));
      const startRes = await configuredApp.inject({
        method: "GET",
        url: "/api/auth/github/start",
      });
      assert.equal(startRes.statusCode, 302);
      const location = new URL(String(startRes.headers.location));
      assert.equal(
        `${location.origin}${location.pathname}`,
        "https://github.com/login/oauth/authorize",
      );
      assert.equal(location.searchParams.get("client_id"), "gh_client_123");
      assert.equal(
        location.searchParams.get("redirect_uri"),
        "https://repotrust.app/api/auth/github/callback",
      );
      assert.equal(location.searchParams.get("scope"), "repo read:user");
      assert.ok(location.searchParams.get("state")?.includes("."));
    } finally {
      await configuredApp.close();
    }
  });

  it("GET /api/auth/github/callback handles errors and completes round-trip OAuth flow", async () => {
    const unconfiguredApp = await buildApp(clerkConfig());
    try {
      const notConfigured = await unconfiguredApp.inject({
        method: "GET",
        url: "/api/auth/github/callback",
      });
      assert.equal(notConfigured.statusCode, 302);
      assert.equal(
        notConfigured.headers.location,
        "/settings?github=error&reason=not_configured",
      );
    } finally {
      await unconfiguredApp.close();
    }

    const app = await buildApp(clerkConfig(oauthEnv));
    try {
      const denied = await app.inject({
        method: "GET",
        url: "/api/auth/github/callback?error=access_denied",
      });
      assert.equal(denied.statusCode, 302);
      assert.equal(
        denied.headers.location,
        "https://repotrust.app/settings?github=cancelled",
      );

      const missingParams = await app.inject({
        method: "GET",
        url: "/api/auth/github/callback?code=abc",
      });
      assert.equal(missingParams.statusCode, 302);
      assert.equal(
        missingParams.headers.location,
        "https://repotrust.app/settings?github=error&reason=missing_params",
      );

      const badState = await app.inject({
        method: "GET",
        url: "/api/auth/github/callback?code=abc&state=tampered.sig",
      });
      assert.equal(badState.statusCode, 302);
      assert.equal(
        badState.headers.location,
        "https://repotrust.app/settings?github=error&reason=invalid_state",
      );

      const noDotState = await app.inject({
        method: "GET",
        url: "/api/auth/github/callback?code=abc&state=nodot",
      });
      assert.equal(noDotState.statusCode, 302);
      assert.equal(
        noDotState.headers.location,
        "https://repotrust.app/settings?github=error&reason=invalid_state",
      );

      const { createHmac } = await import("node:crypto");
      const expiredPayload = Buffer.from(
        JSON.stringify({ userId: "u1", exp: Date.now() - 1000 }),
      );
      const expiredSig = createHmac("sha256", "state_hmac_secret")
        .update(expiredPayload)
        .digest();
      const expiredState = `${expiredPayload.toString("base64url")}.${expiredSig.toString("base64url")}`;
      const expiredRes = await app.inject({
        method: "GET",
        url: `/api/auth/github/callback?code=abc&state=${encodeURIComponent(expiredState)}`,
      });
      assert.equal(expiredRes.statusCode, 302);
      assert.equal(
        expiredRes.headers.location,
        "https://repotrust.app/settings?github=error&reason=invalid_state",
      );

      mockGetAuth.mock.mockImplementation(() => ({
        userId: "user_oauth_roundtrip",
        sessionClaims: {},
      }));
      const startRes = await app.inject({
        method: "GET",
        url: "/api/auth/github/start",
      });
      const validState = new URL(
        String(startRes.headers.location),
      ).searchParams.get("state")!;

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: "bad_verification_code" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch;
      const badExchange = await app.inject({
        method: "GET",
        url: `/api/auth/github/callback?code=bad&state=${encodeURIComponent(validState)}`,
      });
      assert.equal(badExchange.statusCode, 302);
      assert.equal(
        badExchange.headers.location,
        "https://repotrust.app/settings?github=error&reason=token_exchange_failed",
      );

      globalThis.fetch = (async () => {
        throw new Error("network down");
      }) as typeof fetch;
      const netErr = await app.inject({
        method: "GET",
        url: `/api/auth/github/callback?code=ok&state=${encodeURIComponent(validState)}`,
      });
      assert.equal(netErr.statusCode, 302);
      assert.equal(
        netErr.headers.location,
        "https://repotrust.app/settings?github=error&reason=network_error",
      );

      globalThis.fetch = (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes("login/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "gho_abc123" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ login: "octocat" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-oauth-scopes": "read:user",
          },
        });
      }) as typeof fetch;
      const invalidScope = await app.inject({
        method: "GET",
        url: `/api/auth/github/callback?code=ok&state=${encodeURIComponent(validState)}`,
      });
      assert.equal(invalidScope.statusCode, 302);
      assert.equal(
        invalidScope.headers.location,
        "https://repotrust.app/settings?github=error&reason=token_invalid",
      );

      globalThis.fetch = (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes("login/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "gho_valid_tok" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ login: "octocat" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-oauth-scopes": "repo, read:user",
          },
        });
      }) as typeof fetch;
      const success = await app.inject({
        method: "GET",
        url: `/api/auth/github/callback?code=ok&state=${encodeURIComponent(validState)}`,
      });
      assert.equal(success.statusCode, 302);
      assert.equal(
        success.headers.location,
        "https://repotrust.app/settings?github=connected",
      );
      assert.equal(upsertedTokens.at(-1)?.userId, "user_oauth_roundtrip");
      assert.equal(upsertedTokens.at(-1)?.githubToken, "gho_valid_tok");
      assert.equal(upsertedTokens.at(-1)?.githubLogin, "octocat");
    } finally {
      await app.close();
    }
  });
});
