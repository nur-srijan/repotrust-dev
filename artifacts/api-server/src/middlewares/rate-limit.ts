import type { FastifyReply, FastifyRequest } from "fastify";

interface Bucket {
  hits: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  maxBuckets?: number;
  keyGenerator?: (request: FastifyRequest) => string;
  message?: string;
}

export type RateLimitPreHandler = ((
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>) & {
  close: () => void;
};

export function createRateLimiter(opts: RateLimitOptions): RateLimitPreHandler {
  const buckets = new Map<string, Bucket>();
  const maxBuckets = opts.maxBuckets ?? 10_000;
  const keyOf =
    opts.keyGenerator ??
    ((request: FastifyRequest) =>
      (request.ip ?? request.socket?.remoteAddress ?? "unknown").toString());

  // Periodically purge stale buckets to avoid unbounded memory growth.
  const purgeIntervalMs = Math.max(opts.windowMs, 60_000);
  const interval = setInterval(() => {
    const cutoff = Date.now() - opts.windowMs;
    for (const [key, bucket] of buckets) {
      bucket.hits = bucket.hits.filter((t) => t > cutoff);
      if (bucket.hits.length === 0) buckets.delete(key);
    }
  }, purgeIntervalMs);
  if (typeof interval.unref === "function") interval.unref();

  const handler = async function rateLimitPreHandler(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const now = Date.now();
    const cutoff = now - opts.windowMs;
    const key = keyOf(request);
    let bucket = buckets.get(key);
    if (!bucket) {
      // Enforce hard upper bound on tracked keys (evict oldest key first).
      if (buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      bucket = { hits: [] };
      buckets.set(key, bucket);
    } else {
      // Refresh LRU insertion order.
      buckets.delete(key);
      buckets.set(key, bucket);
    }
    bucket.hits = bucket.hits.filter((t) => t > cutoff);

    const remaining = Math.max(0, opts.max - bucket.hits.length);
    reply.header("X-RateLimit-Limit", String(opts.max));
    reply.header("X-RateLimit-Remaining", String(Math.max(0, remaining - 1)));

    if (bucket.hits.length >= opts.max) {
      const oldest = bucket.hits[0];
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + opts.windowMs - now) / 1000),
      );
      reply.header("Retry-After", String(retryAfterSec));
      await reply.code(429).send({
        error:
          opts.message ??
          "Too many requests. Please slow down and try again shortly.",
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    bucket.hits.push(now);
  };

  handler.close = () => {
    clearInterval(interval);
    buckets.clear();
  };

  return handler;
}
