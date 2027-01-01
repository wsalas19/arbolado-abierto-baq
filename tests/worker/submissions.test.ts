import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  generateApiKeyMaterial,
  hashClientIp,
  secondsUntilUtcMidnight,
  utcDay,
} from '../../worker/crypto.ts';
import { approveSubmissionTx, decryptStoredContact } from '../../worker/handlers.ts';

const BASE = 'https://example.com';
const BOOTSTRAP = (env as typeof env & { ADMIN_BOOTSTRAP_KEY: string }).ADMIN_BOOTSTRAP_KEY;
const ALL_SCOPES = [
  'keys:admin',
  'trees:write',
  'moderation:write',
  'moderation:read',
  'export:read',
  'export:write',
  'submissions:contact',
];
let nonceCounter = 0;
function nonce(): string {
  nonceCounter += 1;
  return `${Date.now()}-${nonceCounter}-${Math.random().toString(36).slice(2)}`;
}

interface ApiOptions {
  method?: string;
  token?: string;
  receipt?: string;
  idempotencyKey?: string;
  origin?: string;
  ip?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: BodyInit;
  contentType?: string | null;
}

async function api(path: string, options: ApiOptions = {}): Promise<Response> {
  const method =
    options.method ??
    (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.receipt) headers['X-Receipt-Token'] = options.receipt;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.origin) headers.Origin = options.origin;
  if (options.ip) headers['CF-Connecting-IP'] = options.ip;
  let body: BodyInit | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
  } else if (options.body !== undefined) {
    if (!('Content-Type' in headers) && options.contentType !== null) {
      headers['Content-Type'] = options.contentType ?? 'application/json';
    }
    body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  if (options.contentType && !headers['Content-Type']) headers['Content-Type'] = options.contentType;
  return exports.default.fetch(new Request(`${BASE}${path}`, { method, headers, body }));
}

function validSubmission(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lat: 10.99,
    lon: -74.8,
    species: 'Mangifera indica',
    form: 'Tree',
    license_consent: true,
    ...overrides,
  };
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function bootstrapAdmin(): Promise<{ token: string; keyId: string }> {
  const response = await api('/api/v1/admin/keys', {
    token: BOOTSTRAP,
    body: { label: 'Admin', scopes: ALL_SCOPES, tier: 'trusted' },
  });
  expect(response.status).toBe(201);
  const data = await readJson<{ api_key: string; key: { key_id: string } }>(response);
  return { token: data.api_key, keyId: data.key.key_id };
}

async function mintKey(
  adminToken: string,
  input: { label?: string; scopes: string[]; tier?: string; expires_at?: string | null },
): Promise<{ token: string; keyId: string; key: Record<string, unknown>; response: Response }> {
  const response = await api('/api/v1/admin/keys', {
    token: adminToken,
    body: { label: input.label ?? 'Key', scopes: input.scopes, ...('tier' in input ? { tier: input.tier } : {}), ...('expires_at' in input ? { expires_at: input.expires_at } : {}) },
  });
  const data = await readJson<{ api_key: string; key: Record<string, unknown> }>(response);
  return {
    token: data.api_key ?? '',
    keyId: String(data.key?.key_id ?? ''),
    key: data.key ?? {},
    response,
  };
}

async function db<T>(fn: (sql: SqlStorage) => T): Promise<T> {
  const stub = exports.CensusStore.get(exports.CensusStore.idFromName('global'));
  return runInDurableObject(stub, (_instance, state) => fn(state.storage.sql));
}

function expectProblemHeaders(response: Response, requestId?: string): void {
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const headerId = response.headers.get('x-request-id');
  expect(headerId).toMatch(/^[0-9a-f-]{36}$/);
  if (requestId) expect(headerId).toBe(requestId);
}

beforeEach(async () => {
  await db((sql) => {
    for (const table of [
      'export_items',
      'exports',
      'additions',
      'idempotency',
      'submission_events',
      'submissions',
      'api_keys',
      'token_buckets',
      'daily_counters',
      'sequences',
    ]) {
      sql.exec(`DELETE FROM ${table}`);
    }
  });
});

