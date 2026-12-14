/**
 * In-memory guards for the consent flow: a failed-password limiter and the
 * set of authorization codes already exchanged (codes are single-use).
 */
export interface FailureLimiterOptions {
  readonly perKeyLimit: number;
  readonly perKeyWindowMs: number;
  /** Failures from all keys together that block everyone. Leave out to limit per key only. */
  readonly globalLimit?: number;
  readonly globalWindowMs?: number;
  readonly maxKeys?: number;
  readonly now?: () => number;
}

export const CONSENT_LIMITS: FailureLimiterOptions = {
  perKeyLimit: 5,
  perKeyWindowMs: 15 * 60_000,
  globalLimit: 30,
  globalWindowMs: 60 * 60_000,
};

/** Counts failures per key (client IP) and overall, in sliding windows. */
export class FailureLimiter {
  private readonly perKey = new Map<string, readonly number[]>();
  private global: readonly number[] = [];
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(private readonly options: FailureLimiterOptions) {
    this.now = options.now ?? Date.now;
    this.maxKeys = options.maxKeys ?? 10_000;
  }

  isBlocked(key: string): boolean {
    this.prune(this.now());
    const failures = this.perKey.get(key)?.length ?? 0;
    const { globalLimit } = this.options;
    return failures >= this.options.perKeyLimit || (globalLimit !== undefined && this.global.length >= globalLimit);
  }

  recordFailure(key: string): void {
    const now = this.now();
    this.prune(now);
    this.perKey.set(key, [...(this.perKey.get(key) ?? []), now]);
    if (this.options.globalLimit !== undefined) this.global = [...this.global, now];
    if (this.perKey.size > this.maxKeys) {
      const oldest = this.perKey.keys().next().value;
      if (oldest !== undefined) this.perKey.delete(oldest);
    }
  }

  private prune(now: number): void {
    const globalWindowMs = this.options.globalWindowMs ?? 0;
    this.global = this.global.filter((time) => now - time < globalWindowMs);
    for (const [key, times] of this.perKey) {
      const kept = times.filter((time) => now - time < this.options.perKeyWindowMs);
      if (kept.length === 0) this.perKey.delete(key);
      else if (kept.length !== times.length) this.perKey.set(key, kept);
    }
  }
}

/** Remembers exchanged authorization code ids until the codes expire. */
export class UsedCodes {
  private readonly used = new Map<string, number>();

  constructor(
    private readonly nowSeconds: () => number,
    private readonly maxEntries = 10_000,
  ) {}

  /** Marks the code id as used; returns false if it was used before. */
  consume(codeId: string, expiresAt: number): boolean {
    const now = this.nowSeconds();
    for (const [id, until] of this.used) {
      if (until <= now) this.used.delete(id);
    }
    if (this.used.has(codeId)) return false;
    if (this.used.size >= this.maxEntries) {
      const oldest = this.used.keys().next().value;
      if (oldest !== undefined) this.used.delete(oldest);
    }
    this.used.set(codeId, expiresAt);
    return true;
  }
}
