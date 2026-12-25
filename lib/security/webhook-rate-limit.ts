/**
 * Lightweight per-contact sliding-window rate limiter for inbound WhatsApp
 * webhooks. Protects the debounce queue and AI quota from flooding attacks
 * by a single external number without blocking other customers.
 */

type Bucket = {
  timestamps: number[];
};

const WINDOW_MS = 60_000;
const HARD_CAP = 10_000;
const buckets = new Map<string, Bucket>();

function sweepExpired(now: number): void {
  if (buckets.size < HARD_CAP) return;
  const cutoff = now - WINDOW_MS;
  for (const [key, bucket] of buckets) {
    const last = bucket.timestamps[bucket.timestamps.length - 1] ?? 0;
    if (last <= cutoff) {
      buckets.delete(key);
    }
  }
}

export function checkWebhookContactRateLimit(
  key: string,
  maxPerMinute = 12,
  nowMs = Date.now(),
): { allowed: boolean; remaining: number; resetAtMs: number } {
  sweepExpired(nowMs);
  const cutoff = nowMs - WINDOW_MS;
  const existing = buckets.get(key);
  const recent = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

  if (recent.length >= maxPerMinute) {
    const oldest = recent[0] ?? nowMs;
    buckets.set(key, { timestamps: recent });
    return {
      allowed: false,
      remaining: 0,
      resetAtMs: oldest + WINDOW_MS,
    };
  }

  recent.push(nowMs);
  buckets.set(key, { timestamps: recent });
  const oldest = recent[0] ?? nowMs;
  return {
    allowed: true,
    remaining: Math.max(0, maxPerMinute - recent.length),
    resetAtMs: oldest + WINDOW_MS,
  };
}

export function resetWebhookContactRateLimits(): void {
  buckets.clear();
}
