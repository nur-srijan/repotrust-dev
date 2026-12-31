import type { FastifyPluginAsync } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db, userTokensTable } from "@workspace/db";
import type { ErrorResponse } from "@workspace/api-zod";
import { validateGithubToken } from "../lib/github";
import { requireAuth } from "../middlewares/requireAuth";
import { logger } from "../lib/logger";

// ---------------------------------------------------------------------------
// Stateless CSRF state token
// State = base64url(payload) + "." + base64url(hmac)
// Payload = { userId, exp }
// ---------------------------------------------------------------------------

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OAUTH_MISSING_SCOPE_MSG =
  "The GitHub OAuth token is missing the `repo` scope. Ensure your GitHub App requests `repo`.";

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function fromB64url(s: string): Buffer {
  return Buffer.from(s, "base64url");
}

function makeStateToken(userId: string, secret: string): string {
  const payload = Buffer.from(
    JSON.stringify({ userId, exp: Date.now() + STATE_TTL_MS }),
  );
  const sig = createHmac("sha256", secret).update(payload).digest();
  return `${b64url(payload)}.${b64url(sig)}`;
}

function verifyStateToken(
  token: string,
  secret: string,
): { userId: string } | null {
  try {
    const dot = token.lastIndexOf(".");
    if (dot < 1) return null;

    const payloadB64 = token.slice(0, dot);
    const sigB64 = token.slice(dot + 1);

    const payload = fromB64url(payloadB64);
    const expected = createHmac("sha256", secret).update(payload).digest();
    const actual = fromB64url(sigB64);

    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      return null;
    }

    const data = JSON.parse(payload.toString()) as {
      userId?: string;
      exp?: number;
    };

    if (!data.userId || typeof data.userId !== "string") return null;
    if (!data.exp || Date.now() > data.exp) return null;

    return { userId: data.userId };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

interface GithubCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
}

const githubOauthRoutes: FastifyPluginAsync = async (fastify) => {
  /**
   * GET /auth/github/start
   * Requires the user to be signed in via active auth adapter.
   * Builds a signed state token, then redirects to GitHub's OAuth authorization URL.
   */
  fastify.get<{ Reply: { 302: void; 503: ErrorResponse } }>(
    "/auth/github/start",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const cfg = fastify.config.githubOAuth;
      if (!cfg) {
        logger.error("GitHub OAuth not configured");
        return reply.code(503).send({
          error: "GitHub OAuth is not configured on this server.",
        });
      }

      const state = makeStateToken(request.userId!, cfg.stateSecret);
      const redirectUri = `${cfg.appUrl}/api/auth/github/callback`;

      const params = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: redirectUri,
        scope: "repo read:user",
        state,
      });

      return reply.redirect(
        `https://github.com/login/oauth/authorize?${params.toString()}`,
        302,
      );
    },
  );

  /**
   * GET /auth/github/callback
   * GitHub redirects here after the user authorizes (or denies) the app.
   * On success: exchanges the code for an access token, saves it, redirects to /settings.
   * On error: redirects to /settings?github=error&reason=<msg>
   */
  fastify.get<{ Querystring: GithubCallbackQuery }>(
    "/auth/github/callback",
    async (request, reply) => {
      const cfg = fastify.config.githubOAuth;
      if (!cfg) {
        logger.error("GitHub OAuth not configured");
        return reply.redirect(
          "/settings?github=error&reason=not_configured",
          302,
        );
      }

      const frontendBase = cfg.appUrl;

      const { code, state, error: ghError } = request.query;

      // User denied access on GitHub
      if (ghError === "access_denied") {
        return reply.redirect(`${frontendBase}/settings?github=cancelled`, 302);
      }

      if (
        !state ||
        !code ||
        typeof state !== "string" ||
        typeof code !== "string"
      ) {
        return reply.redirect(
          `${frontendBase}/settings?github=error&reason=missing_params`,
          302,
        );
      }

      const payload = verifyStateToken(state, cfg.stateSecret);
      if (!payload) {
        logger.warn({ state: state.slice(0, 16) }, "invalid OAuth state token");
        return reply.redirect(
          `${frontendBase}/settings?github=error&reason=invalid_state`,
          302,
        );
      }

      const { userId } = payload;

      // Exchange code for access token
      let accessToken: string;
      try {
        const tokenRes = await fetch(
          "https://github.com/login/oauth/access_token",
          {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              "User-Agent": "RepoTrust-Scanner",
            },
            body: JSON.stringify({
              client_id: cfg.clientId,
              client_secret: cfg.clientSecret,
              code,
              redirect_uri: `${cfg.appUrl}/api/auth/github/callback`,
            }),
          },
        );
        const data = (await tokenRes.json()) as {
          access_token?: string;
          error?: string;
        };
        if (!data.access_token) {
          logger.warn(
            { ghError: data.error },
            "GitHub token exchange failed — no access_token in response",
          );
          return reply.redirect(
            `${frontendBase}/settings?github=error&reason=token_exchange_failed`,
            302,
          );
        }
        accessToken = data.access_token;
      } catch (err) {
        logger.error({ err }, "GitHub token exchange request failed");
        return reply.redirect(
          `${frontendBase}/settings?github=error&reason=network_error`,
          302,
        );
      }

      // Validate the token and get the GitHub login
      const check = await validateGithubToken(accessToken, {
        missingScopeMessage: OAUTH_MISSING_SCOPE_MSG,
      });
      if (!check.ok) {
        logger.warn(
          { reason: check.error },
          "GitHub OAuth token failed validation",
        );
        return reply.redirect(
          `${frontendBase}/settings?github=error&reason=token_invalid`,
          302,
        );
      }

      // Upsert into user_tokens
      const now = new Date();
      await db
        .insert(userTokensTable)
        .values({
          userId,
          githubToken: accessToken,
          githubLogin: check.login,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: userTokensTable.userId,
          set: {
            githubToken: accessToken,
            githubLogin: check.login,
            updatedAt: now,
          },
        });

      logger.info({ userId, login: check.login }, "GitHub OAuth token saved");

      return reply.redirect(`${frontendBase}/settings?github=connected`, 302);
    },
  );
};

export default githubOauthRoutes;
