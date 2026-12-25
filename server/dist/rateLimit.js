/**
 * Lightweight sliding-window rate limiter keyed by IP, playerId, or event type.
 * Periodically prunes expired buckets to keep memory bounded.
 */
export class RateLimiter {
    buckets = new Map();
    lastPrune = Date.now();
    allow(key, rule, now = Date.now()) {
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
    prune(now = Date.now()) {
        this.lastPrune = now;
        for (const [k, b] of this.buckets.entries()) {
            if (now >= b.resetAt) {
                this.buckets.delete(k);
            }
        }
    }
}
//# sourceMappingURL=rateLimit.js.map