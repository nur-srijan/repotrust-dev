import type { FastifyPluginAsync } from "fastify";
import { eq } from "drizzle-orm";
import { db, userTokensTable } from "@workspace/db";
import {
  SetMyGithubTokenBody,
  type ErrorResponse,
  type GithubTokenBody,
  type GithubTokenStatus,
} from "@workspace/api-zod";
import { validateGithubToken } from "../lib/github";
import { requireAuth } from "../middlewares/requireAuth";

function redacted(
  row: typeof userTokensTable.$inferSelect | null,
): GithubTokenStatus {
  if (!row) return { connected: false, githubLogin: null, updatedAt: null };
  return {
    connected: true,
    githubLogin: row.githubLogin,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const meRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get<{ Reply: { 200: GithubTokenStatus } }>(
    "/me/github-token",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const rows = await db
        .select()
        .from(userTokensTable)
        .where(eq(userTokensTable.userId, request.userId!))
        .limit(1);
      return reply.code(200).send(redacted(rows[0] ?? null));
    },
  );

  fastify.put<{
    Body: GithubTokenBody | unknown;
    Reply: { 200: GithubTokenStatus; 400: ErrorResponse };
  }>(
    "/me/github-token",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const parsed = SetMyGithubTokenBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request body" });
      }
      const token = parsed.data.token.trim();
      const check = await validateGithubToken(token);
      if (!check.ok) {
        return reply.code(400).send({ error: check.error });
      }
      const now = new Date();
      await db
        .insert(userTokensTable)
        .values({
          userId: request.userId!,
          githubToken: token,
          githubLogin: check.login,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: userTokensTable.userId,
          set: {
            githubToken: token,
            githubLogin: check.login,
            updatedAt: now,
          },
        });
      const rows = await db
        .select()
        .from(userTokensTable)
        .where(eq(userTokensTable.userId, request.userId!))
        .limit(1);
      return reply.code(200).send(redacted(rows[0] ?? null));
    },
  );

  fastify.delete<{ Reply: { 204: void } }>(
    "/me/github-token",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      await db
        .delete(userTokensTable)
        .where(eq(userTokensTable.userId, request.userId!));
      return reply.code(204).send();
    },
  );
};

export default meRoutes;
