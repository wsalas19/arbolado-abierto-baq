import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex, utcDay } from '../../worker/crypto.ts';

const BASE = 'https://example.com';
const LOCAL_BASE = 'http://127.0.0.1:4173';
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
  cookie?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  ip?: string;
  base?: string;
}

async function api(path: string, options: ApiOptions = {}): Promise<Response> {
  const method = options.method ?? (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.ip) headers['CF-Connecting-IP'] = options.ip;
  let body: string | undefined;
  if (options.rawBody !== undefined) body = options.rawBody;
  else if (options.body !== undefined) {
    headers['Content-Type'] ??= 'application/json';
    body = JSON.stringify(options.body);
  }
  return exports.default.fetch(
    new Request(`${options.base ?? BASE}${path}`, { method, headers, body, redirect: 'manual' }),
  );
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function setCookieOf(response: Response): string {
  return response.headers.get('set-cookie') ?? '';
}

function cookiePair(response: Response): string {
  const raw = setCookieOf(response);
  const match = /aabq_session=([^;]*)/.exec(raw);
  if (!match || match[1] === '') throw new Error(`missing session cookie: ${raw}`);
  return `aabq_session=${match[1]}`;
}

async function bootstrapAdmin(): Promise<{ token: string; keyId: string }> {
  const response = await api('/api/v1/admin/keys', {
    token: BOOTSTRAP,
    body: { label: 'Admin', scopes: ALL_SCOPES, tier: 'trusted' },
  });
  expect(response.status, await response.clone().text()).toBe(201);
  const data = await readJson<{ api_key: string; key: { key_id: string } }>(response);
  return { token: data.api_key, keyId: data.key.key_id };
}

async function mintKey(
  adminToken: string,
  scopes: string[],
  tier = 'collaborator',
): Promise<{ token: string; keyId: string }> {
  const response = await api('/api/v1/admin/keys', {
    token: adminToken,
    body: { label: scopes.join(',').slice(0, 80), scopes, tier },
  });
  expect(response.status, await response.clone().text()).toBe(201);
  const data = await readJson<{ api_key: string; key: { key_id: string } }>(response);
  return { token: data.api_key, keyId: data.key.key_id };
}

async function login(apiKey: string, options: { base?: string; ip?: string } = {}): Promise<{
  response: Response;
  cookie: string;
  token: string;
  data: Record<string, unknown>;
}> {
  const response = await api('/api/v1/session', {
    body: { api_key: apiKey },
    base: options.base,
    ip: options.ip,
  });
  const raw = setCookieOf(response);
  const match = /aabq_session=([^;]*)/.exec(raw);
  const token = match ? match[1] : '';
  return {
    response,
    cookie: token ? `aabq_session=${token}` : '',
    token,
    data: response.status === 201 ? await readJson(response) : {},
  };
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

describe('session login', () => {
  it('creates sessions by role, stores only a SHA-256 hash and sets cookie flags', async () => {
    const admin = await bootstrapAdmin();
    const reviewer = await mintKey(admin.token, ['moderation:read', 'moderation:write'], 'trusted');
    const collaborator = await mintKey(admin.token, ['trees:write'], 'collaborator');

    const before = Date.now();
    const adminLogin = await login(admin.token);
    const after = Date.now();
    expect(adminLogin.response.status).toBe(201);
    expect(adminLogin.response.headers.get('cache-control')).toBe('no-store');
    expect(adminLogin.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(adminLogin.data).toMatchObject({
      role: 'admin',
      key_id: admin.keyId,
      label: 'Admin',
      scopes: ALL_SCOPES,
    });
    const expires = Date.parse(String(adminLogin.data.expires_at));
    expect(expires).toBeGreaterThanOrEqual(before + 12 * 60 * 60 * 1000 - 1000);
    expect(expires).toBeLessThanOrEqual(after + 12 * 60 * 60 * 1000 + 1000);
    const rawCookie = setCookieOf(adminLogin.response);
    expect(rawCookie).toContain(`aabq_session=${adminLogin.token}`);
    expect(rawCookie).toContain('Path=/');
    expect(rawCookie).toContain('HttpOnly');
    expect(rawCookie).toContain('SameSite=Strict');
    expect(rawCookie).toContain('Max-Age=43200');
    expect(rawCookie).toContain('Secure');

    const reviewerLogin = await login(reviewer.token);
    expect(reviewerLogin.response.status).toBe(201);
    expect(reviewerLogin.data).toMatchObject({
      role: 'reviewer',
      key_id: reviewer.keyId,
      scopes: ['moderation:read', 'moderation:write'],
    });

    const forbidden = await login(collaborator.token);
    expect(forbidden.response.status).toBe(403);
    const forbiddenProblem = await readJson<{ code: string; detail: string }>(forbidden.response);
    expect(forbiddenProblem.code).toBe('insufficient_scope');
    expect(forbiddenProblem.detail).toBe('Esta clave no tiene acceso a los paneles.');
    expect(setCookieOf(forbidden.response)).toBe('');

    const badKey = await login('aabq_prod_0000000000000000_' + 'A'.repeat(43));
    expect(badKey.response.status).toBe(401);
    expect((await readJson<{ code: string }>(badKey.response)).code).toBe('invalid_api_key');
    expect(badKey.response.headers.get('www-authenticate')).toBe('Bearer');
    const garbageKey = await login('not-a-key');
    expect(garbageKey.response.status).toBe(401);

    for (const body of [{}, { api_key: '' }, { api_key: 42 }, { api_key: 'x', extra: 1 }]) {
      const response = await api('/api/v1/session', { body });
      expect(response.status, JSON.stringify(body)).toBe(422);
      expect((await readJson<{ code: string }>(response)).code).toBe('validation_error');
    }
    const empty = await api('/api/v1/session', { method: 'POST', rawBody: '' });
    expect(empty.status).toBe(400);
    expect((await readJson<{ code: string }>(empty)).code).toBe('invalid_json');
    const wrongType = await api('/api/v1/session', {
      method: 'POST',
      rawBody: '{"api_key":"x"}',
      headers: { 'Content-Type': 'text/plain' },
    });
    expect(wrongType.status).toBe(415);

    const stored = await db((sql) => ({
      sessions: sql.exec('SELECT * FROM sessions ORDER BY created_at ASC').toArray(),
    }));
    expect(stored.sessions).toHaveLength(2);
    const adminRow = stored.sessions.find((row) => String(row.key_id) === admin.keyId);
    expect(adminRow).toBeDefined();
    expect(String(adminRow?.token_hash)).toBe(await sha256Hex(adminLogin.token));
    expect(JSON.stringify(stored.sessions)).not.toContain(adminLogin.token);
    expect(String(adminRow?.role)).toBe('admin');

    // Secure is omitted for localhost/127.0.0.1.
    const localLogin = await login(admin.token, { base: LOCAL_BASE });
    expect(localLogin.response.status).toBe(201);
    const localCookie = setCookieOf(localLogin.response);
    expect(localCookie).toContain('HttpOnly');
    expect(localCookie).toContain('SameSite=Strict');
    expect(localCookie).toContain('Max-Age=43200');
    expect(localCookie).not.toContain('Secure');
  });

  it('rate limits session creation to 20/hour per IP', async () => {
    const admin = await bootstrapAdmin();
    const ip = '203.0.113.200';
    for (let index = 0; index < 20; index += 1) {
      const response = await api('/api/v1/session', {
        body: { api_key: 'aabq_prod_0000000000000000_' + 'A'.repeat(43) },
        ip,
      });
      expect(response.status, `attempt ${index + 1}`).toBe(401);
    }
    const limited = await api('/api/v1/session', {
      body: { api_key: admin.token },
      ip,
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('ratelimit-limit')).toBe('20');
    expect(limited.headers.get('ratelimit-remaining')).toBe('0');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
  });
});

describe('session lifecycle', () => {
  it('GET returns the session, DELETE clears it with CSRF protection, expired/revoked keys invalidate sessions', async () => {
    const admin = await bootstrapAdmin();
    const reviewer = await mintKey(admin.token, ['moderation:read', 'moderation:write'], 'trusted');
    const adminLogin = await login(admin.token);
    const adminCookie = adminLogin.cookie;

    const current = await api('/api/v1/session', { cookie: adminCookie });
    expect(current.status).toBe(200);
    expect(current.headers.get('cache-control')).toBe('no-store');
    const currentData = await readJson<Record<string, unknown>>(current);
    expect(currentData).toMatchObject({
      role: 'admin',
      key_id: admin.keyId,
      label: 'Admin',
      scopes: ALL_SCOPES,
      expires_at: adminLogin.data.expires_at,
    });

    const noCookie = await api('/api/v1/session');
    expect(noCookie.status).toBe(401);
    expect((await readJson<{ code: string }>(noCookie)).code).toBe('invalid_session');
    const badCookie = await api('/api/v1/session', { cookie: 'aabq_session=bad' });
    expect(badCookie.status).toBe(401);
    expect((await readJson<{ code: string }>(badCookie)).code).toBe('invalid_session');
    expect(setCookieOf(badCookie)).toContain('Max-Age=0');

    const deleteNoCookie = await api('/api/v1/session', { method: 'DELETE' });
    expect(deleteNoCookie.status).toBe(401);
    expect((await readJson<{ code: string }>(deleteNoCookie)).code).toBe('invalid_session');

    const deleteWithoutHeader = await api('/api/v1/session', {
      method: 'DELETE',
      cookie: adminCookie,
    });
    expect(deleteWithoutHeader.status).toBe(403);
    expect((await readJson<{ code: string }>(deleteWithoutHeader)).code).toBe('csrf_failed');
    expect((await api('/api/v1/session', { cookie: adminCookie })).status).toBe(200);

    const deleted = await api('/api/v1/session', {
      method: 'DELETE',
      cookie: adminCookie,
      headers: { 'X-Requested-With': 'aabq-panel' },
    });
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
    const clearCookie = setCookieOf(deleted);
    expect(clearCookie).toContain('aabq_session=');
    expect(clearCookie).toContain('Max-Age=0');
    expect((await api('/api/v1/session', { cookie: adminCookie })).status).toBe(401);
    const remaining = await db((sql) => Number(sql.exec('SELECT COUNT(*) AS c FROM sessions').one().c));
    expect(remaining).toBe(0);

    // Expired session is deleted on next check.
    const reviewerLogin = await login(reviewer.token);
    await db((sql) => {
      sql.exec(
        'UPDATE sessions SET expires_at = ? WHERE key_id = ?',
        new Date(Date.now() - 60_000).toISOString(),
        reviewer.keyId,
      );
    });
    const expired = await api('/api/v1/session', { cookie: reviewerLogin.cookie });
    expect(expired.status).toBe(401);
    expect((await readJson<{ code: string }>(expired)).code).toBe('invalid_session');
    expect(await db((sql) => Number(sql.exec('SELECT COUNT(*) AS c FROM sessions WHERE key_id = ?', reviewer.keyId).one().c))).toBe(0);

    // Revoking the underlying key deletes its sessions and invalidates cookies.
    const secondReviewer = await mintKey(admin.token, ['moderation:read', 'moderation:write'], 'trusted');
    const secondLogin = await login(secondReviewer.token);
    const revoke = await api(`/api/v1/admin/keys/${secondReviewer.keyId}/revoke`, {
      token: admin.token,
      method: 'POST',
    });
    expect(revoke.status).toBe(200);
    const afterRevoke = await api('/api/v1/session', { cookie: secondLogin.cookie });
    expect(afterRevoke.status).toBe(401);
    expect((await readJson<{ code: string }>(afterRevoke)).code).toBe('invalid_session');

    const tokenHash = await sha256Hex(secondLogin.token);
    expect(
      await db((sql) => Number(sql.exec('SELECT COUNT(*) AS c FROM sessions WHERE token_hash = ?', tokenHash).one().c)),
    ).toBe(0);

    // Expired key also invalidates the session on next check.
    const thirdReviewer = await mintKey(admin.token, ['moderation:read'], 'trusted');
    const thirdLogin = await login(thirdReviewer.token);
    await db((sql) => {
      sql.exec(
        'UPDATE api_keys SET expires_at = ? WHERE key_id = ?',
        new Date(Date.now() - 60_000).toISOString(),
        thirdReviewer.keyId,
      );
    });
    const expiredKeySession = await api('/api/v1/session', { cookie: thirdLogin.cookie });
    expect(expiredKeySession.status).toBe(401);
    expect((await readJson<{ code: string }>(expiredKeySession)).code).toBe('invalid_session');
  });

  it('updates last_seen_at at most hourly', async () => {
    const admin = await bootstrapAdmin();
    const session = await login(admin.token);
    const hash = await sha256Hex(session.token);
    const oldLastSeen = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await db((sql) => {
      sql.exec('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', oldLastSeen, hash);
    });
    expect((await api('/api/v1/session', { cookie: session.cookie })).status).toBe(200);
    const updated = await db((sql) => String(sql.exec('SELECT last_seen_at FROM sessions WHERE token_hash = ?', hash).one().last_seen_at));
    expect(updated).not.toBe(oldLastSeen);
    await db((sql) => {
      sql.exec('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', updated, hash);
    });
    expect((await api('/api/v1/session', { cookie: session.cookie })).status).toBe(200);
    const again = await db((sql) => String(sql.exec('SELECT last_seen_at FROM sessions WHERE token_hash = ?', hash).one().last_seen_at));
    expect(again).toBe(updated);
  });
});

describe('cookie auth for admin endpoints', () => {
  it('allows admin cookie with CSRF header for mutations, keeps Bearer unaffected and enforces csrf_failed', async () => {
    const admin = await bootstrapAdmin();
    const session = await login(admin.token);
    const cookie = session.cookie;

    const overview = await api('/api/v1/admin/overview', { cookie });
    expect(overview.status).toBe(200);
    const keys = await api('/api/v1/admin/keys', { cookie });
    expect(keys.status).toBe(200);

    const csrfMissing = await api('/api/v1/admin/invitations', {
      cookie,
      body: { label: 'Sin cabecera' },
    });
    expect(csrfMissing.status).toBe(403);
    expect((await readJson<{ code: string }>(csrfMissing)).code).toBe('csrf_failed');
    expect(await db((sql) => Number(sql.exec('SELECT COUNT(*) AS c FROM invitations').one().c))).toBe(0);

    const withHeader = await api('/api/v1/admin/invitations', {
      cookie,
      headers: { 'X-Requested-With': 'aabq-panel' },
      body: { label: 'Con cabecera' },
    });
    expect(withHeader.status).toBe(201);

    const createKey = await api('/api/v1/admin/keys', {
      cookie,
      headers: { 'X-Requested-With': 'aabq-panel' },
      body: { label: 'Desde cookie', scopes: ['trees:write'], tier: 'collaborator' },
    });
    expect(createKey.status).toBe(201);

    // Trailing slashes normalize before routing and CSRF checks.
    const keysSlashNoCsrf = await api('/api/v1/admin/keys/', {
      cookie,
      body: { label: 'Sin cabecera slash', scopes: ['trees:write'], tier: 'collaborator' },
    });
    expect(keysSlashNoCsrf.status).toBe(403);
    expect((await readJson<{ code: string }>(keysSlashNoCsrf)).code).toBe('csrf_failed');
    const keysSlashWithCsrf = await api('/api/v1/admin/keys/', {
      cookie,
      headers: { 'X-Requested-With': 'aabq-panel' },
      body: { label: 'Con cabecera slash', scopes: ['trees:write'], tier: 'collaborator' },
    });
    expect(keysSlashWithCsrf.status).toBe(201);
    const sessionSlashGet = await api('/api/v1/session/', { cookie });
    expect(sessionSlashGet.status).toBe(200);
    const deleteSlashNoCsrf = await api('/api/v1/session/', { cookie, method: 'DELETE' });
    expect(deleteSlashNoCsrf.status).toBe(403);
    expect((await readJson<{ code: string }>(deleteSlashNoCsrf)).code).toBe('csrf_failed');
    const deleteSlashWithCsrf = await api('/api/v1/session/', {
      cookie,
      method: 'DELETE',
      headers: { 'X-Requested-With': 'aabq-panel' },
    });
    expect(deleteSlashWithCsrf.status).toBe(204);
    expect(setCookieOf(deleteSlashWithCsrf)).toContain('Max-Age=0');
    const afterDelete = await api('/api/v1/session/', { cookie });
    expect(afterDelete.status).toBe(401);

    // Bearer still works without the CSRF header.
    const bearer = await api('/api/v1/admin/invitations', {
      token: admin.token,
      body: { label: 'Bearer' },
    });
    expect(bearer.status).toBe(201);

    // Missing credentials and invalid cookie produce distinct errors.
    const missing = await api('/api/v1/admin/overview');
    expect(missing.status).toBe(401);
    expect((await readJson<{ code: string }>(missing)).code).toBe('invalid_api_key');
    expect(missing.headers.get('www-authenticate')).toBe('Bearer');
    const invalidCookie = await api('/api/v1/admin/overview', { cookie: 'aabq_session=invalid' });
    expect(invalidCookie.status).toBe(401);
    expect((await readJson<{ code: string }>(invalidCookie)).code).toBe('invalid_session');
  });

  it('lets reviewer cookies use moderation but blocks keys, invitations, exports, overview and compact', async () => {
    const admin = await bootstrapAdmin();
    const reviewer = await mintKey(admin.token, ['moderation:read', 'moderation:write'], 'trusted');
    const collaborator = await mintKey(admin.token, ['trees:write'], 'collaborator');
    const reviewerSession = await login(reviewer.token);
    const cookie = reviewerSession.cookie;
    const csrf = { 'X-Requested-With': 'aabq-panel' };

    const created = await api('/api/v1/submissions', {
      token: collaborator.token,
      body: validSubmission(),
    });
    expect(created.status).toBe(201);
    const submission = await readJson<{ id: string }>(created);

    const pending = await api('/api/v1/admin/submissions?status=pending', { cookie });
    expect(pending.status).toBe(200);
    const detail = await api(`/api/v1/admin/submissions/${submission.id}`, { cookie });
    expect(detail.status).toBe(200);

    const approveNoCsrf = await api(`/api/v1/admin/submissions/${submission.id}/approve`, {
      cookie,
      body: { note: 'ok' },
    });
    expect(approveNoCsrf.status).toBe(403);
    expect((await readJson<{ code: string }>(approveNoCsrf)).code).toBe('csrf_failed');
    const approve = await api(`/api/v1/admin/submissions/${submission.id}/approve`, {
      cookie,
      headers: csrf,
      body: { note: 'ok' },
    });
    expect(approve.status).toBe(200);

    for (const [path, method] of [
      ['/api/v1/admin/keys', 'GET'],
      ['/api/v1/admin/invitations', 'GET'],
      ['/api/v1/admin/exports', 'GET'],
      ['/api/v1/admin/overview', 'GET'],
    ] as const) {
      const response = await api(path, { cookie, method });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect((await readJson<{ code: string }>(response)).code).toBe('insufficient_scope');
    }
    const createInvitation = await api('/api/v1/admin/invitations', {
      cookie,
      headers: csrf,
      body: { label: 'No' },
    });
    expect(createInvitation.status).toBe(403);
    const createKey = await api('/api/v1/admin/keys', {
      cookie,
      headers: csrf,
      body: { label: 'No', scopes: ['trees:write'] },
    });
    expect(createKey.status).toBe(403);
    const compact = await api('/api/v1/admin/maintenance/compact', {
      cookie,
      headers: csrf,
      body: { dry_run: true },
    });
    expect(compact.status).toBe(403);
    const exportsListWithBearer = await api('/api/v1/admin/exports', { token: reviewer.token });
    expect(exportsListWithBearer.status).toBe(403);
  });

  it('does not accept session cookies for submissions or public reads', async () => {
    const admin = await bootstrapAdmin();
    const reviewer = await mintKey(admin.token, ['moderation:read', 'moderation:write'], 'trusted');
    const session = await login(reviewer.token);
    const response = await api('/api/v1/submissions', {
      cookie: session.cookie,
      body: validSubmission(),
    });
    expect(response.status).toBe(401);
    expect((await readJson<{ code: string }>(response)).code).toBe('invalid_api_key');
  });
});

describe('panel route gating', () => {
  async function cookieFor(adminToken: string, scopes: string[], tier: string): Promise<string> {
    const key = await mintKey(adminToken, scopes, tier);
    return (await login(key.token)).cookie;
  }

  it('redirects unauthenticated admin paths to login with next and no-store', async () => {
    for (const path of ['/admin/', '/admin', '/admin/index.html']) {
      const response = await api(path);
      expect(response.status, path).toBe(302);
      expect(response.headers.get('location')).toBe(`/login/?next=${encodeURIComponent(path)}`);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    }
    const invalidCookie = await api('/admin/', { cookie: 'aabq_session=bad' });
    expect(invalidCookie.status).toBe(302);
    expect(invalidCookie.headers.get('location')).toBe('/login/?next=%2Fadmin%2F');
    const cleared = setCookieOf(invalidCookie);
    expect(cleared).toContain('aabq_session=');
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Secure');

    const localInvalid = await api('/admin/', { cookie: 'aabq_session=bad', base: LOCAL_BASE });
    expect(localInvalid.status).toBe(302);
    expect(setCookieOf(localInvalid)).not.toContain('Secure');
  });

  it('redirects unauthenticated review paths to login with canonical next and clears invalid cookies', async () => {
    for (const path of ['/review/', '/review', '/review/index.html', '/review/otra']) {
      const response = await api(path);
      expect(response.status, path).toBe(302);
      expect(response.headers.get('location')).toBe('/login/?next=%2Freview%2F');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    }
    const invalidCookie = await api('/review/', { cookie: 'aabq_session=bad' });
    expect(invalidCookie.status).toBe(302);
    expect(invalidCookie.headers.get('location')).toBe('/login/?next=%2Freview%2F');
    const cleared = setCookieOf(invalidCookie);
    expect(cleared).toContain('aabq_session=');
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Secure');
    const localInvalid = await api('/review/', { cookie: 'aabq_session=bad', base: LOCAL_BASE });
    expect(localInvalid.status).toBe(302);
    expect(setCookieOf(localInvalid)).not.toContain('Secure');
  });

  it('serves login without a session and enforces admin/reviewer role redirects', async () => {
    const admin = await bootstrapAdmin();
    const reviewerCookie = await cookieFor(admin.token, ['moderation:read', 'moderation:write'], 'trusted');
    const adminCookie = await cookieFor(admin.token, ALL_SCOPES, 'trusted');

    for (const loginPath of ['/login/', '/login', '/login/index.html']) {
      const response = await api(loginPath);
      expect(response.status, loginPath).not.toBe(302);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }

    const reviewerOnAdmin = await api('/admin/', { cookie: reviewerCookie });
    expect(reviewerOnAdmin.status).toBe(302);
    expect(reviewerOnAdmin.headers.get('location')).toBe('/review/');
    expect(reviewerOnAdmin.headers.get('cache-control')).toBe('no-store');
    expect(reviewerOnAdmin.headers.get('set-cookie')).toBeNull();

    const adminOnReview = await api('/review/', { cookie: adminCookie });
    expect(adminOnReview.status).not.toBe(302);
    expect(adminOnReview.headers.get('location')).toBeNull();
    expect(adminOnReview.headers.get('cache-control')).toBe('no-store');
    expect(adminOnReview.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const reviewerOnReview = await api('/review/', { cookie: reviewerCookie });
    expect(reviewerOnReview.status).not.toBe(302);
    expect(reviewerOnReview.headers.get('location')).toBeNull();

    const adminOnAdmin = await api('/admin/', { cookie: adminCookie });
    expect(adminOnAdmin.status).not.toBe(302);
    expect(adminOnAdmin.headers.get('location')).toBeNull();
  });
});

describe('reviewer invitations', () => {
  it('creates reviewer invitations with /review/ url, role in list and trusted moderation key on exchange', async () => {
    const admin = await bootstrapAdmin();
    const response = await api('/api/v1/admin/invitations', {
      token: admin.token,
      body: { label: 'Revisora', role: 'reviewer' },
    });
    expect(response.status).toBe(201);
    const created = await readJson<{
      id: string;
      role: string;
      token: string;
      url: string;
      status: string;
    }>(response);
    expect(created.role).toBe('reviewer');
    expect(created.url).toBe(
      `https://arboladoabiertobq.wsalas.com/login/#invitacion=${created.token}`,
    );

    const list = await api('/api/v1/admin/invitations', { token: admin.token });
    expect(list.status).toBe(200);
    const listed = await readJson<{ items: Array<{ id: string; role: string }> }>(list);
    expect(listed.items.find((item) => item.id === created.id)?.role).toBe('reviewer');

    const badRole = await api('/api/v1/admin/invitations', {
      token: admin.token,
      body: { label: 'Mala', role: 'admin' },
    });
    expect(badRole.status).toBe(422);
    expect((await readJson<{ code: string }>(badRole)).code).toBe('validation_error');

    const exchanged = await api('/api/v1/invitations/exchange', {
      body: { token: created.token },
      ip: '203.0.113.210',
    });
    expect(exchanged.status).toBe(201);
    const keyData = await readJson<{
      api_key: string;
      key_id: string;
      tier: string;
      scopes: string[];
      expires_at: string;
    }>(exchanged);
    expect(keyData.tier).toBe('trusted');
    expect(keyData.scopes).toEqual(['moderation:read', 'moderation:write']);
    expect(keyData.api_key).toMatch(/^aabq_prod_/);

    const stored = await db((sql) => {
      const invitationRow = sql.exec('SELECT * FROM invitations WHERE id = ?', created.id).toArray()[0];
      const keyRow = sql.exec('SELECT * FROM api_keys WHERE key_id = ?', keyData.key_id).toArray()[0];
      return { invitationRow, keyRow };
    });
    expect(String(stored.invitationRow.role)).toBe('reviewer');
    expect(String(stored.invitationRow.used_at)).toEqual(expect.any(String));
    expect(String(stored.keyRow.tier)).toBe('trusted');
    expect(String(stored.keyRow.scopes_json)).toBe('["moderation:read","moderation:write"]');
    expect(String(stored.keyRow.created_by)).toBe(`invite:${created.id}`);
    expect(String(stored.keyRow.expires_at)).toBe(keyData.expires_at);

    const submission = await api('/api/v1/submissions', {
      token: keyData.api_key,
      body: validSubmission(),
    });
    expect(submission.status).toBe(403);

    const session = await login(keyData.api_key);
    expect(session.response.status).toBe(201);
    expect(session.data).toMatchObject({ role: 'reviewer', key_id: keyData.key_id });
    const panel = await api('/api/v1/admin/submissions', { cookie: session.cookie });
    expect(panel.status).toBe(200);

    const collaborator = await api('/api/v1/admin/invitations', {
      token: admin.token,
      body: { label: 'Colaboradora' },
    });
    expect(collaborator.status).toBe(201);
    const collaboratorData = await readJson<{ role: string; url: string }>(collaborator);
    expect(collaboratorData.role).toBe('collaborator');
    expect(collaboratorData.url).toContain('/aportar/#invitacion=');
  });
});

describe('overview and exports list', () => {
  it('returns accurate overview counts', async () => {
    const admin = await bootstrapAdmin();
    const collaborator = await mintKey(admin.token, ['trees:write'], 'collaborator');
    const revokedKey = await mintKey(admin.token, ['trees:write'], 'collaborator');
    expect(
      (await api(`/api/v1/admin/keys/${revokedKey.keyId}/revoke`, { token: admin.token, method: 'POST' })).status,
    ).toBe(200);
    await db((sql) => {
      sql.exec(
        "INSERT INTO api_keys (key_id, key_hash, label, scopes_json, tier, created_by, created_at, expires_at) VALUES ('00000000000000aa', 'hash', 'Expirada', '[\"trees:write\"]', 'collaborator', NULL, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
      );
    });

    const create = async (): Promise<string> => {
      const response = await api('/api/v1/submissions', {
        token: collaborator.token,
        body: validSubmission(),
      });
      expect(response.status).toBe(201);
      return (await readJson<{ id: string }>(response)).id;
    };
    const approvedId = await create();
    await create();
    const rejectedId = await create();
    const duplicateId = await create();
    const withdrawnId = await create();

    expect((await api(`/api/v1/admin/submissions/${approvedId}/approve`, { token: admin.token, body: {} })).status).toBe(200);
    expect(
      (await api(`/api/v1/admin/submissions/${rejectedId}/reject`, {
        token: admin.token,
        body: { reason: 'incomplete' },
      })).status,
    ).toBe(200);
    expect(
      (await api(`/api/v1/admin/submissions/${duplicateId}/duplicate`, {
        token: admin.token,
        body: { duplicate_of: 'BAQ-0002-1-1' },
      })).status,
    ).toBe(200);
    expect((await api(`/api/v1/submissions/${withdrawnId}`, { token: collaborator.token, method: 'DELETE' })).status).toBe(200);

    const exportOpen = await api('/api/v1/admin/exports', { token: admin.token, body: { limit: 10 } });
    expect(exportOpen.status).toBe(201);
    const batch = await readJson<{ id: string }>(exportOpen);
    expect(
      (await api(`/api/v1/admin/exports/${batch.id}/abandon`, { token: admin.token, method: 'POST' })).status,
    ).toBe(200);

    const pendingInvitation = await api('/api/v1/admin/invitations', {
      token: admin.token,
      body: { label: 'Pendiente' },
    });
    expect(pendingInvitation.status).toBe(201);
    const revokedInvitation = await readJson<{ id: string }>(
      await api('/api/v1/admin/invitations', { token: admin.token, body: { label: 'Revocada' } }),
    );
    expect(
      (await api(`/api/v1/admin/invitations/${revokedInvitation.id}/revoke`, { token: admin.token, method: 'POST' })).status,
    ).toBe(200);
    const usedInvitation = await readJson<{ token: string }>(
      await api('/api/v1/admin/invitations', { token: admin.token, body: { label: 'Usada' } }),
    );
    expect((await api('/api/v1/invitations/exchange', { body: { token: usedInvitation.token } })).status).toBe(201);
    const expiredInvitation = await readJson<{ id: string }>(
      await api('/api/v1/admin/invitations', { token: admin.token, body: { label: 'Expirada' } }),
    );
    await db((sql) => {
      sql.exec(
        'UPDATE invitations SET expires_at = ? WHERE id = ?',
        new Date(Date.now() - 60_000).toISOString(),
        expiredInvitation.id,
      );
    });

    const day = utcDay(Date.now());
    await db((sql) => {
      sql.exec(
        'INSERT INTO daily_counters (counter_key, value, updated_at) VALUES (?, 77, ?) ON CONFLICT(counter_key) DO UPDATE SET value = excluded.value',
        `submissions:global:${day}`,
        new Date().toISOString(),
      );
    });

    const response = await api('/api/v1/admin/overview', { token: admin.token });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await readJson(response)).toEqual({
      submissions: { pending: 1, approved: 1, rejected: 1, duplicate: 1, withdrawn: 1, total: 5 },
      additions: { unexported: 1, total: 1 },
      keys: { active: 3, revoked: 1, total: 5 },
      invitations: { pending: 1, used: 1, revoked: 1, expired: 1, total: 4 },
      exports: { open: 0, completed: 0, abandoned: 1, total: 1 },
      daily: { date: day, submissions_used: 77, limit: 2000 },
    });

    const reviewer = await mintKey(admin.token, ['moderation:read'], 'trusted');
    expect((await api('/api/v1/admin/overview', { token: reviewer.token })).status).toBe(403);
    expect((await api('/api/v1/admin/overview')).status).toBe(401);
  });

  it('lists exports newest first with keyset pagination and scope checks', async () => {
    const admin = await bootstrapAdmin();
    const reviewer = await mintKey(admin.token, ['moderation:read'], 'trusted');
    const ids = [
      'exp_00000000000000000000000001',
      'exp_00000000000000000000000002',
      'exp_00000000000000000000000003',
    ];
    await db((sql) => {
      const checksum = `sha256:${'a'.repeat(64)}`;
      const rows = [
        [ids[0], 'completed', '2026-12-28T10:00:00.000Z', '2026-12-28T10:05:00.000Z', 3, '2026-12-28'],
        [ids[1], 'open', '2026-12-28T11:00:00.000Z', null, 2, null],
        [ids[2], 'abandoned', '2026-12-28T12:00:00.000Z', null, 4, null],
      ];
      for (const row of rows) {
        sql.exec(
          'INSERT INTO exports (id, status, created_at, completed_at, tree_count, checksum, snapshot_version) VALUES (?, ?, ?, ?, ?, ?, ?)',
          row[0],
          row[1],
          row[2],
          row[3],
          row[4],
          checksum,
          row[5],
        );
      }
    });

    const page1Response = await api('/api/v1/admin/exports?limit=2', { token: admin.token });
    expect(page1Response.status).toBe(200);
    expect(page1Response.headers.get('cache-control')).toBe('no-store');
    const page1 = await readJson<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(page1Response);
    expect(page1.items.map((item) => item.id)).toEqual([ids[2], ids[1]]);
    expect(page1.items[0]).toEqual({
      id: ids[2],
      status: 'abandoned',
      created_at: '2026-12-28T12:00:00.000Z',
      completed_at: null,
      tree_count: 4,
      checksum: `sha256:${'a'.repeat(64)}`,
      snapshot_version: null,
    });
    expect(page1.next_cursor).toEqual(expect.any(String));

    const page2 = await readJson<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(
      await api(`/api/v1/admin/exports?limit=2&cursor=${encodeURIComponent(String(page1.next_cursor))}`, {
        token: admin.token,
      }),
    );
    expect(page2.items.map((item) => item.id)).toEqual([ids[0]]);
    expect(page2.items[0]).toMatchObject({ status: 'completed', completed_at: '2026-12-28T10:05:00.000Z', snapshot_version: '2026-12-28' });
    expect(page2.next_cursor).toBeNull();

    const defaults = await readJson<{ items: unknown[] }>(await api('/api/v1/admin/exports', { token: admin.token }));
    expect(defaults.items).toHaveLength(3);
    expect((await api('/api/v1/admin/exports?limit=101', { token: admin.token })).status).toBe(422);
    expect((await api('/api/v1/admin/exports?limit=0', { token: admin.token })).status).toBe(422);
    const badCursor = await api('/api/v1/admin/exports?cursor=garbage', { token: admin.token });
    expect(badCursor.status).toBe(400);
    expect((await readJson<{ code: string }>(badCursor)).code).toBe('invalid_cursor');
    expect((await api('/api/v1/admin/exports', { token: reviewer.token })).status).toBe(403);
    expect((await api('/api/v1/admin/exports')).status).toBe(401);
  });

  it('compaction deletes only expired sessions', async () => {
    const admin = await bootstrapAdmin();
    const active = await login(admin.token);
    const activeHash = await sha256Hex(active.token);
    const expiredHash = await sha256Hex('B'.repeat(43));
    await db((sql) => {
      sql.exec(
        'INSERT INTO sessions (token_hash, key_id, role, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
        expiredHash,
        admin.keyId,
        'admin',
        new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        new Date(Date.now() - 60_000).toISOString(),
        new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      );
    });
    const dry = await api('/api/v1/admin/maintenance/compact', { token: admin.token, body: { dry_run: true } });
    expect(dry.status).toBe(200);
    expect((await readJson<{ sessions_deleted: number }>(dry)).sessions_deleted).toBe(1);
    expect(await db((sql) => Number(sql.exec('SELECT COUNT(*) AS c FROM sessions').one().c))).toBe(2);
    const real = await api('/api/v1/admin/maintenance/compact', { token: admin.token, method: 'POST' });
    expect(real.status).toBe(200);
    expect((await readJson<{ sessions_deleted: number }>(real)).sessions_deleted).toBe(1);
    const remaining = await db((sql) => sql.exec('SELECT token_hash FROM sessions').toArray().map((row) => String(row.token_hash)));
    expect(remaining).toEqual([activeHash]);
  });
});
