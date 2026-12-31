import { eq } from "drizzle-orm";
import { db, userTokensTable } from "@workspace/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "../config";
import { logger } from "../lib/logger";
import type { AuthAdapter } from "./types";

export const LOCAL_USER_ID = "local";

export const localAuthAdapter: AuthAdapter = {
  mode: "local",

  async register(_app: FastifyInstance, _config: AppConfig): Promise<void> {
    // No Clerk middleware or proxy registered in self-hosted local mode.
  },

  authenticate(_request: FastifyRequest) {
    return { userId: LOCAL_USER_ID, mode: "local" };
  },

  async requireAuth(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    request.userId = LOCAL_USER_ID;
  },

  async optionalAuth(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    request.userId = LOCAL_USER_ID;
  },

  async resolveGithubToken(
    userId: string | null,
    config: AppConfig,
  ): Promise<string | null> {
    const effectiveUserId = userId || LOCAL_USER_ID;
    try {
      const rows = await db
        .select()
        .from(userTokensTable)
        .where(eq(userTokensTable.userId, effectiveUserId))
        .limit(1);
      if (rows[0]?.githubToken) {
        return rows[0].githubToken;
      }
    } catch (err) {
      logger.warn(
        { err, userId: effectiveUserId },
        "resolveGithubToken DB lookup failed in local mode",
      );
    }
    return config.githubToken;
  },
};
