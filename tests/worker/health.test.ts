import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { migrate, SCHEMA_VERSION } from '../../worker/migrations.ts';

const BASE = 'https://example.com';

function fetchWorker(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(`${BASE}${path}`, init));
}

function expectSecurityHeaders(response: Response): void {
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
  expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
}

describe('GET /api/v1/health', () => {
  it('returns 200 json with no-store, CORS and security headers', async () => {
    const response = await fetchWorker('/api/v1/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expectSecurityHeaders(response);

    const body = (await response.json()) as { status: string; version: string; time: string };
    expect(body.status).toBe('ok');
    expect(body.version).toBe('1');
    expect(Number.isNaN(Date.parse(body.time))).toBe(false);
  });

  it('rejects non-GET methods with 405 problem+json', async () => {
    const response = await fetchWorker('/api/v1/health', { method: 'POST' });
    expect(response.status).toBe(405);
    expect(response.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
    expect(response.headers.get('allow')).toBe('GET, OPTIONS');
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('method_not_allowed');
  });
});

describe('unknown API routes', () => {
  it('returns 404 problem+json with code and request id', async () => {
    const response = await fetchWorker('/api/v1/unknown');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(response);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      type: 'https://arboladoabiertobq.wsalas.com/api/v1/errors/not_found',
      title: 'No encontrado',
      status: 404,
      instance: '/api/v1/unknown',
      code: 'not_found',
    });
    expect(body.request_id).toBe(response.headers.get('x-request-id'));
    expect(typeof body.detail).toBe('string');
  });

  it('routes known dynamic paths to the DO with their method/auth rules', async () => {
    const wrongMethod = await fetchWorker('/api/v1/submissions');
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('POST, OPTIONS');
    const body = (await wrongMethod.json()) as { code: string };
    expect(body.code).toBe('method_not_allowed');

    const unauthenticated = await fetchWorker('/api/v1/admin/keys');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('www-authenticate')).toBe('Bearer');
    const problem = (await unauthenticated.json()) as { code: string };
    expect(problem.code).toBe('invalid_api_key');
  });
});

