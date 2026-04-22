import type { Request, Response, NextFunction, RequestHandler } from "express";

interface Bucket {
  hits: number[];
}

interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

export function createRateLimiter(opts: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, Bucket>();
  const keyOf =
    opts.keyGenerator ??
    ((req: Request) =>
      (req.ip ?? req.socket.remoteAddress ?? "unknown").toString());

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

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const cutoff = now - opts.windowMs;
    const key = keyOf(req);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { hits: [] };
      buckets.set(key, bucket);
    }
    bucket.hits = bucket.hits.filter((t) => t > cutoff);

    const remaining = Math.max(0, opts.max - bucket.hits.length);
    res.setHeader("X-RateLimit-Limit", String(opts.max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, remaining - 1)));

    if (bucket.hits.length >= opts.max) {
      const oldest = bucket.hits[0];
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + opts.windowMs - now) / 1000),
      );
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error:
          opts.message ??
          "Too many requests. Please slow down and try again shortly.",
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    bucket.hits.push(now);
    next();
  };
}
