export interface BucketState {
  tokens: number;
  updated_at_ms: number;
}

export interface BucketSpec {
  capacity: number;
  refillPerMs: number;
}

export interface BucketResult {
  allowed: boolean;
  tokens: number;
  updated_at_ms: number;
  limit: number;
  remaining: number;
  resetSeconds: number;
  retryAfterSeconds: number;
}

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const SUBMIT_DAILY_LIMITS = {
  collaborator: 200,
  trusted: 1000,
} as const;

export const BUCKET_SPECS = {
  submitHourCollaborator: { capacity: 20, refillPerMs: 20 / HOUR_MS },
  submitHourTrusted: { capacity: 60, refillPerMs: 60 / HOUR_MS },
  status: { capacity: 120, refillPerMs: 120 / HOUR_MS },
  additions: { capacity: 60, refillPerMs: 60 / MINUTE_MS },
  admin: { capacity: 300, refillPerMs: 300 / MINUTE_MS },
  exportAction: { capacity: 10, refillPerMs: 10 / HOUR_MS },
  keyCreate: { capacity: 10, refillPerMs: 10 / HOUR_MS },
  inviteCreate: { capacity: 20, refillPerMs: 20 / HOUR_MS },
  invitationExchange: { capacity: 10, refillPerMs: 10 / HOUR_MS },
  sessionCreate: { capacity: 20, refillPerMs: 20 / HOUR_MS },
} as const satisfies Record<string, BucketSpec>;

export type BucketName = keyof typeof BUCKET_SPECS;

export function advanceBucket(
  previous: BucketState | null,
  spec: BucketSpec,
  nowMs: number,
  cost = 1,
): BucketResult {
  const capacity = spec.capacity;
  const updatedAt = previous ? Math.min(previous.updated_at_ms, nowMs) : nowMs;
  const elapsed = previous ? Math.max(0, nowMs - updatedAt) : 0;
  const tokensBefore = previous
    ? Math.min(capacity, Math.max(0, previous.tokens) + elapsed * spec.refillPerMs)
    : capacity;

  if (tokensBefore >= cost) {
    const tokens = Math.max(0, tokensBefore - cost);
    const resetSeconds = Math.max(0, Math.ceil((capacity - tokens) / spec.refillPerMs / 1000));
    return {
      allowed: true,
      tokens,
      updated_at_ms: nowMs,
      limit: capacity,
      remaining: Math.floor(tokens),
      resetSeconds,
      retryAfterSeconds: 0,
    };
  }

  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((cost - tokensBefore) / spec.refillPerMs / 1000),
  );
  const resetSeconds = Math.max(0, Math.ceil((capacity - tokensBefore) / spec.refillPerMs / 1000));
  return {
    allowed: false,
    tokens: tokensBefore,
    updated_at_ms: nowMs,
    limit: capacity,
    remaining: Math.floor(tokensBefore),
    resetSeconds,
    retryAfterSeconds,
  };
}

export function bucketHeaders(result: BucketResult): Record<string, string> {
  const headers: Record<string, string> = {
    'RateLimit-Limit': String(result.limit),
    'RateLimit-Remaining': String(result.remaining),
    'RateLimit-Reset': String(result.resetSeconds),
  };
  if (!result.allowed) headers['Retry-After'] = String(result.retryAfterSeconds);
  return headers;
}
