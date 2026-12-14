/**
 * Refresh-token rotation with reuse detection. Every sign-in (code exchange)
 * starts a family; each refresh token carries its family id and a generation
 * number, and this in-memory record keeps the newest generation per family.
 *
 * - The newest generation is accepted and rotated (the next token gets +1).
 * - The one before it is accepted again for a short grace window, so a client
 *   that retries a refresh whose answer it never received is not signed out.
 * - Anything else (an older generation, the previous one after the window, or
 *   one newer than this process ever issued) means two parties hold the same
 *   sign-in: the whole family is revoked, including its access tokens.
 *
 * Memory is bounded: a record leaves when the newest token of its family
 * expires, and the least recently used records go first beyond the cap.
 * The record is NOT persisted: after a restart the relay continues from the
 * first token it sees for a family, and forgets earlier revocations.
 */

export const REFRESH_GRACE_SECONDS = 60;
export const MAX_REFRESH_FAMILIES = 10_000;

export type RefreshDecision =
  | { readonly ok: true; readonly generation: number }
  | { readonly ok: false; readonly reason: 'reused' | 'revoked' };

interface FamilyRecord {
  /** Generation of the newest refresh token issued in the family. */
  readonly current: number;
  /** Until when (epoch seconds) generation current - 1 is accepted again. */
  readonly graceUntil: number;
  readonly revoked: boolean;
  /** When the newest token of the family expires (epoch seconds); the record is useless after that. */
  readonly expiresAt: number;
}

export interface RefreshFamiliesOptions {
  readonly nowSeconds: () => number;
  readonly graceSeconds?: number;
  readonly maxFamilies?: number;
}

export class RefreshFamilies {
  // Map order doubles as recency: put() re-inserts, so the first key is the least recently used.
  private readonly records = new Map<string, FamilyRecord>();
  private readonly nowSeconds: () => number;
  private readonly graceSeconds: number;
  private readonly maxFamilies: number;

  constructor(options: RefreshFamiliesOptions) {
    this.nowSeconds = options.nowSeconds;
    this.graceSeconds = options.graceSeconds ?? REFRESH_GRACE_SECONDS;
    this.maxFamilies = options.maxFamilies ?? MAX_REFRESH_FAMILIES;
  }

  get size(): number {
    return this.records.size;
  }

  /** Records a new family whose first refresh token (generation 1) expires at `expiresAt`. */
  start(family: string, expiresAt: number): void {
    this.put(family, { current: 1, graceUntil: 0, revoked: false, expiresAt });
  }

  /**
   * Decides on a refresh with a token of `generation` from `family`. On success the
   * caller issues a refresh token of the returned generation that expires at `expiresAt`.
   */
  use(family: string, generation: number, expiresAt: number): RefreshDecision {
    const now = this.nowSeconds();
    const record = this.live(family, now);
    // Unknown family: the relay restarted or dropped the record. Continue from this token.
    if (record === undefined) return this.rotate(family, generation, now, expiresAt);
    if (record.revoked) return { ok: false, reason: 'revoked' };
    if (generation === record.current) return this.rotate(family, generation, now, expiresAt);
    if (generation === record.current - 1 && now < record.graceUntil) {
      // A retry of the last refresh: hand out the newest generation again.
      this.put(family, { ...record, expiresAt: Math.max(record.expiresAt, expiresAt) });
      return { ok: true, generation: record.current };
    }
    this.put(family, { ...record, revoked: true });
    return { ok: false, reason: 'reused' };
  }

  /** Revokes the family until `until` (epoch seconds), by which all of its tokens have expired. */
  revoke(family: string, until: number): void {
    const record = this.live(family, this.nowSeconds());
    this.put(family, {
      current: record?.current ?? 0,
      graceUntil: 0,
      revoked: true,
      expiresAt: Math.max(record?.expiresAt ?? 0, until),
    });
  }

  isRevoked(family: string): boolean {
    return this.live(family, this.nowSeconds())?.revoked === true;
  }

  private rotate(family: string, generation: number, now: number, expiresAt: number): RefreshDecision {
    const next = generation + 1;
    this.put(family, { current: next, graceUntil: now + this.graceSeconds, revoked: false, expiresAt });
    return { ok: true, generation: next };
  }

  private live(family: string, now: number): FamilyRecord | undefined {
    const record = this.records.get(family);
    if (record === undefined || record.expiresAt > now) return record;
    this.records.delete(family);
    return undefined;
  }

  private put(family: string, record: FamilyRecord): void {
    this.records.delete(family);
    this.records.set(family, record);
    if (this.records.size <= this.maxFamilies) return;
    const now = this.nowSeconds();
    for (const [key, value] of this.records) {
      if (value.expiresAt <= now) this.records.delete(key);
    }
    for (const key of this.records.keys()) {
      if (this.records.size <= this.maxFamilies) break;
      this.records.delete(key);
    }
  }
}
