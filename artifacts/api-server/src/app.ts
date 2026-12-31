import fs from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import formbody from "@fastify/formbody";
import fastifyStatic from "@fastify/static";
import { createAuthAdapter } from "./auth";
import { getFrontendPath, loadConfig, type AppConfig } from "./config";
import { logger } from "./lib/logger";
import { WeightedScanCache } from "./lib/scan-cache";
import { metrics, registerCacheStatsProvider } from "./lib/telemetry";
import routes from "./routes";
import metricsRoutes from "./routes/metrics";

// Strip query strings from request logs (e.g. OAuth callback codes/states)
// while preserving the shared Pino logger's redaction and transport settings.
const appLogger = logger.child(
  {},
  {
    serializers: {
      req(req: { id?: unknown; method?: string; url?: string }) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res: { statusCode?: number }) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  },
);

export async function buildApp(
  configOverride?: AppConfig,
): Promise<FastifyInstance> {
  const config = configOverride ?? loadConfig();
  const authAdapter = createAuthAdapter(config);

  const scanCache = new WeightedScanCache({
    ttlMs: config.cache.ttlMs,
    maxEntries: config.cache.maxEntries,
    maxBytes: config.cache.maxBytes,
    frequencyWeight: config.cache.frequencyWeight,
    starWeight: config.cache.starWeight,
    onEvict: () => {
      metrics.cacheEvictionsTotal.inc();
    },
  });
  registerCacheStatsProvider(() => scanCache.stats());

  const app = Fastify({
    loggerInstance: appLogger,
    trustProxy: config.trustProxy,
    bodyLimit: config.bodyLimitBytes,
    requestTimeout: config.requestTimeoutMs,
  });

  app.decorate("config", config);
  app.decorate("auth", authAdapter);
  app.decorate("scanCache", scanCache);
  app.decorateRequest("userId", undefined);

  // Baseline HTTP security headers (SPA & Clerk compatible).
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    reply.header(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );
    return payload;
  });

  await app.register(cors, {
    credentials: true,
    origin: config.corsOrigin,
    strictPreflight: false,
  });
  await app.register(formbody);

  await authAdapter.register(app, config);

  await app.register(metricsRoutes);
  await app.register(routes, { prefix: "/api" });

  if (config.serveStatic) {
    const frontendPath = getFrontendPath(config.staticDir);

    if (fs.existsSync(frontendPath)) {
      app.log.info({ path: frontendPath }, "Serving static frontend files");
      await app.register(fastifyStatic, {
        root: frontendPath,
      });

      // Catch-all fallback to serve index.html for client-side routing (SPA)
      app.setNotFoundHandler(async (request, reply) => {
        const pathname = (request.url || "").split("?")[0] ?? "";
        if (
          (request.method === "GET" || request.method === "HEAD") &&
          !pathname.startsWith("/api")
        ) {
          return reply.sendFile("index.html");
        }

        return reply.code(404).send({
          message: `Route ${request.method}:${request.url} not found`,
          error: "Not Found",
          statusCode: 404,
        });
      });
    } else {
      app.log.warn(
        { path: frontendPath },
        "Frontend build directory not found. API-only mode.",
      );
    }
  }

  return app;
}

export default buildApp;