describe('CORS preflight', () => {
  it('allows same-origin and allowlisted origins only', async () => {
    const allowed = await fetchWorker('/api/v1/submissions', {
      method: 'OPTIONS',
      headers: { Origin: 'https://arboladoabiertobq.wsalas.com' },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(
      'https://arboladoabiertobq.wsalas.com',
    );
    expect(allowed.headers.get('access-control-allow-methods')).toContain('POST');
    expect(allowed.headers.get('vary')).toBe('Origin');

    const sameOrigin = await fetchWorker('/api/v1/submissions', {
      method: 'OPTIONS',
      headers: { Origin: BASE },
    });
    expect(sameOrigin.status).toBe(204);
    expect(sameOrigin.headers.get('access-control-allow-origin')).toBe(BASE);

    const rejected = await fetchWorker('/api/v1/submissions', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(rejected.status).toBe(204);
    expect(rejected.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('test bindings', () => {
  it('exposes fixed miniflare bindings', () => {
    expect(env.API_KEY_PEPPER).toBe('test-api-key-pepper-not-for-production');
    expect(env.PII_KEY_V1).toBeTruthy();
    expect(env.IP_HASH_SECRET).toBe('test-ip-hash-secret-not-for-production');
    expect((env as typeof env & { ADMIN_BOOTSTRAP_KEY: string }).ADMIN_BOOTSTRAP_KEY).toBe('aabq_test_bootstrap_not_for_production');
    expect(env.CORS_ALLOWED_ORIGINS).toBe('https://arboladoabiertobq.wsalas.com');
  });
});

describe('CensusStore durable object', () => {
  it('runs migrations on boot and enforces constraints', async () => {
    const stub = exports.CensusStore.get(exports.CensusStore.idFromName('phase0-test'));

    const snapshot = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const version = Number(sql.exec('SELECT version FROM schema_meta WHERE id = 1').one()['version']);
      const foreignKeys = Number(sql.exec('PRAGMA foreign_keys').one()['foreign_keys']);
      const schema = sql
        .exec(
          "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY type, name",
        )
        .toArray() as Array<{ type: string; name: string }>;
      return {
        version,
        foreignKeys,
        tables: schema.filter((row) => row.type === 'table').map((row) => row.name),
        indexes: schema.filter((row) => row.type === 'index').map((row) => row.name),
      };
    });

    expect(snapshot.version).toBe(SCHEMA_VERSION);
    expect(snapshot.foreignKeys).toBe(1);
    expect(snapshot.tables).toEqual([
      'additions',
      'api_keys',
      'daily_counters',
      'export_items',
      'exports',
      'idempotency',
      'invitations',
      'schema_meta',
      'sequences',
      'sessions',
      'submission_events',
      'submissions',
      'token_buckets',
    ]);
    expect(snapshot.indexes).toEqual([
      'idx_additions_cell',
      'idx_additions_live',
      'idx_events_submission',
      'idx_export_items_batch',
      'idx_idempotency_expiry',
      'idx_invitations_created',
      'idx_sessions_expiry',
      'idx_sessions_key',
      'idx_sub_cell',
      'idx_sub_creator',
      'idx_sub_status',
    ]);

    const constraints = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      migrate(state.storage);
      const versionAfterRerun = Number(
        sql.exec('SELECT version FROM schema_meta WHERE id = 1').one()['version'],
      );

      const insertSubmission = (
        id: string,
        status: string,
        payload: string,
        createdByKey: string,
        withConsent: boolean,
      ) =>
        sql.exec(
          `INSERT INTO submissions (id, status, payload_json, lat, lon, cell, species, created_by_key, receipt_hash, license_consent_at, created_at, updated_at) VALUES ('${id}', '${status}', ${payload}, 10.99, -74.8, '10.99:-74.8', 'Sin identificar', '${createdByKey}', 'hash', ${withConsent ? "'2026-12-27T00:00:00Z'" : 'NULL'}, '2026-12-27T00:00:00Z', '2026-12-27T00:00:00Z')`,
        );

      let fkError: string | null = null;
      try {
        insertSubmission('sub_bad_fk', 'pending', "'{}'", 'missing_key', true);
      } catch (error) {
        fkError = error instanceof Error ? error.message : String(error);
      }

      let checkError: string | null = null;
      try {
        sql.exec(
          "INSERT INTO api_keys (key_id, key_hash, label, scopes_json, created_at) VALUES ('k1', 'hash', 'label', '[]', '2026-12-27T00:00:00Z')",
        );
        insertSubmission('sub_bad_status', 'unknown', "'{}'", 'k1', true);
      } catch (error) {
        checkError = error instanceof Error ? error.message : String(error);
      }

      let consentError: string | null = null;
      try {
        insertSubmission('sub_no_consent', 'pending', "'{}'", 'k1', false);
      } catch (error) {
        consentError = error instanceof Error ? error.message : String(error);
      }

      let payloadNullAllowed = false;
      try {
        insertSubmission('sub_null_payload', 'pending', 'NULL', 'k1', true);
        payloadNullAllowed = true;
      } catch {
        payloadNullAllowed = false;
      }

      let idempotencyError: string | null = null;
      try {
        sql.exec(
          "INSERT INTO idempotency (key_id, idempotency_key, request_hash, response_json, created_at, expires_at) VALUES ('k1', 'idem-1', 'hash', '{}', '2026-12-27T00:00:00Z', '2026-12-28T00:00:00Z')",
        );
      } catch (error) {
        idempotencyError = error instanceof Error ? error.message : String(error);
      }

      return {
        versionAfterRerun,
        fkError,
        checkError,
        consentError,
        payloadNullAllowed,
        idempotencyError,
      };
    });

    expect(constraints.versionAfterRerun).toBe(SCHEMA_VERSION);
    expect(constraints.fkError).toMatch(/FOREIGN KEY/i);
    expect(constraints.checkError).toMatch(/CHECK/i);
    expect(constraints.consentError).toMatch(/NOT NULL/i);
    expect(constraints.payloadNullAllowed).toBe(true);
    expect(constraints.idempotencyError).toMatch(/NOT NULL/i);
  });

  it('answers direct fetch with 404 problem+json', async () => {
    const stub = exports.CensusStore.get(exports.CensusStore.idFromName('phase0-fetch'));
    const response = await stub.fetch(new Request('https://census-store.internal/anything'));
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('not_found');
  });
});
