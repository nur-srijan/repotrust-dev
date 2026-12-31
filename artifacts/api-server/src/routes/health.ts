import type { FastifyPluginAsync } from "fastify";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  HealthCheckResponse,
  type ErrorResponse,
  type HealthStatus,
} from "@workspace/api-zod";
import { isShuttingDown } from "../lib/lifecycle";

const healthRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get<{ Reply: { 200: HealthStatus } }>(
    "/healthz",
    async (_request, reply) => {
      const data = HealthCheckResponse.parse({ status: "ok" });
      return reply.code(200).send(data);
    },
  );

  fastify.get<{ Reply: { 200: HealthStatus; 503: ErrorResponse } }>(
    "/readyz",
    async (_request, reply) => {
      if (isShuttingDown()) {
        return reply.code(503).send({ error: "Server is shutting down" });
      }
      try {
        await db.execute(sql`SELECT 1`);
        const data = HealthCheckResponse.parse({ status: "ok" });
        return reply.code(200).send(data);
      } catch {
        return reply.code(503).send({ error: "Database unavailable" });
      }
    },
  );
};

export default healthRoutes;
