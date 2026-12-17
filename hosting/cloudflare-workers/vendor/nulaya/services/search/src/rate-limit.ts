type Decision = {allowed: true} | {allowed: false; retryAfter: number};

/** Bounded fixed-window limiter; a full table never evicts an active penalty. */
export class ClientRateLimiter {
  private readonly buckets = new Map<string, {start: number; count: number}>();
  private readonly limit: number;
  private readonly capacity: number;

  constructor(limit = 30, capacity = 2000) {
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(capacity) || capacity < 1) {
      throw new Error('Rate limit and capacity must be positive safe integers.');
    }
    this.limit = limit;
    this.capacity = capacity;
  }

  take(address: string, now: number): Decision {
    let bucket = this.buckets.get(address);
    if (!bucket || now - bucket.start >= 60_000) {
      if (bucket) this.buckets.delete(address);
      if (this.buckets.size >= this.capacity) {
        let earliestReset = now + 60_000;
        for (const [key, entry] of this.buckets) {
          if (now - entry.start >= 60_000) this.buckets.delete(key);
          else earliestReset = Math.min(earliestReset, entry.start + 60_000);
        }
        if (this.buckets.size >= this.capacity) return {allowed: false, retryAfter: Math.max(1, Math.ceil((earliestReset - now) / 1000))};
      }
      bucket = {start: now, count: 0};
      this.buckets.set(address, bucket);
    }
    if (bucket.count >= this.limit) return {allowed: false, retryAfter: Math.max(1, Math.ceil((60_000 - (now - bucket.start)) / 1000))};
    bucket.count++;
    return {allowed: true};
  }
}
