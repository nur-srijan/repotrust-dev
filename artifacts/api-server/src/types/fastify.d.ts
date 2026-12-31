import "fastify";
import type { AuthAdapter } from "../auth/types";
import type { AppConfig } from "../config";
import type { WeightedScanCache } from "../lib/scan-cache";

declare module "fastify" {
  interface FastifyRequest {
    userId?: string;
  }

  interface FastifyInstance {
    config: AppConfig;
    auth: AuthAdapter;
    scanCache: WeightedScanCache;
  }
}
