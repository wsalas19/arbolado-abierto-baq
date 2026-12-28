import { describe, expect, it } from 'vitest';
import {
  BUCKET_SPECS,
  SUBMIT_DAILY_LIMITS,
  advanceBucket,
  bucketHeaders,
} from '../../worker/rate-limit.ts';

const spec = { capacity: 3, refillPerMs: 3 / 60_000 };

describe('advanceBucket', () => {
  it('starts full and consumes one token per request', () => {
    let state = null as { tokens: number; updated_at_ms: number } | null;
    let now = 1_000_000;
    const results = [];
    for (let index = 0; index < 4; index += 1) {
      const result = advanceBucket(state, spec, now);
      results.push(result);
      state = { tokens: result.tokens, updated_at_ms: result.updated_at_ms };
      now += 10;
    }
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[0].remaining).toBe(2);
    expect(results[2].remaining).toBe(0);
    expect(results[3].remaining).toBe(0);
    expect(results[0].limit).toBe(3);
    expect(results[3].retryAfterSeconds).toBeGreaterThan(0);
    expect(results[0].resetSeconds).toBe(20);
  });

  it('refills continuously and caps at capacity', () => {
    const empty = { tokens: 0, updated_at_ms: 1_000_000 };
    const after20s = advanceBucket(empty, spec, 1_000_000 + 20_000);
    expect(after20s.allowed).toBe(true);
    expect(after20s.tokens).toBeCloseTo(0, 5);
    expect(after20s.remaining).toBe(0);

    const stillEmpty = advanceBucket({ tokens: 0, updated_at_ms: 1_000_000 }, spec, 1_000_000 + 19_999);
    expect(stillEmpty.allowed).toBe(false);
    expect(stillEmpty.retryAfterSeconds).toBe(1);

    const capped = advanceBucket({ tokens: 2.5, updated_at_ms: 1_000_000 }, spec, 1_000_000 + 600_000);
    expect(capped.allowed).toBe(true);
    expect(capped.tokens).toBe(2);
    expect(capped.remaining).toBe(2);
  });

  it('computes retry-after from the missing fraction of a token', () => {
    const denied = advanceBucket({ tokens: 0.2, updated_at_ms: 1_000_000 }, spec, 1_000_000);
    expect(denied.allowed).toBe(false);
    expect(denied.tokens).toBeCloseTo(0.2, 6);
    expect(denied.retryAfterSeconds).toBe(16);
    expect(denied.resetSeconds).toBe(56);
    const now = Date.now();
    const fresh = advanceBucket(null, BUCKET_SPECS.submitHourCollaborator, now);
    expect(fresh.allowed).toBe(true);
    expect(fresh.remaining).toBe(19);
    expect(fresh.limit).toBe(20);
    expect('submitDayTrusted' in BUCKET_SPECS).toBe(false);
    expect('submitDayCollaborator' in BUCKET_SPECS).toBe(false);
    expect(SUBMIT_DAILY_LIMITS).toEqual({ collaborator: 200, trusted: 1000 });
  });

  it('handles clock going backwards and cost > 1', () => {
    const future = { tokens: 0, updated_at_ms: 2_000_000 };
    const backwards = advanceBucket(future, spec, 1_500_000);
    expect(backwards.allowed).toBe(false);
    expect(backwards.tokens).toBe(0);
    expect(backwards.updated_at_ms).toBe(1_500_000);

    const multi = advanceBucket(null, { capacity: 10, refillPerMs: 10 / 60_000 }, 1_000, 4);
    expect(multi.allowed).toBe(true);
    expect(multi.remaining).toBe(6);
    const tooMany = advanceBucket(null, { capacity: 3, refillPerMs: 3 / 60_000 }, 1_000, 4);
    expect(tooMany.allowed).toBe(false);
    expect(tooMany.retryAfterSeconds).toBe(20);
  });

  it('builds rate limit headers', () => {
    const allowed = advanceBucket(null, spec, 1_000);
    expect(bucketHeaders(allowed)).toEqual({
      'RateLimit-Limit': '3',
      'RateLimit-Remaining': '2',
      'RateLimit-Reset': '20',
    });
    const denied = advanceBucket({ tokens: 0, updated_at_ms: 1_000 }, spec, 1_000);
    expect(bucketHeaders(denied)['Retry-After']).toBe('20');
    expect(bucketHeaders(denied)['RateLimit-Remaining']).toBe('0');
    expect(bucketHeaders(denied)['RateLimit-Reset']).toBe('60');
  });
});
