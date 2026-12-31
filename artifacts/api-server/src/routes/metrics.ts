import type { FastifyPluginAsync } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { renderPrometheusMetrics } from "../lib/telemetry";

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const metricsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/metrics", async (request, reply) => {
    if (!fastify.config.telemetry.enableMetrics) {
      return reply.code(404).send({ error: "Metrics endpoint is disabled" });
    }

    const expectedToken = fastify.config.telemetry.metricsToken;
    if (expectedToken) {
      const authHeader = request.headers.authorization ?? "";
      const bearer = authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : "";
      if (!bearer || !tokenMatches(bearer, expectedToken)) {
        return reply.code(401).send({ error: "Unauthorized" });
      }
    }

    const body = renderPrometheusMetrics();
    return reply
      .type("text/plain; version=0.0.4; charset=utf-8")
      .code(200)
      .send(body);
  });
};

export default metricsRoutes;