describe('bootstrap and API keys', () => {
  it('bootstraps the first trusted keys:admin key once and disables bootstrap afterwards', async () => {
    const bad = await api('/api/v1/admin/keys', {
      token: BOOTSTRAP,
      body: { label: 'Bad', scopes: ['keys:admin', 'trees:write'], tier: 'collaborator' },
    });
    expect(bad.status).toBe(422);
    expect((await readJson<{ code: string }>(bad)).code).toBe('validation_error');

    const before = Date.now();
    const first = await api('/api/v1/admin/keys', {
      token: BOOTSTRAP,
      body: { label: 'Admin', scopes: ['keys:admin', 'trees:write'], tier: 'trusted' },
    });
    expect(first.status).toBe(201);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const created = await readJson<{
      api_key: string;
      key: Record<string, unknown>;
    }>(first);
    expect(created.api_key).toMatch(/^aabq_prod_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    expect(created.key.key_id).toMatch(/^[0-9a-f]{16}$/);
    expect(created.key).toMatchObject({
      label: 'Admin',
      scopes: ['keys:admin', 'trees:write'],
      tier: 'trusted',
      created_by: 'bootstrap',
      revoked_at: null,
      last_used_at: null,
    });
    const expiresMs = Date.parse(String(created.key.expires_at));
    expect(expiresMs).toBeGreaterThan(before + 89 * 24 * 3600 * 1000);
    expect(expiresMs).toBeLessThan(before + 91 * 24 * 3600 * 1000);
    expect(JSON.stringify(created)).not.toMatch(/key_hash|hash/i);

    const second = await api('/api/v1/admin/keys', {
      token: BOOTSTRAP,
      body: { label: 'Again', scopes: ['keys:admin', 'trees:write'], tier: 'trusted' },
    });
    expect(second.status).toBe(403);
    const problem = await readJson<{ code: string; request_id: string }>(second);
    expect(problem.code).toBe('bootstrap_disabled');
    expect(problem.request_id).toBe(second.headers.get('x-request-id'));
    expectProblemHeaders(second);

    const listWithBootstrap = await api('/api/v1/admin/keys', { token: BOOTSTRAP });
    expect(listWithBootstrap.status).toBe(401);
    expect(listWithBootstrap.headers.get('www-authenticate')).toBe('Bearer');
    expect((await readJson<{ code: string }>(listWithBootstrap)).code).toBe('invalid_api_key');
  });

  it('creates keys with strict validation and scope/tier rules', async () => {
    const admin = await bootstrapAdmin();
    const collaborator = await mintKey(admin.token, {
      label: 'Colaborador',
      scopes: ['trees:write'],
      tier: 'collaborator',
    });
    expect(collaborator.response.status).toBe(201);
    expect(collaborator.key).toMatchObject({
      label: 'Colaborador',
      scopes: ['trees:write'],
      tier: 'collaborator',
      created_by: admin.keyId,
      expires_at: expect.any(String),
    });
    expect(collaborator.token).toMatch(/^aabq_prod_/);

    const noExpiry = await mintKey(admin.token, {
      label: 'No expiry',
      scopes: ['trees:write'],
      tier: 'trusted',
      expires_at: null,
    });
    expect(noExpiry.response.status).toBe(201);
    expect(noExpiry.key.expires_at).toBeNull();
    expect(noExpiry.key.tier).toBe('trusted');

    const list = await api('/api/v1/admin/keys', { token: admin.token });
    expect(list.status).toBe(200);
    const listed = await readJson<{ keys: Array<Record<string, unknown>> }>(list);
    expect(listed.keys).toHaveLength(3);
    expect(JSON.stringify(listed)).not.toMatch(/api_key|key_hash|aabq_/);
    const adminRow = listed.keys.find((key) => key.key_id === admin.keyId);
    expect(adminRow?.last_used_at).toEqual(expect.any(String));

    const invalidBodies: Array<[string, Record<string, unknown>]> = [
      ['collaborator+moderation', { label: 'X', scopes: ['moderation:read'], tier: 'collaborator' }],
      ['collaborator+keysadmin', { label: 'X', scopes: ['keys:admin'], tier: 'collaborator' }],
      ['unknown-scope', { label: 'X', scopes: ['nope'], tier: 'trusted' }],
      ['duplicate-scope', { label: 'X', scopes: ['trees:write', 'trees:write'], tier: 'trusted' }],
      ['empty-scopes', { label: 'X', scopes: [], tier: 'trusted' }],
      ['missing-label', { scopes: ['trees:write'], tier: 'trusted' }],
      ['empty-label', { label: '   ', scopes: ['trees:write'], tier: 'trusted' }],
      ['long-label', { label: 'x'.repeat(81), scopes: ['trees:write'], tier: 'trusted' }],
      ['unknown-field', { label: 'X', scopes: ['trees:write'], tier: 'trusted', extra: 1 }],
      ['bad-tier', { label: 'X', scopes: ['trees:write'], tier: 'admin' }],
      ['past-expiry', { label: 'X', scopes: ['trees:write'], tier: 'trusted', expires_at: '2000-01-01T00:00:00Z' }],
      ['bad-expiry', { label: 'X', scopes: ['trees:write'], tier: 'trusted', expires_at: 'tomorrow' }],
    ];
    for (const [name, body] of invalidBodies) {
      const response = await api('/api/v1/admin/keys', { token: admin.token, body });
      expect(response.status, name).toBe(422);
      expect((await readJson<{ code: string }>(response)).code, name).toBe('validation_error');
    }

    const notAdmin = await api('/api/v1/admin/keys', {
      token: collaborator.token,
      body: { label: 'Nope', scopes: ['trees:write'], tier: 'collaborator' },
    });
    expect(notAdmin.status).toBe(403);
    expect((await readJson<{ code: string }>(notAdmin)).code).toBe('insufficient_scope');

    const unknown = await api('/api/v1/admin/keys', {
      token: generateApiKeyMaterial('prod').token,
      body: { label: 'Nope', scopes: ['trees:write'], tier: 'trusted' },
    });
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('lists and revokes keys idempotently', async () => {
    const admin = await bootstrapAdmin();
    const target = await mintKey(admin.token, { label: 'Target', scopes: ['trees:write'] });

    const revoke = await api(`/api/v1/admin/keys/${target.keyId}/revoke`, {
      method: 'POST',
      token: admin.token,
    });
    expect(revoke.status).toBe(200);
    const revoked = await readJson<Record<string, unknown>>(revoke);
    expect(revoked.revoked_at).toEqual(expect.any(String));

    const again = await api(`/api/v1/admin/keys/${target.keyId}/revoke`, {
      method: 'POST',
      token: admin.token,
    });
    expect(again.status).toBe(200);
    expect((await readJson<Record<string, unknown>>(again)).revoked_at).toBe(revoked.revoked_at);

    const active = await readJson<{ keys: Array<{ key_id: string }> }>(
      await api('/api/v1/admin/keys', { token: admin.token }),
    );
    expect(active.keys.map((key) => key.key_id)).toEqual([admin.keyId]);
    const all = await readJson<{ keys: Array<Record<string, unknown>> }>(
      await api('/api/v1/admin/keys?include_revoked=true', { token: admin.token }),
    );
    expect(all.keys).toHaveLength(2);
    expect(all.keys.find((key) => key.key_id === target.keyId)?.revoked_at).toBe(revoked.revoked_at);

    const badFlag = await api('/api/v1/admin/keys?include_revoked=maybe', { token: admin.token });
    expect(badFlag.status).toBe(422);

    const missing = await api(`/api/v1/admin/keys/${'0'.repeat(16)}/revoke`, {
      method: 'POST',
      token: admin.token,
    });
    expect(missing.status).toBe(404);
    expect((await readJson<{ code: string }>(missing)).code).toBe('not_found');

    const otherActive = await mintKey(admin.token, { label: 'Other active', scopes: ['trees:write'] });
    const forbidden = await api(`/api/v1/admin/keys/${admin.keyId}/revoke`, {
      method: 'POST',
      token: otherActive.token,
    });
    expect(forbidden.status).toBe(403);
    const forbiddenList = await api('/api/v1/admin/keys', { token: otherActive.token });
    expect(forbiddenList.status).toBe(403);

    const useRevoked = await api('/api/v1/submissions', {
      token: target.token,
      body: validSubmission(),
    });
    expect(useRevoked.status).toBe(401);
    expect((await readJson<{ code: string }>(useRevoked)).code).toBe('invalid_api_key');
  });

  it('enforces admin rate limit and keys-creation rate limit', async () => {
    const admin = await bootstrapAdmin();
    const now = Date.now();
    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `admin:${admin.keyId}`,
        now,
      );
    });
    const limited = await api('/api/v1/admin/keys', { token: admin.token });
    expect(limited.status).toBe(429);
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(limited.headers.get('ratelimit-limit')).toBe('300');
    expect(limited.headers.get('ratelimit-remaining')).toBe('0');

    await db((sql) => {
      sql.exec('DELETE FROM token_buckets WHERE bucket_key = ?', `admin:${admin.keyId}`);
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `keys:create:${admin.keyId}`,
        Date.now(),
      );
    });
    const createLimited = await api('/api/v1/admin/keys', {
      token: admin.token,
      body: { label: 'Blocked', scopes: ['trees:write'], tier: 'trusted' },
    });
    expect(createLimited.status).toBe(429);
    expect(createLimited.headers.get('ratelimit-limit')).toBe('10');
  });
});

