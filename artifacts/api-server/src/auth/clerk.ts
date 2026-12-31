import { eq } from "drizzle-orm";
import { db, userTokensTable } from "@workspace/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "../config";
import { logger } from "../lib/logger";
import { clerkProxyMiddleware } from "../middlewares/clerkProxyMiddleware";
import type { AuthAdapter } from "./types";

type GetAuthFn = (request: FastifyRequest) => {
  userId?: string | null;
  sessionClaims?: unknown;
};

let cachedGetAuth: GetAuthFn | null = null;

async function loadClerkFastify() {
  const mod = await import("@clerk/fastify");
  cachedGetAuth = mod.getAuth as GetAuthFn;
  return mod;
}

function extractClerkUserId(
  getAuth: GetAuthFn,
  request: FastifyRequest,
): string | null {
  const auth = getAuth(request);
  return (
    (auth?.sessionClaims as { userId?: string } | undefined)?.userId ||
    auth?.userId ||
    null
  );
}

export const clerkAuthAdapter: AuthAdapter = {
  mode: "clerk",

  async register(app: FastifyInstance, config: AppConfig): Promise<void> {
    const { clerkPlugin } = await loadClerkFastify();
    // Clerk proxy must run in onRequest before body parsers (it streams raw bytes).
    app.addHook("onRequest", clerkProxyMiddleware());
    await app.register(clerkPlugin, {
      ...(config.clerkPublishableKey
        ? { publishableKey: config.clerkPublishableKey }
        : {}),
      ...(config.clerkSecretKey ? { secretKey: config.clerkSecretKey } : {}),
    });
  },

  async authenticate(request: FastifyRequest) {
    if (!cachedGetAuth) {
      await loadClerkFastify();
    }
    const userId = extractClerkUserId(cachedGetAuth!, request);
    return { userId, mode: "clerk" };
  },

  async requireAuth(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (!cachedGetAuth) {
      await loadClerkFastify();
    }
    const userId = extractClerkUserId(cachedGetAuth!, request);
    if (!userId) {
      await reply.code(401).send({ error: "Unauthorized" });
      return;
    }
    request.userId = userId;
  },

  async optionalAuth(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    if (!cachedGetAuth) {
      await loadClerkFastify();
    }
    const userId = extractClerkUserId(cachedGetAuth!, request);
    if (userId) {
      request.userId = userId;
    }
  },

  async resolveGithubToken(
    userId: string | null,
    _config: AppConfig,
  ): Promise<string | null> {
    if (!userId) return null;
    try {
      const rows = await db
        .select()
        .from(userTokensTable)
        .where(eq(userTokensTable.userId, userId))
        .limit(1);
      return rows[0]?.githubToken ?? null;
    } catch (err) {
      logger.warn({ err, userId }, "getUserGithubToken failed");
      return null;
    }
  },
};
