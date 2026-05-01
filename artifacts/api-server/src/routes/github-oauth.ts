import { Router, type IRouter, type Request, type Response } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db, userTokensTable } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";
import { logger } from "../lib/logger";

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// Config helpers
// ---------------------------------------------------------------------------

function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

function getConfig() {
  return {
    clientId: requireEnv("GITHUB_CLIENT_ID"),
    clientSecret: requireEnv("GITHUB_CLIENT_SECRET"),
    stateSecret: requireEnv("GITHUB_OAUTH_STATE_SECRET"),
    appUrl: requireEnv("APP_URL").replace(/\/+$/, ""),
  };
}

// ---------------------------------------------------------------------------
// Stateless CSRF state token
// State = base64url(payload) + "." + base64url(hmac)
// Payload = { userId, exp }
// ---------------------------------------------------------------------------

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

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
// GitHub token validation (mirrors me.ts)
// ---------------------------------------------------------------------------

async function validateGithubToken(
  token: string,
): Promise<{ ok: true; login: string } | { ok: false; error: string }> {
  try {
    const r = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${token}`,
        "User-Agent": "RepoTrust-Scanner",
        Accept: "application/vnd.github+json",
      },
    });
    if (!r.ok) {
      return {
        ok: false,
        error: `GitHub returned an unexpected status (${r.status}).`,
      };
    }
    const data = (await r.json()) as { login?: string };
    if (!data.login) {
      return { ok: false, error: "GitHub did not return a user login." };
    }
    // Fine-grained tokens don't send x-oauth-scopes — accept them.
    const scopes = (r.headers.get("x-oauth-scopes") || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (
      scopes.length > 0 &&
      !scopes.some((s) => s === "repo" || s.startsWith("repo:"))
    ) {
      return {
        ok: false,
        error:
          "The GitHub OAuth token is missing the `repo` scope. Ensure your GitHub App requests `repo`.",
      };
    }
    return { ok: true, login: data.login };
  } catch (err) {
    logger.warn({ err }, "github token validation failed");
    return {
      ok: false,
      error: "Could not reach GitHub to verify the token. Try again shortly.",
    };
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/**
 * GET /auth/github/start
 * Requires the user to be signed in via Clerk.
 * Builds a signed state token, then redirects to GitHub's OAuth authorization URL.
 */
router.get(
  "/auth/github/start",
  requireAuth,
  (req: AuthedRequest, res: Response) => {
    let cfg: ReturnType<typeof getConfig>;
    try {
      cfg = getConfig();
    } catch (err) {
      logger.error({ err }, "GitHub OAuth not configured");
      res.status(503).json({
        error: "GitHub OAuth is not configured on this server.",
      });
      return;
    }

    const state = makeStateToken(req.userId!, cfg.stateSecret);
    const redirectUri = `${cfg.appUrl}/api/auth/github/callback`;

    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      scope: "repo read:user",
      state,
    });

    res.redirect(
      302,
      `https://github.com/login/oauth/authorize?${params.toString()}`,
    );
  },
);

/**
 * GET /auth/github/callback
 * GitHub redirects here after the user authorizes (or denies) the app.
 * On success: exchanges the code for an access token, saves it, redirects to /settings.
 * On error: redirects to /settings?github=error&reason=<msg>
 */
router.get("/auth/github/callback", async (req: Request, res: Response) => {
  let cfg: ReturnType<typeof getConfig>;
  try {
    cfg = getConfig();
  } catch (err) {
    logger.error({ err }, "GitHub OAuth not configured");
    res.redirect(302, "/settings?github=error&reason=not_configured");
    return;
  }

  const frontendBase = cfg.appUrl;

  const { code, state, error: ghError } = req.query as Record<string, string>;

  // User denied access on GitHub
  if (ghError === "access_denied") {
    res.redirect(302, `${frontendBase}/settings?github=cancelled`);
    return;
  }

  if (!state || !code) {
    res.redirect(
      302,
      `${frontendBase}/settings?github=error&reason=missing_params`,
    );
    return;
  }

  const payload = verifyStateToken(state, cfg.stateSecret);
  if (!payload) {
    logger.warn({ state: state.slice(0, 16) }, "invalid OAuth state token");
    res.redirect(
      302,
      `${frontendBase}/settings?github=error&reason=invalid_state`,
    );
    return;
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
      res.redirect(
        302,
        `${frontendBase}/settings?github=error&reason=token_exchange_failed`,
      );
      return;
    }
    accessToken = data.access_token;
  } catch (err) {
    logger.error({ err }, "GitHub token exchange request failed");
    res.redirect(
      302,
      `${frontendBase}/settings?github=error&reason=network_error`,
    );
    return;
  }

  // Validate the token and get the GitHub login
  const check = await validateGithubToken(accessToken);
  if (!check.ok) {
    logger.warn({ reason: check.error }, "GitHub OAuth token failed validation");
    res.redirect(
      302,
      `${frontendBase}/settings?github=error&reason=token_invalid`,
    );
    return;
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

  res.redirect(302, `${frontendBase}/settings?github=connected`);
});

export default router;