describe('submission auth and body handling', () => {
  it('requires a valid API key with trees:write', async () => {
    const admin = await bootstrapAdmin();
    const keysOnly = await mintKey(admin.token, {
      label: 'Keys only',
      scopes: ['keys:admin'],
      tier: 'trusted',
    });
    const missing = await api('/api/v1/submissions', { body: validSubmission() });
    expect(missing.status).toBe(401);
    expect(missing.headers.get('www-authenticate')).toBe('Bearer');
    expect((await readJson<{ code: string }>(missing)).code).toBe('invalid_api_key');

    for (const authorization of ['Basic abc', 'Bearer', 'Bearer not-a-key', `Bearer ${generateApiKeyMaterial('dev').token}`]) {
      const response = await api('/api/v1/submissions', {
        headers: { Authorization: authorization },
        body: validSubmission(),
      });
      expect(response.status, authorization).toBe(401);
    }

    const noScope = await api('/api/v1/submissions', {
      token: keysOnly.token,
      body: validSubmission(),
    });
    expect(noScope.status).toBe(403);
    expect((await readJson<{ code: string }>(noScope)).code).toBe('insufficient_scope');
  });

  it('enforces Content-Type, size, UTF-8 and JSON errors before the DO', async () => {
    const admin = await bootstrapAdmin();
    const key = await mintKey(admin.token, { label: 'T', scopes: ['trees:write'], tier: 'trusted' });

    const noContentType = await api('/api/v1/submissions', {
      token: key.token,
      rawBody: JSON.stringify(validSubmission()),
    });
    expect(noContentType.status).toBe(415);
    expect((await readJson<{ code: string }>(noContentType)).code).toBe('unsupported_media_type');

    const textPlain = await api('/api/v1/submissions', {
      token: key.token,
      rawBody: JSON.stringify(validSubmission()),
      contentType: 'text/plain',
    });
    expect(textPlain.status).toBe(415);

    const malformed = await api('/api/v1/submissions', {
      token: key.token,
      rawBody: '{"lat":',
      contentType: 'application/json',
    });
    expect(malformed.status).toBe(400);
    expect((await readJson<{ code: string }>(malformed)).code).toBe('invalid_json');

    const badUtf8 = await api('/api/v1/submissions', {
      token: key.token,
      rawBody: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
      contentType: 'application/json',
    });
    expect(badUtf8.status).toBe(400);
    expect((await readJson<{ code: string }>(badUtf8)).code).toBe('invalid_json');

    const empty = await api('/api/v1/submissions', {
      token: key.token,
      rawBody: '',
      contentType: 'application/json',
    });
    expect(empty.status).toBe(400);

    const tooBig = JSON.stringify({ ...validSubmission(), notes: 'x'.repeat(16400) });
    const oversized = await api('/api/v1/submissions', {
      token: key.token,
      rawBody: tooBig,
      contentType: 'application/json',
    });
    expect(oversized.status).toBe(413);
    expect((await readJson<{ code: string }>(oversized)).code).toBe('payload_too_large');

    const chunked = await api('/api/v1/submissions', {
      token: key.token,
      contentType: 'application/json',
      rawBody: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"lat":10.99,'));
          controller.enqueue(new TextEncoder().encode('"notes":"' + 'y'.repeat(17000) + '"}'));
          controller.close();
        },
      }),
    });
    expect(chunked.status).toBe(413);

    const wrongMethod = await api('/api/v1/submissions', { token: key.token });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('POST, OPTIONS');
  });

  it('validates every submission field and normalizes the payload', async () => {
    const admin = await bootstrapAdmin();
    const key = await mintKey(admin.token, { label: 'Validator', scopes: ['trees:write'], tier: 'trusted' });
    const currentMonth = new Date().toISOString().slice(0, 7);

    const expectProblem = async (body: Record<string, unknown>, status: number, code: string, field?: string) => {
      const response = await api('/api/v1/submissions', { token: key.token, body });
      expect(response.status, JSON.stringify(body)).toBe(status);
      if (status < 400) return;
      const problem = await readJson<{ code: string; errors?: Array<{ field: string }> }>(response);
      expect(problem.code, JSON.stringify(body)).toBe(code);
      if (field) {
        expect(problem.errors?.map((error) => error.field), JSON.stringify(body)).toContain(field);
      }
      expectProblemHeaders(response);
    };

    await expectProblem(validSubmission({ lat: 10.8 }), 422, 'out_of_coverage', 'lat');
    await expectProblem(validSubmission({ lon: -74.96 }), 422, 'out_of_coverage', 'lon');
    await expectProblem(validSubmission({ lat: 11.11 }), 422, 'out_of_coverage', 'lat');
    await expectProblem(validSubmission({ lat: 10.1234567 }), 422, 'validation_error', 'lat');
    await expectProblem(validSubmission({ lat: '10.99' }), 422, 'validation_error', 'lat');
    await expectProblem(validSubmission({ lon: Number.POSITIVE_INFINITY }), 422, 'validation_error', 'lon');
    await expectProblem(validSubmission({ species: 'Especie inexistente' }), 422, 'unknown_species', 'species');
    await expectProblem(validSubmission({ species: 'sin identificar' }), 422, 'unknown_species', 'species');
    await expectProblem(validSubmission({ species: 'Sin identificar', family: 'X' }), 422, 'validation_error', 'family');
    await expectProblem(validSubmission({ species: 'Sin identificar', common_name: 'X' }), 422, 'validation_error', 'common_name');
    await expectProblem(validSubmission({ species: 'Sin identificar', form: 'Shrub' }), 201, '');
    await expectProblem(validSubmission({ form: 'Palm' }), 422, 'validation_error', 'form');
    await expectProblem(validSubmission({ form: 'Bush' }), 422, 'validation_error', 'form');
    const { form: _form, ...noForm } = validSubmission();
    void _form;
    await expectProblem(noForm, 422, 'validation_error', 'form');
    await expectProblem(validSubmission({ family: 'Anacardiaceae' }), 201, '');
    await expectProblem(validSubmission({ family: 'Otra' }), 422, 'validation_error', 'family');
    await expectProblem(validSubmission({ common_name: 'Mango criollo' }), 201, '');
    await expectProblem(validSubmission({ common_name: 'x'.repeat(81) }), 422, 'validation_error', 'common_name');
    await expectProblem(validSubmission({ height_m: 0.4 }), 422, 'validation_error', 'height_m');
    await expectProblem(validSubmission({ height_m: 60.1 }), 422, 'validation_error', 'height_m');
    await expectProblem(validSubmission({ height_m: 0.5 }), 201, '');
    await expectProblem(validSubmission({ height_m: 60 }), 201, '');
    await expectProblem(validSubmission({ dbh_cm: 0.9 }), 422, 'validation_error', 'dbh_cm');
    await expectProblem(validSubmission({ dbh_cm: 500.1 }), 422, 'validation_error', 'dbh_cm');
    await expectProblem(validSubmission({ dbh_cm: 1 }), 201, '');
    await expectProblem(validSubmission({ trunk_count: 0 }), 422, 'validation_error', 'trunk_count');
    await expectProblem(validSubmission({ trunk_count: 21 }), 422, 'validation_error', 'trunk_count');
    await expectProblem(validSubmission({ trunk_count: 1.5 }), 422, 'validation_error', 'trunk_count');
    await expectProblem(validSubmission({ trunk_count: 2 }), 201, '');
    await expectProblem(validSubmission({ estado: 'Podrido' }), 422, 'validation_error', 'estado');
    await expectProblem(validSubmission({ estado: '' }), 201, '');
    await expectProblem(validSubmission({ estado: 'Sano' }), 201, '');
    await expectProblem(validSubmission({ riesgo: 'sin_dato' }), 422, 'validation_error', 'riesgo');
    await expectProblem(validSubmission({ riesgo: '' }), 201, '');
    await expectProblem(validSubmission({ riesgo: 'severo' }), 201, '');
    await expectProblem(validSubmission({ empl: 'foo' }), 422, 'validation_error', 'empl');
    await expectProblem(validSubmission({ empl: 'SCU - Sistema circulación urbana' }), 201, '');
    await expectProblem(validSubmission({ barrio: 'MARTE' }), 422, 'validation_error', 'barrio');
    await expectProblem(validSubmission({ barrio: 'Otro' }), 201, '');
    await expectProblem(validSubmission({ barrio: 'BARRIO ABAJO' }), 201, '');
    await expectProblem(validSubmission({ observed_at: '1999-12' }), 422, 'validation_error', 'observed_at');
    await expectProblem(validSubmission({ observed_at: '2026-02-30' }), 422, 'validation_error', 'observed_at');
    await expectProblem(validSubmission({ observed_at: '2999-01' }), 422, 'validation_error', 'observed_at');
    await expectProblem(validSubmission({ observed_at: '2026/01' }), 422, 'validation_error', 'observed_at');
    await expectProblem(validSubmission({ observed_at: '2000-01' }), 201, '');
    await expectProblem(validSubmission({ observed_at: currentMonth }), 201, '');
    await expectProblem(validSubmission({ observation_source: 'dron' }), 422, 'validation_error', 'observation_source');
    await expectProblem(validSubmission({ observation_source: 'foto' }), 201, '');
    await expectProblem(validSubmission({ notes: 'x'.repeat(1001) }), 422, 'validation_error', 'notes');
    await expectProblem(validSubmission({ notes: 'x'.repeat(1000) }), 201, '');
    await expectProblem(validSubmission({ notes: '🌳'.repeat(1000) }), 201, '');
    await expectProblem(validSubmission({ notes: 'hola\u0000mundo' }), 422, 'validation_error', 'notes');
    await expectProblem(validSubmission({ license_consent: false }), 422, 'validation_error', 'license_consent');
    const { license_consent: _lc, ...noConsent } = validSubmission();
    void _lc;
    await expectProblem(noConsent, 422, 'validation_error', 'license_consent');
    await expectProblem(validSubmission({ unexpected: true }), 422, 'validation_error', 'unexpected');
    await expectProblem(validSubmission({ contributor: {} }), 422, 'validation_error', 'contributor');
    await expectProblem(validSubmission({ contributor: { name: 'Ana' } }), 422, 'validation_error', 'contributor.privacy_consent');
    await expectProblem(
      validSubmission({ contributor: { name: 'Ana', privacy_consent: false } }),
      422,
      'validation_error',
      'contributor.privacy_consent',
    );
    await expectProblem(
      validSubmission({ contributor: { name: 'Ana', privacy_consent: true } }),
      201,
      '',
    );
    await expectProblem(
      validSubmission({ contributor: { email: 'ana@example.com', privacy_consent: true } }),
      201,
      '',
    );
    await expectProblem(
      validSubmission({ contributor: { email: 'not-an-email', privacy_consent: true } }),
      422,
      'validation_error',
      'contributor.email',
    );
    await expectProblem(
      validSubmission({ contributor: { name: 'x'.repeat(81), privacy_consent: true } }),
      422,
      'validation_error',
      'contributor.name',
    );
    await expectProblem(
      validSubmission({ contributor: { email: `${'a'.repeat(250)}@b.co`, privacy_consent: true } }),
      422,
      'validation_error',
      'contributor.email',
    );
    await expectProblem(
      validSubmission({ contributor: { name: 'Ana', privacy_consent: true, extra: 1 } }),
      422,
      'validation_error',
      'contributor.extra',
    );
    await expectProblem(
      validSubmission({ contributor: { privacy_consent: true } }),
      422,
      'validation_error',
      'contributor',
    );
    await expectProblem(validSubmission({ species: 'mangifera INDICA' }), 201, '');
  });

  it('stores normalized payloads for accepted submissions', async () => {
    const admin = await bootstrapAdmin();
    const key = await mintKey(admin.token, { label: 'T', scopes: ['trees:write'], tier: 'trusted' });
    const created = await api('/api/v1/submissions', {
      token: key.token,
      body: validSubmission({
        species: 'Sin identificar',
        form: 'Shrub',
        height_m: 2.5,
        dbh_cm: 10,
        trunk_count: 3,
        estado: 'Sano',
        riesgo: 'ninguno',
        empl: 'SCU - Sistema circulación urbana',
        barrio: 'Otro',
        observation_source: 'vecino',
        observed_at: '2026-01',
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = await readJson<{ id: string; status: string }>(created);
    expect(createdBody.status).toBe('pending');
    const rows = await db((sql) =>
      sql.exec('SELECT * FROM submissions WHERE id = ?', createdBody.id).toArray() as Array<Record<string, unknown>>,
    );
    expect(rows).toHaveLength(1);
    const payload = JSON.parse(String(rows[0].payload_json)) as Record<string, unknown>;
    expect(payload).toMatchObject({
      lat: 10.99,
      lon: -74.8,
      sp: 'Sin identificar',
      cn: 'Sin identificar',
      family: null,
      form: 'Shrub',
      origin: 'Unknown',
      h: 2.5,
      dbh: 10,
      trunk: 3,
      estado: 'Sano',
      riesgo: 'ninguno',
      empl: 'SCU - Sistema circulación urbana',
      barrio: 'Sin barrio',
      observation_source: 'vecino',
      observed_at: '2026-01',
    });
    expect(rows[0].cell).toBe('4396_-29920');
    expect(rows[0].species).toBe('Sin identificar');
    expect(rows[0].license_id).toBe('CC-BY-4.0');
    expect(rows[0].license_consent_at).toEqual(expect.any(String));
    expect(rows[0].contact_enc).toBeNull();
    expect(rows[0].contact_key_id).toBeNull();
    expect(JSON.parse(String(rows[0].payload_json))).toMatchObject({ observation_source: 'vecino' });
    expect(String(rows[0].payload_json)).not.toContain('license_consent');

    const identified = await api('/api/v1/submissions', {
      token: key.token,
      body: validSubmission({ species: 'mangifera INDICA', common_name: 'Mango criollo' }),
    });
    expect(identified.status).toBe(201);
    const identifiedId = (await readJson<{ id: string }>(identified)).id;
    const row2 = await db((sql) =>
      sql.exec('SELECT payload_json FROM submissions WHERE id = ?', identifiedId).one(),
    );
    expect(JSON.parse(String(row2.payload_json))).toMatchObject({
      sp: 'Mangifera indica',
      cn: 'Mango criollo',
      family: 'Anacardiaceae',
      form: 'Tree',
      origin: 'Exotic',
      estado: 'Sin dato',
      riesgo: 'sin_dato',
      empl: 'Sin dato',
      barrio: 'Sin barrio',
    });
  });
});

describe('submission lifecycle, PII, idempotency and auto-approval', () => {
  it('creates pending submissions, hides PII at rest and serves status only to owner credentials', async () => {
    const admin = await bootstrapAdmin();
    const owner = await mintKey(admin.token, { label: 'Owner', scopes: ['trees:write'] });
    const other = await mintKey(admin.token, { label: 'Other', scopes: ['trees:write'] });
    const email = 'maria.secreta@example.com';
    const name = 'María Secreta';
    const created = await api('/api/v1/submissions', {
      token: owner.token,
      body: validSubmission({
        notes: 'nota privada de prueba',
        contributor: { name, email, privacy_consent: true },
      }),
    });
    expect(created.status).toBe(201);
    expectProblemHeaders(created);
    expect(created.headers.get('cache-control')).toBe('no-store');
    const body = await readJson<{
      id: string;
      status: string;
      receipt_token: string;
      created_at: string;
    }>(created);
    expect(body.id).toMatch(/^sub_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(body.status).toBe('pending');
    expect(body.receipt_token).toMatch(/^rct_[A-Za-z0-9_-]{22}$/);
    expect(Number.isNaN(Date.parse(body.created_at))).toBe(false);

    const statusByReceipt = await api(`/api/v1/submissions/${body.id}`, { receipt: body.receipt_token });
    expect(statusByReceipt.status).toBe(200);
    expect(statusByReceipt.headers.get('cache-control')).toBe('no-store');
    const receiptView = await readJson<Record<string, unknown>>(statusByReceipt);
    expect(receiptView).toEqual({
      id: body.id,
      status: 'pending',
      species: 'Mangifera indica',
      lat: 10.99,
      lon: -74.8,
      created_at: body.created_at,
      updated_at: body.created_at,
    });
    expect(JSON.stringify(receiptView)).not.toContain(email);

    const statusByQueryToken = await api(`/api/v1/submissions/${body.id}?token=${body.receipt_token}`);
    expect(statusByQueryToken.status).toBe(401);
    expect(statusByQueryToken.headers.get('www-authenticate')).toBe('Bearer');
    expect((await readJson<{ code: string }>(statusByQueryToken)).code).toBe('invalid_api_key');
    const statusByOwner = await api(`/api/v1/submissions/${body.id}`, { token: owner.token });
    expect(statusByOwner.status).toBe(200);
    expect(await readJson(statusByOwner)).toEqual(receiptView);

    const statusByOther = await api(`/api/v1/submissions/${body.id}`, { token: other.token });
    expect(statusByOther.status).toBe(404);
    expect((await readJson<{ code: string }>(statusByOther)).code).toBe('not_found');

    const wrongReceipt = await api(`/api/v1/submissions/${body.id}`, {
      receipt: 'rct_AAAAAAAAAAAAAAAAAAAAAA',
    });
    expect(wrongReceipt.status).toBe(404);

    const malformedReceipt = await api(`/api/v1/submissions/${body.id}`, { receipt: 'bad' });
    expect(malformedReceipt.status).toBe(401);
    expect(malformedReceipt.headers.get('www-authenticate')).toBe('Bearer');

    const noCreds = await api(`/api/v1/submissions/${body.id}`);
    expect(noCreds.status).toBe(401);

    const missing = await api(`/api/v1/submissions/${'sub_' + '0'.repeat(26)}`, { token: owner.token });
    expect(missing.status).toBe(404);
    const malformedId = await api('/api/v1/submissions/not-a-submission', { token: owner.token });
    expect(malformedId.status).toBe(404);

    // PII is encrypted at rest and absent from public columns/events.
    const stored = await db((sql) => {
      const submissions = sql
        .exec('SELECT * FROM submissions WHERE id = ?', body.id)
        .toArray() as Array<Record<string, unknown>>;
      const events = sql
        .exec('SELECT * FROM submission_events WHERE submission_id = ?', body.id)
        .toArray() as Array<Record<string, unknown>>;
      return { submissions, events };
    });
    expect(stored.submissions).toHaveLength(1);
    const row = stored.submissions[0];
    expect(row.contact_key_id).toBe('v1');
    expect(typeof row.contact_enc).toBe('string');
    expect(String(row.contact_enc)).not.toContain(email);
    expect(String(row.contact_enc)).not.toContain('Maria');
    expect(String(row.contact_enc)).not.toContain('María');
    expect(String(row.payload_json)).not.toContain(email);
    expect(String(row.payload_json)).not.toContain(name);
    expect(row.notes).toBe('nota privada de prueba');
    expect(row.receipt_hash).not.toBe(body.receipt_token);
    expect(row.receipt_hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const allColumns = JSON.stringify(stored);
    expect(allColumns).not.toContain(email);
    expect(allColumns).not.toContain('María Secreta');
    expect(stored.events).toHaveLength(1);
    expect(stored.events[0].event).toBe('created');
    expect(stored.events[0].actor).toBe(owner.keyId);
    expect(String(stored.events[0].data_json)).not.toContain(email);
    const decrypted = await decryptStoredContact(env, body.id, String(row.contact_enc));
    expect(decrypted).toEqual({ email, name });

    // Withdraw by owner key.
    const withdraw = await api(`/api/v1/submissions/${body.id}`, {
      method: 'DELETE',
      token: owner.token,
    });
    expect(withdraw.status).toBe(200);
    const withdrawn = await readJson<Record<string, unknown>>(withdraw);
    expect(withdrawn).toMatchObject({ id: body.id, status: 'withdrawn' });
    const withdrawAgain = await api(`/api/v1/submissions/${body.id}`, {
      method: 'DELETE',
      token: owner.token,
    });
    expect(withdrawAgain.status).toBe(409);
    expect((await readJson<{ code: string }>(withdrawAgain)).code).toBe('invalid_transition');
    const withdrawOther = await api(`/api/v1/submissions/${body.id}`, {
      method: 'DELETE',
      token: other.token,
    });
    expect(withdrawOther.status).toBe(404);

    // Withdraw a second submission by receipt token.
    const second = await api('/api/v1/submissions', { token: owner.token, body: validSubmission() });
    const secondBody = await readJson<{ id: string; receipt_token: string }>(second);
    const withdrawReceipt = await api(`/api/v1/submissions/${secondBody.id}`, {
      method: 'DELETE',
      receipt: secondBody.receipt_token,
    });
    expect(withdrawReceipt.status).toBe(200);
    expect((await readJson<{ status: string }>(withdrawReceipt)).status).toBe('withdrawn');
    const events = await db((sql) =>
      sql
        .exec('SELECT event, actor FROM submission_events WHERE submission_id = ? ORDER BY id', secondBody.id)
        .toArray() as Array<Record<string, unknown>>,
    );
    expect(events).toEqual([
      { event: 'created', actor: owner.keyId },
      { event: 'withdrawn', actor: 'public' },
    ]);
  });

  it('handles idempotency replay, conflicts, per-key scope and expiry', async () => {
    const admin = await bootstrapAdmin();
    const keyA = await mintKey(admin.token, { label: 'A', scopes: ['trees:write'] });
    const keyB = await mintKey(admin.token, { label: 'B', scopes: ['trees:write'] });
    const idem = '11111111-1111-4111-8111-111111111111';
    const first = await api('/api/v1/submissions', {
      token: keyA.token,
      idempotencyKey: idem,
      body: validSubmission(),
    });
    expect(first.status).toBe(201);
    const firstBody = await readJson<{ id: string; status: string; receipt_token: string; created_at: string }>(first);
    expect(firstBody.receipt_token).toMatch(/^rct_/);

    const countsAfterFirst = await db((sql) => ({
      submissions: Number(sql.exec('SELECT COUNT(*) AS c FROM submissions').one().c),
      events: Number(sql.exec('SELECT COUNT(*) AS c FROM submission_events').one().c),
      idempotency: Number(sql.exec('SELECT COUNT(*) AS c FROM idempotency').one().c),
      bucket: sql
        .exec('SELECT tokens FROM token_buckets WHERE bucket_key = ?', `submit:hour:${keyA.keyId}`)
        .one().tokens,
    }));
    expect(countsAfterFirst).toMatchObject({ submissions: 1, events: 1, idempotency: 1 });

    const replay = await api('/api/v1/submissions', {
      token: keyA.token,
      idempotencyKey: idem,
      body: validSubmission(),
    });
    expect(replay.status).toBe(200);
    const replayBody = await readJson<Record<string, unknown>>(replay);
    expect(replayBody).toEqual({
      id: firstBody.id,
      status: 'pending',
      created_at: firstBody.created_at,
    });
    expect(replayBody).not.toHaveProperty('receipt_token');
    expect(replay.headers.get('cache-control')).toBe('no-store');
    const countsAfterReplay = await db((sql) => ({
      submissions: Number(sql.exec('SELECT COUNT(*) AS c FROM submissions').one().c),
      events: Number(sql.exec('SELECT COUNT(*) AS c FROM submission_events').one().c),
      idempotency: Number(sql.exec('SELECT COUNT(*) AS c FROM idempotency').one().c),
      bucket: sql
        .exec('SELECT tokens FROM token_buckets WHERE bucket_key = ?', `submit:hour:${keyA.keyId}`)
        .one().tokens,
    }));
    expect(countsAfterReplay).toEqual(countsAfterFirst);

    const changed = await api('/api/v1/submissions', {
      token: keyA.token,
      idempotencyKey: idem,
      body: validSubmission({ notes: 'cuerpo distinto' }),
    });
    expect(changed.status).toBe(409);
    expect((await readJson<{ code: string }>(changed)).code).toBe('idempotency_conflict');

    const otherKey = await api('/api/v1/submissions', {
      token: keyB.token,
      idempotencyKey: idem,
      body: validSubmission(),
    });
    expect(otherKey.status).toBe(201);
    expect((await readJson<{ id: string }>(otherKey)).id).not.toBe(firstBody.id);

    const badIdempotencyKeys = [
      'has spaces',
      'x'.repeat(129),
      'not-a-uuid',
      '11111111-1111-3111-8111-111111111111', // wrong version nibble
      '11111111-1111-4111-c111-111111111111', // wrong variant nibble
      '11111111-1111-4111-8111-11111111111A', // uppercase hex
      '11111111111141118111111111111111', // missing hyphens
      '11111111-1111-4111-8111-1111111111110', // too long
    ];
    for (const badKey of badIdempotencyKeys) {
      const response = await api('/api/v1/submissions', {
        token: keyA.token,
        idempotencyKey: badKey,
        body: validSubmission(),
      });
      expect(response.status, badKey).toBe(422);
      const problem = await readJson<{ code: string; errors?: Array<{ field: string }> }>(response);
      expect(problem.code, badKey).toBe('validation_error');
      expect(problem.errors?.map((error) => error.field), badKey).toContain('Idempotency-Key');
    }
    const uppercaseUuid = '11111111-1111-4111-8111-11111111111A';
    const upperResponse = await api('/api/v1/submissions', {
      token: keyA.token,
      idempotencyKey: uppercaseUuid,
      body: validSubmission(),
    });
    expect(upperResponse.status).toBe(422);

    await db((sql) => {
      sql.exec(
        "UPDATE idempotency SET expires_at = '2000-01-01T00:00:00.000Z' WHERE key_id = ? AND idempotency_key = ?",
        keyA.keyId,
        idem,
      );
    });
    const afterExpiry = await api('/api/v1/submissions', {
      token: keyA.token,
      idempotencyKey: idem,
      body: validSubmission(),
    });
    expect(afterExpiry.status).toBe(201);
    const afterBody = await readJson<{ id: string }>(afterExpiry);
    expect(afterBody.id).not.toBe(firstBody.id);
    const row = await db((sql) =>
      sql
        .exec('SELECT submission_id FROM idempotency WHERE key_id = ? AND idempotency_key = ?', keyA.keyId, idem)
        .one(),
    );
    expect(row.submission_id).toBe(afterBody.id);
  });

  it('auto-approves only for trusted keys with moderation:write and publishes /additions', async () => {
    const admin = await bootstrapAdmin();
    const moderator = await mintKey(admin.token, {
      label: 'Moderator',
      scopes: ['trees:write', 'moderation:write'],
      tier: 'trusted',
    });
    const trustedNoMod = await mintKey(admin.token, {
      label: 'Trusted no mod',
      scopes: ['trees:write'],
      tier: 'trusted',
    });
    const collaborator = await mintKey(admin.token, { label: 'Colab', scopes: ['trees:write'] });

    for (const token of [trustedNoMod.token, collaborator.token]) {
      const denied = await api('/api/v1/submissions?auto_approve=true', {
        token,
        body: validSubmission(),
      });
      expect(denied.status).toBe(403);
      expect((await readJson<{ code: string }>(denied)).code).toBe('insufficient_scope');
    }

    const created = await api('/api/v1/submissions?auto_approve=true', {
      token: moderator.token,
      body: validSubmission({
        species: 'Plectrocarpa arborea',
        height_m: 12,
        dbh_cm: 30,
        trunk_count: 2,
        estado: 'Sano',
        riesgo: 'ninguno',
        empl: 'AN - Anden',
        barrio: 'BARRIO ABAJO',
        observation_source: 'campo',
        notes: 'nota interna',
      }),
    });
    expect(created.status).toBe(201);
    const body = await readJson<{ id: string; status: string; receipt_token: string; created_at: string }>(created);
    expect(body.status).toBe('approved');

    const second = await api('/api/v1/submissions?auto_approve=true', {
      token: moderator.token,
      body: validSubmission({ species: 'Hyophorbe lagenicaulis', form: 'Palm' }),
    });
    expect(second.status).toBe(201);
    const secondBody = await readJson<{ id: string; status: string; created_at: string }>(second);
    expect(secondBody.status).toBe('approved');

    const pending = await api('/api/v1/submissions', {
      token: moderator.token,
      body: validSubmission(),
    });
    expect((await readJson<{ status: string }>(pending)).status).toBe('pending');

    const state = await db((sql) => ({
      submissions: sql
        .exec('SELECT id, status, reviewer, reviewed_at, payload_json, notes FROM submissions ORDER BY created_at, id')
        .toArray(),
      additions: sql
        .exec('SELECT id, submission_id, payload_json, lat, lon, cell, species, export_batch FROM additions ORDER BY created_at, id')
        .toArray(),
      events: sql
        .exec('SELECT submission_id, event, actor, data_json FROM submission_events ORDER BY id')
        .toArray(),
      sequences: sql.exec('SELECT name, next_value FROM sequences').toArray(),
    }));
    expect(state.submissions).toHaveLength(3);
    const approvedRows = state.submissions.filter((row) => row.status === 'approved');
    expect(approvedRows).toHaveLength(2);
    for (const row of approvedRows) {
      expect(row.reviewer).toBe(moderator.keyId);
      expect(row.reviewed_at).toEqual(expect.any(String));
    }
    expect(state.additions).toHaveLength(2);
    expect(state.additions[0].export_batch).toBeNull();
    expect(state.additions[0].id).toMatch(/^AP-\d{8}-000001$/);
    expect(state.additions[1].id).toMatch(/^AP-\d{8}-000002$/);
    expect(state.additions[0].submission_id).toBe(body.id);
    const additionPayload = JSON.parse(String(state.additions[0].payload_json)) as Record<string, unknown>;
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    expect(String(state.additions[0].id).startsWith(`AP-${today}-`)).toBe(true);
    expect(additionPayload).toEqual({
      id: state.additions[0].id,
      submission_id: body.id,
      lat: 10.99,
      lon: -74.8,
      sp: 'Plectrocarpa arborea',
      cn: expect.any(String),
      family: expect.any(String),
      form: 'Tree',
      origin: expect.any(String),
      h: 12,
      dbh: 30,
      trunk: 2,
      estado: 'Sano',
      riesgo: 'ninguno',
      empl: 'AN - Anden',
      barrio: 'BARRIO ABAJO',
      source: 'aporte_ciudadano',
    });
    expect(JSON.stringify(additionPayload)).not.toContain('nota interna');
    expect(state.events.map((event) => event.event)).toEqual(['created', 'approved', 'created', 'approved', 'created']);
    const approvedEvent = state.events.find((event) => event.event === 'approved');
    expect(approvedEvent?.actor).toBe(moderator.keyId);
    expect(String(approvedEvent?.data_json)).toContain('addition_id');
    expect(JSON.stringify(state.events)).not.toContain('nota interna');
    expect(state.sequences[0]).toMatchObject({ next_value: 3 });

    // The shared approval helper refuses non-pending rows.
    const misuse = await runInDurableObject(
      exports.CensusStore.get(exports.CensusStore.idFromName('global')),
      (_instance, doState) => {
        const sql = doState.storage.sql;
        const row = sql.exec("SELECT * FROM submissions WHERE status = 'approved' LIMIT 1").one();
        try {
          approveSubmissionTx(
            sql,
            row as unknown as Parameters<typeof approveSubmissionTx>[1],
            'reviewer',
            Date.now(),
          );
          return 'no-throw';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
    );
    expect(misuse).toContain('invalid_transition');
    const additionsAfterMisuse = await db((sql) =>
      Number(sql.exec('SELECT COUNT(*) AS c FROM additions').one().c),
    );
    expect(additionsAfterMisuse).toBe(2);

    const tag = nonce();
    const list = await api(`/api/v1/additions?_t=${tag}&limit=100`);
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('public, max-age=60');
    expect(list.headers.get('access-control-allow-origin')).toBe('*');
    expect(list.headers.get('x-content-type-options')).toBe('nosniff');
    expect(list.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    const page = await readJson<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(list);
    expect(page.next_cursor).toBeNull();
    expect(page.items).toHaveLength(2);
    expect(Object.keys(page.items[0]).sort()).toEqual(
      ['barrio', 'cn', 'dbh', 'empl', 'estado', 'family', 'form', 'h', 'id', 'lat', 'lon', 'origin', 'riesgo', 'source', 'sp', 'submission_id', 'trunk'].sort(),
    );
    expect(page.items[0]).toMatchObject({
      source: 'aporte_ciudadano',
      submission_id: body.id,
      id: state.additions[0].id,
    });

    const firstPage = await readJson<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(
      await api(`/api/v1/additions?_t=${tag}&limit=1`),
    );
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.next_cursor).toEqual(expect.any(String));
    const nextUrl = `/api/v1/additions?_t=${tag}&limit=1&cursor=${encodeURIComponent(String(firstPage.next_cursor))}`;
    const secondPage = await readJson<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(
      await api(nextUrl),
    );
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0].id).not.toBe(firstPage.items[0].id);
    expect(secondPage.next_cursor).toBeNull();

    const futureSince = await readJson<{ items: unknown[]; next_cursor: null }>(
      await api(`/api/v1/additions?_t=${tag}&since=2999-01-01T00:00:00Z`),
    );
    expect(futureSince.items).toEqual([]);
    expect(futureSince.next_cursor).toBeNull();
    const sinceNow = await readJson<{ items: unknown[] }>(
      await api(`/api/v1/additions?_t=${tag}&since=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}`),
    );
    expect(sinceNow.items).toHaveLength(2);

    const badCursor = await api(`/api/v1/additions?_t=${tag}&cursor=garbage`);
    expect(badCursor.status).toBe(400);
    expect((await readJson<{ code: string }>(badCursor)).code).toBe('invalid_cursor');
    for (const query of ['limit=0', 'limit=501', 'limit=abc', 'since=not-a-date', 'since=']) {
      const bad = await api(`/api/v1/additions?_t=${tag}&${query}`);
      expect(bad.status, query).toBe(400);
      expect((await readJson<{ code: string }>(bad)).code, query).toBe('validation_error');
    }
    const badAuto = await api('/api/v1/submissions?auto_approve=maybe', {
      token: moderator.token,
      body: validSubmission(),
    });
    expect(badAuto.status).toBe(422);
  });
});

describe('rate limits, daily cap, CORS and request id', () => {
  it('rate limits collaborator submissions per hour with 429 headers', async () => {
    const admin = await bootstrapAdmin();
    const collaborator = await mintKey(admin.token, { label: 'Colab', scopes: ['trees:write'] });
    const trusted = await mintKey(admin.token, { label: 'Trusted', scopes: ['trees:write'], tier: 'trusted' });
    const now = Date.now();
    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `submit:hour:${collaborator.keyId}`,
        now,
      );
    });
    const limited = await api('/api/v1/submissions', {
      token: collaborator.token,
      body: validSubmission(),
    });
    expect(limited.status).toBe(429);
    const problem = await readJson<{ code: string; request_id: string }>(limited);
    expect(problem.code).toBe('rate_limited');
    expect(problem.request_id).toBe(limited.headers.get('x-request-id'));
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(limited.headers.get('ratelimit-limit')).toBe('20');
    expect(limited.headers.get('ratelimit-remaining')).toBe('0');
    expect(limited.headers.get('ratelimit-reset')).toMatch(/^\d+$/);
    expectProblemHeaders(limited);

    const other = await api('/api/v1/submissions', { token: trusted.token, body: validSubmission() });
    expect(other.status).toBe(201);
  });

  it('rate limits additions per IP hash', async () => {
    const ip = '198.51.100.23';
    const ipHash = await hashClientIp(env.IP_HASH_SECRET, utcDay(Date.now()), ip);
    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `additions:ip:${ipHash}`,
        Date.now(),
      );
    });
    const limited = await api(`/api/v1/additions?_t=${nonce()}`, { ip });
    expect(limited.status).toBe(429);
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
    expect(limited.headers.get('ratelimit-limit')).toBe('60');
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
  });

  it('enforces the 2000/day global cap without breaking reads/status/admin or idempotent replay', async () => {
    const admin = await bootstrapAdmin();
    const key = await mintKey(admin.token, { label: 'Trusted', scopes: ['trees:write'], tier: 'trusted' });
    const day = utcDay(Date.now());
    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO daily_counters (counter_key, value, updated_at) VALUES (?, 1999, ?)',
        `submissions:global:${day}`,
        new Date().toISOString(),
      );
    });
    const idem = '22222222-2222-4222-9222-222222222222';
    const first = await api('/api/v1/submissions', {
      token: key.token,
      idempotencyKey: idem,
      body: validSubmission(),
    });
    expect(first.status).toBe(201);
    const firstBody = await readJson<{ id: string }>(first);
    const counter = await db((sql) =>
      sql.exec('SELECT value FROM daily_counters WHERE counter_key = ?', `submissions:global:${day}`).one(),
    );
    expect(Number(counter.value)).toBe(2000);

    const blocked = await api('/api/v1/submissions', { token: key.token, body: validSubmission() });
    expect(blocked.status).toBe(503);
    const blockedProblem = await readJson<{ code: string; request_id: string }>(blocked);
    expect(blockedProblem.code).toBe('daily_cap_reached');
    expect(blockedProblem.request_id).toBe(blocked.headers.get('x-request-id'));
    expect(blocked.headers.get('retry-after')).toMatch(/^\d+$/);
    expectProblemHeaders(blocked);

    const replay = await api('/api/v1/submissions', {
      token: key.token,
      idempotencyKey: idem,
      body: validSubmission(),
    });
    expect(replay.status).toBe(200);
    expect((await readJson<{ id: string }>(replay)).id).toBe(firstBody.id);

    const health = await api('/api/v1/health');
    expect(health.status).toBe(200);
    const status = await api(`/api/v1/submissions/${firstBody.id}`, { token: key.token });
    expect(status.status).toBe(200);
    const additions = await api(`/api/v1/additions?_t=${nonce()}`);
    expect(additions.status).toBe(200);
    const adminList = await api('/api/v1/admin/keys', { token: admin.token });
    expect(adminList.status).toBe(200);
  });

  it('applies CORS allowlist/wildcard rules, request id hygiene and security headers', async () => {
    const admin = await bootstrapAdmin();
    const allowedOrigin = 'https://arboladoabiertobq.wsalas.com';
    const evil = 'https://evil.example';

    const health = await api('/api/v1/health', { origin: evil });
    expect(health.headers.get('access-control-allow-origin')).toBe('*');
    expect(health.headers.get('cache-control')).toBe('no-store');

    const allowed = await api('/api/v1/admin/keys', {
      token: admin.token,
      origin: allowedOrigin,
      headers: { 'X-Request-Id': 'client-supplied', 'X-Internal-Request-Id': 'evil-internal' },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(allowedOrigin);
    expect(allowed.headers.get('access-control-allow-credentials')).toBeNull();
    expect(allowed.headers.get('vary')).toContain('Origin');
    const requestId = allowed.headers.get('x-request-id');
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestId).not.toBe('client-supplied');
    expect(requestId).not.toBe('evil-internal');

    const sameOrigin = await api('/api/v1/health', { origin: BASE });
    expect(sameOrigin.headers.get('access-control-allow-origin')).toBe('*');

    const deniedOrigin = await api('/api/v1/admin/keys', { token: admin.token, origin: evil });
    expect(deniedOrigin.status).toBe(200);
    expect(deniedOrigin.headers.get('access-control-allow-origin')).toBeNull();

    const sameOriginPrivate = await api('/api/v1/admin/keys', { token: admin.token, origin: BASE });
    expect(sameOriginPrivate.headers.get('access-control-allow-origin')).toBe(BASE);

    const preflightPrivate = await api('/api/v1/submissions', {
      method: 'OPTIONS',
      origin: allowedOrigin,
      headers: { 'Access-Control-Request-Headers': 'Authorization, Content-Type' },
    });
    expect(preflightPrivate.status).toBe(204);
    expect(preflightPrivate.headers.get('access-control-allow-origin')).toBe(allowedOrigin);
    expect(preflightPrivate.headers.get('access-control-allow-methods')).toContain('POST');
    expect(preflightPrivate.headers.get('access-control-allow-headers')).toContain('Authorization');
    expect(preflightPrivate.headers.get('access-control-allow-credentials')).toBeNull();
    expect(preflightPrivate.headers.get('vary')).toContain('Origin');

    const preflightEvil = await api('/api/v1/submissions', { method: 'OPTIONS', origin: evil });
    expect(preflightEvil.status).toBe(204);
    expect(preflightEvil.headers.get('access-control-allow-origin')).toBeNull();

    const preflightPublic = await api('/api/v1/additions', { method: 'OPTIONS', origin: evil });
    expect(preflightPublic.status).toBe(204);
    expect(preflightPublic.headers.get('access-control-allow-origin')).toBe('*');

    const errorWithClientId = await api('/api/v1/submissions', {
      token: admin.token,
      headers: { 'X-Request-Id': 'client-123', 'X-Internal-Client-IP-Hash': 'fake' },
      body: validSubmission({ lat: 0 }),
    });
    expect(errorWithClientId.status).toBe(422);
    const problem = await readJson<{ request_id: string; instance: string }>(errorWithClientId);
    expect(problem.request_id).not.toBe('client-123');
    expect(problem.request_id).toBe(errorWithClientId.headers.get('x-request-id'));
    expect(problem.instance).toBe('/api/v1/submissions');
    expectProblemHeaders(errorWithClientId, problem.request_id);
    expect(errorWithClientId.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('enforces hard UTC-day per-key quotas with midnight retry and no side effects on rejection', async () => {
    const admin = await bootstrapAdmin();
    const colab = await mintKey(admin.token, { label: 'Colab', scopes: ['trees:write'] });
    const trusted = await mintKey(admin.token, {
      label: 'Trusted',
      scopes: ['trees:write'],
      tier: 'trusted',
    });
    const day = utcDay(Date.now());
    const nowIso = new Date().toISOString();
    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO daily_counters (counter_key, value, updated_at) VALUES (?, 199, ?)',
        `submit:key:${colab.keyId}:${day}`,
        nowIso,
      );
      sql.exec(
        'INSERT OR REPLACE INTO daily_counters (counter_key, value, updated_at) VALUES (?, 999, ?)',
        `submit:key:${trusted.keyId}:${day}`,
        nowIso,
      );
    });

    const colabAllowed = await api('/api/v1/submissions', {
      token: colab.token,
      body: validSubmission(),
    });
    expect(colabAllowed.status).toBe(201);
    const colabDenied = await api('/api/v1/submissions', {
      token: colab.token,
      body: validSubmission(),
    });
    expect(colabDenied.status).toBe(429);
    const colabProblem = await readJson<{ code: string; request_id: string }>(colabDenied);
    expect(colabProblem.code).toBe('rate_limited');
    expect(colabDenied.headers.get('ratelimit-limit')).toBe('200');
    expect(colabDenied.headers.get('ratelimit-remaining')).toBe('0');
    expect(colabDenied.headers.get('ratelimit-reset')).toBe(colabDenied.headers.get('retry-after'));
    const midnightNow = secondsUntilUtcMidnight(Date.now());
    expect(Math.abs(Number(colabDenied.headers.get('retry-after')) - midnightNow)).toBeLessThanOrEqual(2);
    expectProblemHeaders(colabDenied, colabProblem.request_id);

    const trustedAllowed = await api('/api/v1/submissions', {
      token: trusted.token,
      body: validSubmission(),
    });
    expect(trustedAllowed.status).toBe(201);
    const trustedDenied = await api('/api/v1/submissions', {
      token: trusted.token,
      body: validSubmission(),
    });
    expect(trustedDenied.status).toBe(429);
    expect((await readJson<{ code: string }>(trustedDenied)).code).toBe('rate_limited');
    expect(trustedDenied.headers.get('ratelimit-limit')).toBe('1000');
    expect(trustedDenied.headers.get('ratelimit-remaining')).toBe('0');
    expect(trustedDenied.headers.get('ratelimit-reset')).toBe(trustedDenied.headers.get('retry-after'));
    const midnightNow2 = secondsUntilUtcMidnight(Date.now());
    expect(Math.abs(Number(trustedDenied.headers.get('retry-after')) - midnightNow2)).toBeLessThanOrEqual(2);

    const state = await db((sql) => {
      const counters = Object.fromEntries(
        (sql.exec('SELECT counter_key, value FROM daily_counters').toArray() as Array<{ counter_key: string; value: number }>).map(
          (row) => [row.counter_key, Number(row.value)],
        ),
      );
      const hours = Object.fromEntries(
        (sql.exec('SELECT bucket_key, tokens FROM token_buckets').toArray() as Array<{ bucket_key: string; tokens: number }>).map(
          (row) => [row.bucket_key, Number(row.tokens)],
        ),
      );
      return {
        counters,
        hours,
        submissions: Number(sql.exec('SELECT COUNT(*) AS c FROM submissions').one().c),
        events: Number(sql.exec('SELECT COUNT(*) AS c FROM submission_events').one().c),
      };
    });
    expect(state.submissions).toBe(2);
    expect(state.events).toBe(2);
    expect(state.counters[`submit:key:${colab.keyId}:${day}`]).toBe(200);
    expect(state.counters[`submit:key:${trusted.keyId}:${day}`]).toBe(1000);
    expect(state.counters[`submissions:global:${day}`]).toBe(2);
    expect(state.hours[`submit:hour:${colab.keyId}`]).toBeCloseTo(19, 5);
    expect(state.hours[`submit:hour:${trusted.keyId}`]).toBeCloseTo(59, 5);
  });

  it('serves additions from the cache for identical canonical URLs and canonicalizes query order', async () => {
    const admin = await bootstrapAdmin();
    const moderator = await mintKey(admin.token, {
      label: 'Mod',
      scopes: ['trees:write', 'moderation:write'],
      tier: 'trusted',
    });
    const created = await api('/api/v1/submissions?auto_approve=true', {
      token: moderator.token,
      body: validSubmission(),
    });
    expect(created.status).toBe(201);

    const tag = nonce();
    const first = await api(`/api/v1/additions?limit=1&_t=${tag}`);
    expect(first.status).toBe(200);
    expect((await readJson<{ items: unknown[] }>(first)).items).toHaveLength(1);
    const firstRequestId = first.headers.get('x-request-id');

    await db((sql) => {
      sql.exec('DELETE FROM additions');
    });

    const cached = await api(`/api/v1/additions?limit=1&_t=${tag}`);
    expect(cached.status).toBe(200);
    expect(cached.headers.get('cache-control')).toBe('public, max-age=60');
    expect(cached.headers.get('access-control-allow-origin')).toBe('*');
    expect(cached.headers.get('x-request-id')).not.toBe(firstRequestId);
    const cachedBody = await readJson<{ items: unknown[]; next_cursor: null }>(cached);
    expect(cachedBody.items).toHaveLength(1);
    expect(cachedBody.next_cursor).toBeNull();

    const reordered = await api(`/api/v1/additions?_t=${tag}&limit=1`);
    expect(reordered.status).toBe(200);
    expect((await readJson<{ items: unknown[] }>(reordered)).items).toHaveLength(1);
    expect(reordered.headers.get('x-request-id')).not.toBe(cached.headers.get('x-request-id'));

    const differentQuery = await api(`/api/v1/additions?limit=2&_t=${tag}`);
    expect(differentQuery.status).toBe(200);
    expect((await readJson<{ items: unknown[] }>(differentQuery)).items).toHaveLength(0);
  });
});
