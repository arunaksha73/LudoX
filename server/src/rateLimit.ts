export interface RateLimitRule {
  max: number;
  windowMs: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Lightweight sliding-window rate limiter keyed by IP, playerId, or event type.
 * Periodically prunes expired buckets to keep memory bounded.
 */
export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  private lastPrune = Date.now();

  public allow(key: string, rule: RateLimitRule, now = Date.now()): boolean {
    if (now - this.lastPrune > 60_000) {
      this.prune(now);
    }
    const existing = this.buckets.get(key);
    if (!existing || now >= existing.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + rule.windowMs });
      return true;
    }
    if (existing.count >= rule.max) {
      return false;
    }
    existing.count += 1;
    return true;
  }

  public prune(now = Date.now()): void {
    this.lastPrune = now;
    for (const [k, b] of this.buckets.entries()) {
      if (now >= b.resetAt) {
        this.buckets.delete(k);
      }
    }
  }
}
