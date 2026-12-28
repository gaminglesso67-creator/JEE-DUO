interface RateBucket {
  count: number;
  resetAt: number;
}

declare global {
  var __jeeDuoRateBuckets: Map<string, RateBucket> | undefined;
}

function getBuckets(): Map<string, RateBucket> {
  if (!globalThis.__jeeDuoRateBuckets) {
    globalThis.__jeeDuoRateBuckets = new Map();
  }
  return globalThis.__jeeDuoRateBuckets;
}

export function checkRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
}): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();
  const buckets = getBuckets();
  const existing = buckets.get(params.key);

  if (!existing || now >= existing.resetAt) {
    buckets.set(params.key, {
      count: 1,
      resetAt: now + params.windowMs,
    });
    return {
      allowed: true,
      remaining: Math.max(0, params.limit - 1),
      retryAfterSeconds: 0,
    };
  }

  if (existing.count >= params.limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, params.limit - existing.count),
    retryAfterSeconds: 0,
  };
}
