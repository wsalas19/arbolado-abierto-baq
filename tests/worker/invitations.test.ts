import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashApiKey, parseApiKey, sha256Base64Url, utcDay } from '../../worker/crypto.ts';
import { migrate, SCHEMA_VERSION } from '../../worker/migrations.ts';

const BASE = 'https://example.com';
const ALLOWED_ORIGIN = 'https://arboladoabiertobq.wsalas.com';
const DAY_MS = 24 * 60 * 60 * 1000;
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

interface ApiOptions {
  method?: string;
  token?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  origin?: string;
  ip?: string;
  contentType?: string | null;
}

async function api(path: string, options: ApiOptions = {}): Promise<Response> {
  const method = options.method ?? (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.origin) headers.Origin = options.origin;
  if (options.ip) headers['CF-Connecting-IP'] = options.ip;
  let body: string | undefined;
  if (options.rawBody !== undefined) body = options.rawBody;
  else if (options.body !== undefined) {
    if (!('Content-Type' in headers) && options.contentType !== null) {
      headers['Content-Type'] = options.contentType ?? 'application/json';
    }
    body = JSON.stringify(options.body);
  }
  if (options.contentType && !headers['Content-Type']) headers['Content-Type'] = options.contentType;
  return exports.default.fetch(new Request(`${BASE}${path}`, { method, headers, body }));
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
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

async function bootstrapAdmin(): Promise<{ token: string; keyId: string }> {
  const response = await api('/api/v1/admin/keys', {
    token: BOOTSTRAP,
    body: { label: 'Admin', scopes: ALL_SCOPES, tier: 'trusted' },
  });
  expect(response.status).toBe(201);
  const data = await readJson<{ api_key: string; key: { key_id: string } }>(response);
  return { token: data.api_key, keyId: data.key.key_id };
}

async function mintKey(adminToken: string, scopes: string[], tier = 'collaborator'): Promise<{ token: string; keyId: string }> {
  const response = await api('/api/v1/admin/keys', {
    token: adminToken,
    body: { label: scopes.join(','), scopes, tier },
  });
  expect(response.status).toBe(201);
  const data = await readJson<{ api_key: string; key: { key_id: string } }>(response);
  return { token: data.api_key, keyId: data.key.key_id };
}

interface InvitationCreated {
  id: string;
  label: string;
  key_valid_days: number;
  created_by: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  key_id: string | null;
  key_expires_at: string | null;
  status: string;
  token: string;
  url: string;
}

async function createInvitation(
  adminToken: string,
  body: Record<string, unknown> = { label: 'Invitación' },
): Promise<InvitationCreated> {
  const response = await api('/api/v1/admin/invitations', { token: adminToken, body });
  expect(response.status).toBe(201);
  return readJson<InvitationCreated>(response);
}

async function db<T>(fn: (sql: SqlStorage) => T): Promise<T> {
  const stub = exports.CensusStore.get(exports.CensusStore.idFromName('global'));
  return runInDurableObject(stub, (_instance, state) => fn(state.storage.sql));
}

beforeEach(async () => {
  await db((sql) => {
    for (const table of [
      'sessions',
      'invitations',
      'export_items',
      'idempotency',
      'submission_events',
      'additions',
      'submissions',
      'exports',
      'api_keys',
      'token_buckets',
      'daily_counters',
      'sequences',
    ]) {
      sql.exec(`DELETE FROM ${table}`);
    }
  });
});

describe('admin invitations', () => {
  it('requires keys:admin, validates the body and returns one-time token/url with hash-only storage', async () => {
    const admin = await bootstrapAdmin();
    const contributor = await mintKey(admin.token, ['trees:write']);

    expect((await api('/api/v1/admin/invitations')).status).toBe(401);
    const forbidden = await api('/api/v1/admin/invitations', {
      token: contributor.token,
      body: { label: 'No permitido' },
    });
    expect(forbidden.status).toBe(403);
    expect((await readJson<{ code: string }>(forbidden)).code).toBe('insufficient_scope');

    const invalidBodies: Array<Record<string, unknown>> = [
      {},
      { label: '' },
      { label: '   ' },
      { label: 'x'.repeat(81) },
      { label: 'ok', extra: true },
      { label: 'ok', expires_in_days: 0 },
      { label: 'ok', expires_in_days: 31 },
      { label: 'ok', expires_in_days: 1.5 },
      { label: 'ok', expires_in_days: '7' },
      { label: 'ok', key_valid_days: 0 },
      { label: 'ok', key_valid_days: 366 },
      { label: 'ok', key_valid_days: 9.5 },
    ];
    for (const body of invalidBodies) {
      const response = await api('/api/v1/admin/invitations', { token: admin.token, body });
      expect(response.status, JSON.stringify(body)).toBe(422);
      const problem = await readJson<{ code: string; errors?: Array<{ field: string }> }>(response);
      expect(problem.code).toBe('validation_error');
      expect(problem.errors?.length).toBeGreaterThan(0);
    }

    const before = Date.now();
    const created = await createInvitation(admin.token, { label: '  Equipo norte  ' });
    const after = Date.now();
    expect(created.id).toMatch(/^inv_[A-Za-z0-9]{26}$/);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.url).toBe(`${ALLOWED_ORIGIN}/aportar/#invitacion=${created.token}`);
    expect(created).toMatchObject({
      label: 'Equipo norte',
      key_valid_days: 90,
      created_by: admin.keyId,
      used_at: null,
      revoked_at: null,
      key_id: null,
      key_expires_at: null,
      status: 'active',
    });
    const expires = Date.parse(created.expires_at);
    expect(expires).toBeGreaterThanOrEqual(before + 7 * DAY_MS - 1000);
    expect(expires).toBeLessThanOrEqual(after + 7 * DAY_MS + 1000);

    const custom = await createInvitation(admin.token, {
      label: 'Corta',
      expires_in_days: 30,
      key_valid_days: 365,
    });
    expect(custom.key_valid_days).toBe(365);
    expect(Date.parse(custom.expires_at) - Date.parse(custom.created_at)).toBe(30 * DAY_MS);

    const stored = await db((sql) => {
      const rows = sql.exec('SELECT * FROM invitations ORDER BY created_at ASC, id ASC').toArray();
      const buckets = sql
        .exec('SELECT bucket_key, tokens FROM token_buckets WHERE bucket_key = ?', `invite:key:${admin.keyId}:hour`)
        .toArray();
      return { rows, buckets };
    });
    expect(stored.rows).toHaveLength(2);
    const row = stored.rows.find((item) => String(item.id) === created.id);
    expect(row).toBeDefined();
    expect(String(row?.token_hash)).toBe(await sha256Base64Url(created.token));
    expect(String(row?.token_hash)).not.toBe(created.token);
    expect(JSON.stringify(stored.rows)).not.toContain(created.token);
    expect(JSON.stringify(stored.rows)).not.toContain(custom.token);
    expect(stored.buckets).toHaveLength(1);
    expect(Number(stored.buckets[0].tokens)).toBeLessThanOrEqual(19);

    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `invite:key:${admin.keyId}:hour`,
        Date.now(),
      );
    });
    const limited = await api('/api/v1/admin/invitations', {
      token: admin.token,
      body: { label: 'Una más' },
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('ratelimit-limit')).toBe('20');
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
  });

  it('lists metadata with keyset pagination and never exposes tokens or hashes', async () => {
    const admin = await bootstrapAdmin();
    const created: InvitationCreated[] = [];
    for (const label of ['Norte', 'Centro', 'Sur']) {
      created.push(await createInvitation(admin.token, { label }));
    }

    const first = await api('/api/v1/admin/invitations?limit=2', { token: admin.token });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const firstText = await first.text();
    expect(firstText).not.toContain('token_hash');
    for (const invitation of created) expect(firstText).not.toContain(invitation.token);
    const page1 = JSON.parse(firstText) as {
      items: Array<Record<string, unknown>>;
      next_cursor: string | null;
    };
    expect(page1.items).toHaveLength(2);
    expect(page1.next_cursor).toEqual(expect.any(String));
    expect(page1.items[0]).toMatchObject({
      id: expect.stringMatching(/^inv_/),
      label: expect.any(String),
      key_valid_days: 90,
      created_by: admin.keyId,
      created_at: expect.any(String),
      expires_at: expect.any(String),
      used_at: null,
      revoked_at: null,
      key_id: null,
      key_expires_at: null,
      status: 'active',
    });
    expect(page1.items[0]).not.toHaveProperty('token');
    expect(page1.items[0]).not.toHaveProperty('token_hash');

    const second = await api(
      `/api/v1/admin/invitations?limit=2&cursor=${encodeURIComponent(String(page1.next_cursor))}`,
      { token: admin.token },
    );
    expect(second.status).toBe(200);
    const page2 = await readJson<{ items: Array<{ id: string }>; next_cursor: string | null }>(second);
    expect(page2.items).toHaveLength(1);
    expect(page2.next_cursor).toBeNull();
    const seen = [...page1.items.map((item) => String(item.id)), ...page2.items.map((item) => item.id)];
    expect(new Set(seen)).toEqual(new Set(created.map((item) => item.id)));

    expect((await api('/api/v1/admin/invitations?limit=101', { token: admin.token })).status).toBe(422);
    expect((await api('/api/v1/admin/invitations?limit=0', { token: admin.token })).status).toBe(422);
    const badCursor = await api('/api/v1/admin/invitations?cursor=garbage', { token: admin.token });
    expect(badCursor.status).toBe(400);
    expect((await readJson<{ code: string }>(badCursor)).code).toBe('invalid_cursor');
  });

  it('revokes unused invitations idempotently, rejects used ones and 404s unknown ids', async () => {
    const admin = await bootstrapAdmin();
    const invitation = await createInvitation(admin.token, { label: 'Para revocar' });

    const unknown = await api('/api/v1/admin/invitations/inv_00000000000000000000000000/revoke', {
      token: admin.token,
      method: 'POST',
    });
    expect(unknown.status).toBe(404);
    expect(
      (await api('/api/v1/admin/invitations/nope/revoke', { token: admin.token, method: 'POST' })).status,
    ).toBe(404);

    const revoked = await api(`/api/v1/admin/invitations/${invitation.id}/revoke`, {
      token: admin.token,
      method: 'POST',
    });
    expect(revoked.status).toBe(200);
    const revokedBody = await readJson<Record<string, unknown>>(revoked);
    expect(revokedBody.status).toBe('revoked');
    expect(revokedBody.revoked_at).toEqual(expect.any(String));
    expect(revokedBody).not.toHaveProperty('token');

    const again = await api(`/api/v1/admin/invitations/${invitation.id}/revoke`, {
      token: admin.token,
      method: 'POST',
    });
    expect(again.status).toBe(200);
    const againBody = await readJson<Record<string, unknown>>(again);
    expect(againBody.revoked_at).toBe(revokedBody.revoked_at);

    const usedInvitation = await createInvitation(admin.token, { label: 'Para usar' });
    const exchange = await api('/api/v1/invitations/exchange', { body: { token: usedInvitation.token } });
    expect(exchange.status).toBe(201);
    const revokeUsed = await api(`/api/v1/admin/invitations/${usedInvitation.id}/revoke`, {
      token: admin.token,
      method: 'POST',
    });
    expect(revokeUsed.status).toBe(409);
    expect((await readJson<{ code: string }>(revokeUsed)).code).toBe('invalid_transition');
  });
});

