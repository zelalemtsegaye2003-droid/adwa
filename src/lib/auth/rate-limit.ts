/**
 * Adwa Cyber — Redis-backed sliding-window rate limiter for auth endpoints.
 * Falls back to in-memory when REDIS_URL is not configured (dev).
 * Protects against brute force, credential stuffing and captcha farming.
 */
import Redis from "ioredis";

interface Bucket {
  hits: number[];
}

const buckets = new Map<string, Bucket>();
let redis: Redis | null = null;
let redisReady = false;

function getRedis(): Redis | null {
  if (redis) return redis;
  const url = process.env.REDIS_URL;
  if (!url) return null; // dev fallback: in-memory
  try {
    redis = new Redis(url, {
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 200, 2000)),
      lazyConnect: true,
    });
    redis.on("error", () => { redisReady = false; });
    redis.on("ready", () => { redisReady = true; });
    redis.connect().catch(() => { redisReady = false; redis = null; });
  } catch {
    redis = null;
  }
  return redis;
}

const lastSweep = { at: 0 };
function sweep(now: number) {
  if (now - lastSweep.at < 60_000) return;
  lastSweep.at = now;
  for (const [key, bucket] of buckets) {
    if (bucket.hits.length === 0 || now - bucket.hits[bucket.hits.length - 1] > 600_000) {
      buckets.delete(key);
    }
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Sliding-window limit with Redis backend (when configured) or in-memory fallback.
 * @param key     bucket key (e.g. `login:1.2.3.4` or `login:user@x.et`)
 * @param limit   max hits inside the window
 * @param windowMs window size in milliseconds
 */
export async function rateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  const now = Date.now();
  const r = getRedis();
  const windowSec = Math.ceil(windowMs / 1000);

  // Redis path — shared across all instances
  if (r && redisReady) {
    const redisKey = `ratelimit:${key}`;
    try {
      const pipe = r.multi();
      pipe.zremrangebyscore(redisKey, 0, now - windowMs);
      pipe.zadd(redisKey, now, `${now}-${Math.random()}`);
      pipe.zcard(redisKey);
      pipe.expire(redisKey, windowSec + 1);
      const results = await pipe.exec();
      const count = results?.[2]?.[1] as number ?? 0;
      if (count > limit) {
        // Get oldest entry to compute retry-after
        const oldest = await r.zrange(redisKey, 0, 0, "WITHSCORES");
        const oldestTs = oldest.length >= 2 ? parseInt(oldest[1], 10) : now;
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - oldestTs)) / 1000)),
        };
      }
      return { allowed: true, remaining: limit - count, retryAfterSeconds: 0 };
    } catch {
      // Redis error → fall back to in-memory (never block on infra)
    }
  }

  // In-memory fallback (single-instance dev)
  sweep(now);
  const bucket = buckets.get(key) ?? { hits: [] };
  bucket.hits = bucket.hits.filter((t) => now - t < windowMs);
  if (bucket.hits.length >= limit) {
    const oldest = bucket.hits[0];
    buckets.set(key, bucket);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)),
    };
  }
  bucket.hits.push(now);
  buckets.set(key, bucket);
  return { allowed: true, remaining: limit - bucket.hits.length, retryAfterSeconds: 0 };
}

/** Extract the caller IP from proxy-aware headers. */
export function clientIp(headers: Headers): string {
  return (
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    headers.get("x-real-ip") ||
    "unknown"
  );
}
