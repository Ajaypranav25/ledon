import { describe, expect, it } from 'vitest';
import { RefreshFamilies } from '../src/oauth/families.js';

const FAR = 1_000_000;

describe('RefreshFamilies', () => {
  it('rotates, accepts a retry of the previous generation within the grace window, then calls it reuse', () => {
    let now = 1000;
    const families = new RefreshFamilies({ nowSeconds: () => now, graceSeconds: 60 });
    families.start('f', FAR);
    expect(families.use('f', 1, FAR)).toEqual({ ok: true, generation: 2 });
    now += 59;
    expect(families.use('f', 1, FAR)).toEqual({ ok: true, generation: 2 });
    expect(families.use('f', 2, FAR)).toEqual({ ok: true, generation: 3 });
    now += 60;
    expect(families.use('f', 2, FAR)).toEqual({ ok: false, reason: 'reused' });
    expect(families.isRevoked('f')).toBe(true);
    expect(families.use('f', 3, FAR)).toEqual({ ok: false, reason: 'revoked' });
  });

  it('treats an older generation, or one this process never issued, as reuse', () => {
    const families = new RefreshFamilies({ nowSeconds: () => 0 });
    families.start('old', FAR);
    families.use('old', 1, FAR);
    families.use('old', 2, FAR);
    expect(families.use('old', 1, FAR)).toEqual({ ok: false, reason: 'reused' });
    families.start('ahead', FAR);
    expect(families.use('ahead', 5, FAR)).toEqual({ ok: false, reason: 'reused' });
  });

  it('continues an unknown family from the token it sees, and forgets records once their tokens expired', () => {
    let now = 0;
    const families = new RefreshFamilies({ nowSeconds: () => now });
    expect(families.use('restarted', 7, 100)).toEqual({ ok: true, generation: 8 });
    expect(families.use('restarted', 5, 100)).toEqual({ ok: false, reason: 'reused' });
    families.revoke('gone', 50);
    expect(families.isRevoked('gone')).toBe(true);
    now = 50;
    expect(families.isRevoked('gone')).toBe(false);
    now = 100;
    expect(families.use('restarted', 9, 200)).toEqual({ ok: true, generation: 10 });
  });

  it('keeps at most maxFamilies records, dropping the least recently used first', () => {
    const families = new RefreshFamilies({ nowSeconds: () => 0, maxFamilies: 2 });
    families.start('a', FAR);
    families.start('b', FAR);
    families.use('a', 1, FAR);
    families.start('c', FAR);
    expect(families.size).toBe(2);
    expect(families.use('a', 2, FAR)).toEqual({ ok: true, generation: 3 });
    // "b" was dropped, so its token is trusted again, as after a restart.
    expect(families.use('b', 1, FAR)).toEqual({ ok: true, generation: 2 });
    expect(families.size).toBe(2);
  });
});