describe('invitation exchange', () => {
  it('mints a collaborator key stored hashed, consumes the invitation and works for submissions', async () => {
    const admin = await bootstrapAdmin();
    const invitation = await createInvitation(admin.token, { label: 'Vecino norte', key_valid_days: 30 });
    const before = Date.now();
    const response = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      ip: '198.51.100.1',
    });
    const after = Date.now();
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    const data = await readJson<{
      api_key: string;
      key_id: string;
      label: string;
      tier: string;
      scopes: string[];
      created_at: string;
      expires_at: string;
    }>(response);
    expect(Object.keys(data).sort()).toEqual([
      'api_key',
      'created_at',
      'expires_at',
      'key_id',
      'label',
      'scopes',
      'tier',
    ]);
    expect(data.api_key).toMatch(/^aabq_prod_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    expect(data.key_id).toMatch(/^[0-9a-f]{16}$/);
    expect(data).toMatchObject({
      label: 'Vecino norte',
      tier: 'collaborator',
      scopes: ['trees:write'],
    });
    const parsedKey = parseApiKey(data.api_key);
    expect(parsedKey?.keyId).toBe(data.key_id);
    const keyExpires = Date.parse(data.expires_at);
    expect(keyExpires).toBeGreaterThanOrEqual(before + 30 * DAY_MS - 1000);
    expect(keyExpires).toBeLessThanOrEqual(after + 30 * DAY_MS + 1000);

    const stored = await db((sql) => {
      const invitationRow = sql
        .exec('SELECT * FROM invitations WHERE id = ?', invitation.id)
        .toArray()[0];
      const keyRow = sql.exec('SELECT * FROM api_keys WHERE key_id = ?', data.key_id).toArray()[0];
      const keyCount = Number(sql.exec('SELECT COUNT(*) AS c FROM api_keys').one().c);
      return { invitationRow, keyRow, keyCount };
    });
    expect(String(stored.invitationRow.used_at)).toBe(data.created_at);
    expect(String(stored.invitationRow.key_id)).toBe(data.key_id);
    expect(String(stored.invitationRow.key_expires_at)).toBe(data.expires_at);
    expect(stored.keyRow).toBeDefined();
    expect(String(stored.keyRow.label)).toBe('Vecino norte');
    expect(String(stored.keyRow.scopes_json)).toBe('["trees:write"]');
    expect(String(stored.keyRow.tier)).toBe('collaborator');
    expect(String(stored.keyRow.created_by)).toBe(`invite:${invitation.id}`);
    expect(String(stored.keyRow.expires_at)).toBe(data.expires_at);
    expect(String(stored.keyRow.key_hash)).not.toContain(parsedKey!.secret.toString());
    expect(String(stored.keyRow.key_hash)).toBe(
      await hashApiKey(env.API_KEY_PEPPER, parsedKey!.secret),
    );
    expect(JSON.stringify(stored.invitationRow)).not.toContain(invitation.token);

    const replay = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      ip: '198.51.100.1',
    });
    expect(replay.status).toBe(404);
    const problem = await readJson<{ code: string; detail: string }>(replay);
    expect(problem.code).toBe('not_found');
    expect(problem.detail).toBe('La invitación no es válida, ya se usó o expiró.');
    expect(await db((sql) => Number(sql.exec('SELECT COUNT(*) AS c FROM api_keys').one().c))).toBe(
      stored.keyCount,
    );

    const submission = await api('/api/v1/submissions', {
      token: data.api_key,
      body: validSubmission(),
    });
    expect(submission.status).toBe(201);
    const submissionData = await readJson<{ id: string; status: string }>(submission);
    expect(submissionData.status).toBe('pending');
    const creator = await db((sql) =>
      String(sql.exec('SELECT created_by_key FROM submissions WHERE id = ?', submissionData.id).one().created_by_key),
    );
    expect(creator).toBe(data.key_id);
  });

  it('applies collaborator quotas (20/h and 200/day) to the exchanged key', async () => {
    const admin = await bootstrapAdmin();
    const invitation = await createInvitation(admin.token, { label: 'Cuota' });
    const exchanged = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      ip: '198.51.100.2',
    });
    expect(exchanged.status).toBe(201);
    const data = await readJson<{ api_key: string; key_id: string }>(exchanged);

    for (let index = 0; index < 20; index += 1) {
      const response = await api('/api/v1/submissions', {
        token: data.api_key,
        body: validSubmission({ lat: 10.99 + index * 0.0001 }),
      });
      expect(response.status, `submission ${index + 1}`).toBe(201);
    }
    const hourLimited = await api('/api/v1/submissions', {
      token: data.api_key,
      body: validSubmission({ lat: 10.991 }),
    });
    expect(hourLimited.status).toBe(429);
    expect(hourLimited.headers.get('ratelimit-limit')).toBe('20');
    expect(hourLimited.headers.get('retry-after')).toBeTruthy();
    expect((await readJson<{ code: string }>(hourLimited)).code).toBe('rate_limited');

    const secondInvitation = await createInvitation(admin.token, { label: 'Cuota diaria' });
    const secondExchange = await api('/api/v1/invitations/exchange', {
      body: { token: secondInvitation.token },
      ip: '198.51.100.3',
    });
    expect(secondExchange.status).toBe(201);
    const second = await readJson<{ api_key: string; key_id: string }>(secondExchange);
    await db((sql) => {
      sql.exec(
        'INSERT INTO daily_counters (counter_key, value, updated_at) VALUES (?, 200, ?) ON CONFLICT(counter_key) DO UPDATE SET value = excluded.value',
        `submit:key:${second.key_id}:${utcDay(Date.now())}`,
        new Date().toISOString(),
      );
    });
    const dayLimited = await api('/api/v1/submissions', {
      token: second.api_key,
      body: validSubmission(),
    });
    expect(dayLimited.status).toBe(429);
    expect(dayLimited.headers.get('ratelimit-limit')).toBe('200');
    expect((await readJson<{ detail: string }>(dayLimited)).detail).toBe('Cuota diaria de la API key agotada.');
  });

  it('returns the same 404 for expired, revoked and unknown tokens and validates strictly', async () => {
    const admin = await bootstrapAdmin();
    const expired = await createInvitation(admin.token, { label: 'Expirada' });
    await db((sql) => {
      sql.exec(
        'UPDATE invitations SET expires_at = ? WHERE id = ?',
        new Date(Date.now() - 60_000).toISOString(),
        expired.id,
      );
    });
    const expiredResponse = await api('/api/v1/invitations/exchange', {
      body: { token: expired.token },
      ip: '203.0.113.1',
    });
    expect(expiredResponse.status).toBe(404);
    const expiredProblem = await readJson<{ code: string; detail: string }>(expiredResponse);
    expect(expiredProblem.code).toBe('not_found');
    expect(expiredProblem.detail).toBe('La invitación no es válida, ya se usó o expiró.');

    const revoked = await createInvitation(admin.token, { label: 'Revocada' });
    expect(
      (await api(`/api/v1/admin/invitations/${revoked.id}/revoke`, { token: admin.token, method: 'POST' }))
        .status,
    ).toBe(200);
    const revokedResponse = await api('/api/v1/invitations/exchange', {
      body: { token: revoked.token },
      ip: '203.0.113.1',
    });
    expect(revokedResponse.status).toBe(404);
    expect((await readJson<{ detail: string }>(revokedResponse)).detail).toBe(
      'La invitación no es válida, ya se usó o expiró.',
    );

    const unknown = await api('/api/v1/invitations/exchange', {
      body: { token: 'A'.repeat(43) },
      ip: '203.0.113.1',
    });
    expect(unknown.status).toBe(404);
    expect((await readJson<{ code: string }>(unknown)).code).toBe('not_found');

    for (const body of [
      {},
      { token: 'short' },
      { token: 'A'.repeat(44) },
      { token: 'A'.repeat(42) + '+' },
      { token: 'A'.repeat(43), extra: 1 },
    ]) {
      const response = await api('/api/v1/invitations/exchange', {
        body,
        ip: '203.0.113.2',
      });
      expect(response.status, JSON.stringify(body)).toBe(422);
      const problem = await readJson<{ code: string; errors?: Array<{ field: string }> }>(response);
      expect(problem.code).toBe('validation_error');
      expect(problem.errors?.some((item) => item.field === 'token' || item.field === 'extra' || item.field === 'body')).toBe(
        true,
      );
    }

    const empty = await api('/api/v1/invitations/exchange', {
      method: 'POST',
      rawBody: '',
      ip: '203.0.113.2',
    });
    expect(empty.status).toBe(400);
    expect((await readJson<{ code: string }>(empty)).code).toBe('invalid_json');

    const badJson = await api('/api/v1/invitations/exchange', {
      method: 'POST',
      rawBody: '{',
      headers: { 'Content-Type': 'application/json' },
      ip: '203.0.113.2',
    });
    expect(badJson.status).toBe(400);
    expect((await readJson<{ code: string }>(badJson)).code).toBe('invalid_json');

    const wrongType = await api('/api/v1/invitations/exchange', {
      method: 'POST',
      rawBody: '{"token":"x"}',
      headers: { 'Content-Type': 'text/plain' },
      ip: '203.0.113.2',
    });
    expect(wrongType.status).toBe(415);
    expect((await readJson<{ code: string }>(wrongType)).code).toBe('unsupported_media_type');

    const wrongMethod = await api('/api/v1/invitations/exchange', { method: 'GET' });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('POST, OPTIONS');
  });

  it('allows exactly one winner when the same token is exchanged concurrently', async () => {
    const admin = await bootstrapAdmin();
    const invitation = await createInvitation(admin.token, { label: 'Concurrente' });
    const responses = await Promise.all([
      api('/api/v1/invitations/exchange', { body: { token: invitation.token }, ip: '203.0.113.70' }),
      api('/api/v1/invitations/exchange', { body: { token: invitation.token }, ip: '203.0.113.71' }),
      api('/api/v1/invitations/exchange', { body: { token: invitation.token }, ip: '203.0.113.72' }),
    ]);
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 404, 404]);
    const winners = responses.filter((response) => response.status === 201);
    expect(winners).toHaveLength(1);
    const winner = await readJson<{ api_key: string; key_id: string }>(winners[0]);
    expect(winner.api_key).toMatch(/^aabq_prod_/);
    for (const loser of responses.filter((response) => response.status === 404)) {
      const problem = await readJson<{ code: string; detail: string }>(loser);
      expect(problem.code).toBe('not_found');
      expect(problem.detail).toBe('La invitación no es válida, ya se usó o expiró.');
    }
    const stored = await db((sql) => {
      const invitationRow = sql.exec('SELECT * FROM invitations WHERE id = ?', invitation.id).toArray()[0];
      const keys = sql.exec('SELECT key_id, created_by FROM api_keys ORDER BY created_at ASC').toArray();
      return { invitationRow, keys };
    });
    expect(String(stored.invitationRow.key_id)).toBe(winner.key_id);
    expect(String(stored.invitationRow.used_at)).toEqual(expect.any(String));
    const issued = stored.keys.filter((row) => String(row.created_by) === `invite:${invitation.id}`);
    expect(issued).toHaveLength(1);
    expect(String(issued[0].key_id)).toBe(winner.key_id);
    expect(stored.keys).toHaveLength(2); // admin + single issued collaborator key
  });

  it('rate limits exchange to 10/hour per IP with 429 headers', async () => {
    const admin = await bootstrapAdmin();
    const invitation = await createInvitation(admin.token, { label: 'Rate' });
    const ip = '203.0.113.50';
    const first = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      ip,
    });
    expect(first.status).toBe(201);
    for (let index = 0; index < 9; index += 1) {
      const response = await api('/api/v1/invitations/exchange', {
        body: { token: invitation.token },
        ip,
      });
      expect(response.status).toBe(404);
    }
    const limited = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      ip,
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('ratelimit-limit')).toBe('10');
    expect(limited.headers.get('ratelimit-remaining')).toBe('0');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited.headers.get('ratelimit-reset')).toBeTruthy();
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');

    const otherIp = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      ip: '203.0.113.51',
    });
    expect(otherIp.status).toBe(404);
  });

  it('applies same-origin/allowlist CORS only to the exchange endpoint', async () => {
    const admin = await bootstrapAdmin();
    const invitation = await createInvitation(admin.token, { label: 'CORS' });
    const allowed = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      origin: ALLOWED_ORIGIN,
      ip: '203.0.113.60',
    });
    expect(allowed.status).toBe(201);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(allowed.headers.get('vary')).toContain('Origin');
    expect(allowed.headers.get('x-content-type-options')).toBe('nosniff');
    expect(allowed.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);

    const rejected = await api('/api/v1/invitations/exchange', {
      body: { token: invitation.token },
      origin: 'https://evil.example',
      ip: '203.0.113.60',
    });
    expect(rejected.status).toBe(404);
    expect(rejected.headers.get('access-control-allow-origin')).toBeNull();

    const preflightOk = await api('/api/v1/invitations/exchange', {
      method: 'OPTIONS',
      origin: ALLOWED_ORIGIN,
    });
    expect(preflightOk.status).toBe(204);
    expect(preflightOk.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(preflightOk.headers.get('access-control-allow-methods')).toContain('POST');

    const preflightBad = await api('/api/v1/invitations/exchange', {
      method: 'OPTIONS',
      origin: 'https://evil.example',
    });
    expect(preflightBad.status).toBe(204);
    expect(preflightBad.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('invitations and sessions migrations', () => {
  it('upgrades a schema v1 database to v3 on migrate() and is idempotent', async () => {
    const stub = exports.CensusStore.get(exports.CensusStore.idFromName('invitations-v1-test'));
    const result = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const versionFresh = Number(sql.exec('SELECT version FROM schema_meta WHERE id = 1').one().version);
      sql.exec('DROP TABLE sessions');
      sql.exec('DROP TABLE invitations');
      sql.exec('UPDATE schema_meta SET version = 1 WHERE id = 1');
      const tablesBefore = sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('invitations', 'sessions')")
        .toArray();
      migrate(state.storage);
      const versionAfter = Number(sql.exec('SELECT version FROM schema_meta WHERE id = 1').one().version);
      const tablesAfter = sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('invitations', 'sessions') ORDER BY name")
        .toArray()
        .map((row) => String(row.name));
      const indexesAfter = sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_invitations_created', 'idx_sessions_key', 'idx_sessions_expiry') ORDER BY name")
        .toArray()
        .map((row) => String(row.name));
      const columns = sql.exec('PRAGMA table_info(invitations)').toArray().map((row) => String(row.name));
      const sessionColumns = sql.exec('PRAGMA table_info(sessions)').toArray().map((row) => String(row.name));
      migrate(state.storage);
      const versionRerun = Number(sql.exec('SELECT version FROM schema_meta WHERE id = 1').one().version);
      return {
        versionFresh,
        tablesBefore: tablesBefore.length,
        versionAfter,
        tablesAfter,
        indexesAfter,
        columns,
        sessionColumns,
        versionRerun,
      };
    });
    expect(result.versionFresh).toBe(SCHEMA_VERSION);
    expect(result.versionAfter).toBe(3);
    expect(result.tablesBefore).toBe(0);
    expect(result.tablesAfter).toEqual(['invitations', 'sessions']);
    expect(result.indexesAfter).toEqual(['idx_invitations_created', 'idx_sessions_expiry', 'idx_sessions_key']);
    expect(result.columns).toEqual([
      'id',
      'token_hash',
      'label',
      'key_valid_days',
      'created_by',
      'created_at',
      'expires_at',
      'used_at',
      'revoked_at',
      'key_id',
      'key_expires_at',
      'role',
    ]);
    expect(result.sessionColumns).toEqual([
      'token_hash',
      'key_id',
      'role',
      'created_at',
      'expires_at',
      'last_seen_at',
    ]);
    expect(result.versionRerun).toBe(3);
  });

  it('upgrades a schema v2 database (invitations without role) to v3', async () => {
    const stub = exports.CensusStore.get(exports.CensusStore.idFromName('invitations-v2-test'));
    const result = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec('DROP TABLE sessions');
      sql.exec('DROP TABLE invitations');
      sql.exec(`
        CREATE TABLE invitations (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          label TEXT NOT NULL,
          key_valid_days INTEGER NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          revoked_at TEXT,
          key_id TEXT,
          key_expires_at TEXT
        );
        CREATE INDEX idx_invitations_created ON invitations(created_at, id);
      `);
      sql.exec(
        "INSERT INTO invitations (id, token_hash, label, key_valid_days, created_by, created_at, expires_at) VALUES ('inv_legacy', 'hash', 'Legacy', 90, 'k1', '2026-12-28T00:00:00.000Z', '2027-01-04T00:00:00.000Z')",
      );
      sql.exec('UPDATE schema_meta SET version = 2 WHERE id = 1');
      migrate(state.storage);
      const versionAfter = Number(sql.exec('SELECT version FROM schema_meta WHERE id = 1').one().version);
      const columns = sql.exec('PRAGMA table_info(invitations)').toArray().map((row) => String(row.name));
      const legacyRole = sql.exec("SELECT role FROM invitations WHERE id = 'inv_legacy'").one().role;
      const sessionsTable = sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'")
        .toArray();
      return { versionAfter, columns, legacyRole: String(legacyRole), sessionsTable: sessionsTable.length };
    });
    expect(result.versionAfter).toBe(3);
    expect(result.columns).toContain('role');
    expect(result.legacyRole).toBe('collaborator');
    expect(result.sessionsTable).toBe(1);
  });
});
