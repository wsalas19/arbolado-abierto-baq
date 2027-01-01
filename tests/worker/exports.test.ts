import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../worker/crypto.ts';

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
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
}

async function api(path: string, options: ApiOptions = {}): Promise<Response> {
  const method = options.method ?? (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let body: string | undefined;
  if (options.rawBody !== undefined) body = options.rawBody;
  else if (options.body !== undefined) {
    headers['Content-Type'] ??= 'application/json';
    body = JSON.stringify(options.body);
  }
  return exports.default.fetch(new Request(`${BASE}${path}`, { method, headers, body }));
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function readText(response: Response): Promise<string> {
  return new TextDecoder().decode(await response.arrayBuffer());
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

async function mintKey(adminToken: string, scopes: string[], tier = 'trusted'): Promise<{ token: string; keyId: string }> {
  const response = await api('/api/v1/admin/keys', {
    token: adminToken,
    body: { label: scopes.join(','), scopes, tier },
  });
  expect(response.status).toBe(201);
  const data = await readJson<{ api_key: string; key: { key_id: string } }>(response);
  return { token: data.api_key, keyId: data.key.key_id };
}

async function createAddition(moderatorToken: string, overrides: Record<string, unknown> = {}): Promise<{ id: string; submission_id: string }> {
  const response = await api('/api/v1/submissions?auto_approve=true', {
    token: moderatorToken,
    body: validSubmission(overrides),
  });
  expect(response.status).toBe(201);
  const data = await readJson<{ id: string; status: string }>(response);
  expect(data.status).toBe('approved');
  const row = await db((sql) => sql.exec('SELECT id FROM additions WHERE submission_id = ?', data.id).one());
  return { id: String(row.id), submission_id: data.id };
}

async function db<T>(fn: (sql: SqlStorage) => T): Promise<T> {
  const stub = exports.CensusStore.get(exports.CensusStore.idFromName('global'));
  return runInDurableObject(stub, (_instance, state) => fn(state.storage.sql));
}

async function setup() {
  const admin = await bootstrapAdmin();
  const moderator = await mintKey(admin.token, ['trees:write', 'moderation:write']);
  const exporter = await mintKey(admin.token, ['export:read', 'export:write']);
  const reader = await mintKey(admin.token, ['export:read']);
  const writerOnly = await mintKey(admin.token, ['export:write']);
  return { admin, moderator, exporter, reader, writerOnly };
}

beforeEach(async () => {
  await db((sql) => {
    for (const table of [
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

describe('admin exports', () => {
  it('reserves a batch, regenerates deterministic NDJSON and completes idempotently', async () => {
    const { moderator, exporter, reader, writerOnly } = await setup();
    const pending = await api('/api/v1/submissions', {
      token: moderator.token,
      body: validSubmission(),
    });
    expect(pending.status).toBe(201);
    const additions = [
      await createAddition(moderator.token, { barrio: 'BARRIO ABAJO', height_m: 12 }),
      await createAddition(moderator.token, { species: 'Hyophorbe lagenicaulis', form: 'Palm' }),
      await createAddition(moderator.token, { species: 'Sin identificar', form: 'Shrub', notes: 'no debe salir' }),
    ];

    const unauth = await api('/api/v1/admin/exports', { body: {} });
    expect(unauth.status).toBe(401);
    const readOnly = await api('/api/v1/admin/exports', { token: reader.token, body: {} });
    expect(readOnly.status).toBe(403);
    expect((await readJson<{ code: string }>(readOnly)).code).toBe('insufficient_scope');

    const openResponse = await api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' });
    expect(openResponse.status).toBe(201);
    expect(openResponse.headers.get('cache-control')).toBe('no-store');
    const batch = await readJson<{
      id: string;
      status: string;
      created_at: string;
      completed_at: string | null;
      tree_count: number;
      checksum: string;
      snapshot_version: string | null;
    }>(openResponse);
    expect(batch.id).toMatch(/^exp_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(batch).toMatchObject({
      status: 'open',
      completed_at: null,
      tree_count: 3,
      snapshot_version: null,
    });
    expect(batch.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);

    const reservations = await db((sql) => ({
      exports: sql.exec('SELECT * FROM exports').toArray(),
      items: sql.exec('SELECT addition_id, export_id, position FROM export_items ORDER BY position').toArray(),
    }));
    expect(reservations.exports).toHaveLength(1);
    expect(reservations.items.map((row) => Number(row.position))).toEqual([0, 1, 2]);
    expect(reservations.items.map((row) => String(row.addition_id))).toEqual(additions.map((item) => item.id));

    const missingBatch = await api('/api/v1/admin/export', { token: reader.token });
    expect(missingBatch.status).toBe(400);
    expect((await readJson<{ code: string }>(missingBatch)).code).toBe('validation_error');
    const unknownBatch = await api('/api/v1/admin/export?batch=exp_UNKNOWN', { token: reader.token });
    expect(unknownBatch.status).toBe(404);
    const wrongScope = await api(`/api/v1/admin/export?batch=${batch.id}`, {
      token: writerOnly.token,
    });
    expect(wrongScope.status).toBe(403);
    expect((await readJson<{ code: string }>(wrongScope)).code).toBe('insufficient_scope');

    const exportResponse = await api(`/api/v1/admin/export?batch=${batch.id}`, { token: reader.token });
    expect(exportResponse.status).toBe(200);
    expect(exportResponse.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
    expect(exportResponse.headers.get('content-disposition')).toBe(
      `attachment; filename="export_${batch.id}.ndjson"`,
    );
    expect(exportResponse.headers.get('cache-control')).toBe('no-store');
    expect(exportResponse.headers.get('x-content-type-options')).toBe('nosniff');
    expect(exportResponse.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    const ndjson = await readText(exportResponse);
    expect(ndjson.endsWith('\n')).toBe(true);
    const lines = ndjson.trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    expect(JSON.parse(lines[0])).toEqual({
      type: 'export_batch',
      batch_id: batch.id,
      created_at: batch.created_at,
      tree_count: 3,
    });
    const parsedLines = lines.slice(1).map((line) => JSON.parse(line) as { type: string; tree: Record<string, unknown> });
    expect(parsedLines.every((line) => line.type === 'addition')).toBe(true);
    expect(parsedLines.map((line) => line.tree.id)).toEqual(additions.map((item) => item.id));
    expect(parsedLines[0].tree).toMatchObject({
      submission_id: additions[0].submission_id,
      source: 'aporte_ciudadano',
      sp: 'Mangifera indica',
      h: 12,
      barrio: 'BARRIO ABAJO',
    });
    expect(ndjson).not.toContain('no debe salir');
    expect(batch.checksum).toBe(`sha256:${await sha256Hex(ndjson)}`);

    const exportAgain = await api(`/api/v1/admin/export?batch=${batch.id}`, { token: reader.token });
    expect(await readText(exportAgain)).toBe(ndjson);

    const completeUrl = `/api/v1/admin/exports/${batch.id}/complete`;
    const emptyComplete = await api(completeUrl, { token: exporter.token, method: 'POST' });
    expect(emptyComplete.status).toBe(400);
    expect((await readJson<{ code: string }>(emptyComplete)).code).toBe('invalid_json');
    const invalidBodies: Array<Record<string, unknown>> = [
      {},
      { checksum: 'sha256:bad', snapshot_version: '2026-12-28' },
      { checksum: batch.checksum, snapshot_version: '' },
      { checksum: batch.checksum, snapshot_version: 'x'.repeat(65) },
      { checksum: batch.checksum, snapshot_version: '2026-12-28', tree_count: 3 },
    ];
    for (const body of invalidBodies) {
      const response = await api(completeUrl, { token: exporter.token, body });
      expect(response.status, JSON.stringify(body)).toBe(422);
      expect((await readJson<{ code: string }>(response)).code).toBe('validation_error');
    }
    const wrongChecksum = await api(completeUrl, {
      token: exporter.token,
      body: { checksum: `sha256:${'0'.repeat(64)}`, snapshot_version: '2026-12-28' },
    });
    expect(wrongChecksum.status).toBe(409);
    expect((await readJson<{ code: string }>(wrongChecksum)).code).toBe('checksum_mismatch');

    const complete = await api(completeUrl, {
      token: exporter.token,
      body: { checksum: batch.checksum, snapshot_version: '2026-12-28' },
    });
    expect(complete.status).toBe(200);
    const completed = await readJson<{
      id: string;
      status: string;
      completed_at: string;
      snapshot_version: string;
      checksum: string;
      tree_count: number;
    }>(complete);
    expect(completed).toMatchObject({
      id: batch.id,
      status: 'completed',
      snapshot_version: '2026-12-28',
      checksum: batch.checksum,
      tree_count: 3,
    });
    expect(Number.isNaN(Date.parse(completed.completed_at))).toBe(false);

    const repeat = await api(completeUrl, {
      token: exporter.token,
      body: { checksum: batch.checksum, snapshot_version: '2026-12-28' },
    });
    expect(repeat.status).toBe(200);
    expect((await readJson<{ completed_at: string }>(repeat)).completed_at).toBe(completed.completed_at);
    const repeatOtherVersion = await api(completeUrl, {
      token: exporter.token,
      body: { checksum: batch.checksum, snapshot_version: '2026-12-29' },
    });
    expect(repeatOtherVersion.status).toBe(409);
    const repeatWrongChecksum = await api(completeUrl, {
      token: exporter.token,
      body: { checksum: `sha256:${'1'.repeat(64)}`, snapshot_version: '2026-12-28' },
    });
    expect(repeatWrongChecksum.status).toBe(409);
    expect((await readJson<{ code: string }>(repeatWrongChecksum)).code).toBe('checksum_mismatch');

    const dbState = await db((sql) => ({
      batches: sql.exec('SELECT export_batch FROM additions ORDER BY created_at, id').toArray(),
      exportedEvents: sql.exec("SELECT submission_id, event, actor, data_json FROM submission_events WHERE event = 'exported' ORDER BY id").toArray(),
    }));
    expect(dbState.batches.every((row) => String(row.export_batch) === batch.id)).toBe(true);
    expect(dbState.exportedEvents).toHaveLength(3);
    expect(dbState.exportedEvents.map((row) => String(row.submission_id)).sort()).toEqual(
      additions.map((item) => item.submission_id).sort(),
    );
    expect(JSON.parse(String(dbState.exportedEvents[0].data_json))).toEqual({
      batch_id: batch.id,
      snapshot_version: '2026-12-28',
    });

    const afterComplete = await api(`/api/v1/admin/export?batch=${batch.id}`, { token: reader.token });
    expect(afterComplete.status).toBe(200);
    expect(await readText(afterComplete)).toBe(ndjson);

    const liveAdditions = await api(`/api/v1/additions?_t=${nonce()}`);
    expect(liveAdditions.status).toBe(200);
    expect((await readJson<{ items: unknown[] }>(liveAdditions)).items).toEqual([]);

    const noneLeft = await api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' });
    expect(noneLeft.status).toBe(409);
    expect((await readJson<{ code: string }>(noneLeft)).code).toBe('no_additions');
  });

  it('enforces one open batch, limit rules, abandon release and export rate limit', async () => {
    const { moderator, exporter, reader, writerOnly } = await setup();
    const additions = [
      await createAddition(moderator.token),
      await createAddition(moderator.token),
      await createAddition(moderator.token),
    ];

    for (const [query, body] of [
      ['', { limit: 0 }],
      ['', { limit: 1001 }],
      ['', { limit: 1.5 }],
      ['', { limit: 'abc' }],
      ['', { foo: 1 }],
      ['?limit=0', undefined],
      ['?limit=1001', undefined],
      ['?limit=abc', undefined],
    ] as Array<[string, Record<string, unknown> | undefined]>) {
      const response = await api(`/api/v1/admin/exports${query}`, {
        token: exporter.token,
        method: 'POST',
        ...(body !== undefined ? { body } : {}),
      });
      expect(response.status, `${query} ${JSON.stringify(body)}`).toBe(422);
      expect((await readJson<{ code: string }>(response)).code).toBe('validation_error');
    }

    const open1 = await api('/api/v1/admin/exports', { token: exporter.token, body: { limit: 1 } });
    expect(open1.status).toBe(201);
    const batch1 = await readJson<{ id: string; tree_count: number; status: string }>(open1);
    expect(batch1.tree_count).toBe(1);
    expect(batch1.status).toBe('open');

    const overlap = await api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' });
    expect(overlap.status).toBe(409);
    expect((await readJson<{ code: string }>(overlap)).code).toBe('export_open');

    const detail = await api(`/api/v1/admin/exports/${batch1.id}`, { token: reader.token });
    expect(detail.status).toBe(200);
    expect(await readJson(detail)).toMatchObject({ id: batch1.id, status: 'open', tree_count: 1 });
    const detailWriteOnly = await api(`/api/v1/admin/exports/${batch1.id}`, {
      token: writerOnly.token,
    });
    expect(detailWriteOnly.status).toBe(403);

    const abandon = await api(`/api/v1/admin/exports/${batch1.id}/abandon`, {
      token: exporter.token,
      method: 'POST',
    });
    expect(abandon.status).toBe(200);
    expect(await readJson(abandon)).toMatchObject({ id: batch1.id, status: 'abandoned' });
    const itemsAfterAbandon = await db((sql) =>
      Number(sql.exec('SELECT COUNT(*) AS c FROM export_items WHERE export_id = ?', batch1.id).one().c),
    );
    expect(itemsAfterAbandon).toBe(0);
    const abandonAgain = await api(`/api/v1/admin/exports/${batch1.id}/abandon`, {
      token: exporter.token,
      method: 'POST',
    });
    expect(abandonAgain.status).toBe(409);
    expect((await readJson<{ code: string }>(abandonAgain)).code).toBe('invalid_transition');
    const exportAbandoned = await api(`/api/v1/admin/export?batch=${batch1.id}`, { token: reader.token });
    expect(exportAbandoned.status).toBe(409);
    expect((await readJson<{ code: string }>(exportAbandoned)).code).toBe('invalid_transition');
    const completeAbandoned = await api(`/api/v1/admin/exports/${batch1.id}/complete`, {
      token: exporter.token,
      body: { checksum: `sha256:${'a'.repeat(64)}`, snapshot_version: '2026-12-28' },
    });
    expect(completeAbandoned.status).toBe(409);
    expect((await readJson<{ code: string }>(completeAbandoned)).code).toBe('invalid_transition');

    const released = await api(`/api/v1/additions?_t=${nonce()}&limit=500`);
    expect((await readJson<{ items: unknown[] }>(released)).items).toHaveLength(3);

    // Reopening sees all three additions again; body limit wins over query limit.
    const open2 = await api('/api/v1/admin/exports?limit=3', {
      token: exporter.token,
      body: { limit: 2 },
    });
    expect(open2.status).toBe(201);
    const batch2 = await readJson<{ id: string; tree_count: number }>(open2);
    expect(batch2.tree_count).toBe(2);
    const reserved = await db((sql) =>
      sql.exec('SELECT addition_id FROM export_items WHERE export_id = ? ORDER BY position', batch2.id).toArray(),
    );
    expect(reserved.map((row) => String(row.addition_id))).toEqual(additions.slice(0, 2).map((item) => item.id));

    const remaining = await db((sql) =>
      sql.exec('SELECT id FROM additions WHERE export_batch IS NULL AND id NOT IN (SELECT addition_id FROM export_items)').toArray(),
    );
    expect(remaining.map((row) => String(row.id))).toEqual([additions[2].id]);

    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `export:action:${exporter.keyId}`,
        Date.now(),
      );
      sql.exec('DELETE FROM token_buckets WHERE bucket_key = ?', `admin:${exporter.keyId}`);
    });
    const limited = await api(`/api/v1/admin/exports/${batch2.id}/abandon`, {
      token: exporter.token,
      method: 'POST',
    });
    expect(limited.status).toBe(429);
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
    expect(limited.headers.get('ratelimit-limit')).toBe('10');
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
  });

  it('rate limits GET /admin/export with the 10/hour export action bucket', async () => {
    const { moderator, exporter, reader } = await setup();
    await createAddition(moderator.token);
    const open = await api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' });
    expect(open.status).toBe(201);
    const batch = await readJson<{ id: string }>(open);

    // reader has not consumed any exportAction tokens yet: 10 GETs allowed, the 11th is 429.
    for (let index = 0; index < 10; index += 1) {
      const response = await api(`/api/v1/admin/export?batch=${batch.id}`, { token: reader.token });
      expect(response.status, `GET ${index + 1}`).toBe(200);
      expect(response.headers.get('ratelimit-limit') ?? '10').toBe('10');
      await readText(response);
    }
    const limited = await api(`/api/v1/admin/export?batch=${batch.id}`, { token: reader.token });
    expect(limited.status).toBe(429);
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
    expect(limited.headers.get('ratelimit-limit')).toBe('10');
    expect(limited.headers.get('ratelimit-remaining')).toBe('0');
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(limited.headers.get('cache-control')).toBe('no-store');

    // Another key still has its own 10/hour export-action budget.
    const stillAllowed = await api(`/api/v1/admin/export?batch=${batch.id}`, { token: exporter.token });
    expect(stillAllowed.status).toBe(200);
    await readText(stillAllowed);
  });

  it('allows only one winner when two exports are opened concurrently', async () => {
    const { moderator, exporter } = await setup();
    await createAddition(moderator.token);
    await createAddition(moderator.token);
    const [first, second] = await Promise.all([
      api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' }),
      api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = first.status === 409 ? first : second;
    const loserBody = await readJson<{ code: string }>(loser);
    expect(loserBody.code).toBe('export_open');
    const winner = first.status === 201 ? first : second;
    const batch = await readJson<{ id: string; tree_count: number }>(winner);
    expect(batch.tree_count).toBe(2);
    const state = await db((sql) => ({
      open: Number(sql.exec("SELECT COUNT(*) AS c FROM exports WHERE status = 'open'").one().c),
      exports: Number(sql.exec('SELECT COUNT(*) AS c FROM exports').one().c),
      items: Number(sql.exec('SELECT COUNT(*) AS c FROM export_items').one().c),
    }));
    expect(state).toEqual({ open: 1, exports: 1, items: 2 });
  });
});

describe('admin compaction', () => {
  it('deletes expired technical records, compacts exported payloads after grace and preserves approved contact', async () => {
    const { moderator, exporter, reader } = await setup();
    const created = await createAddition(moderator.token, {
      notes: 'nota privada',
      contributor: { name: 'Contacto Clave', email: 'clave@example.com', privacy_consent: true },
    });
    const submissionBefore = await db((sql) =>
      sql.exec('SELECT contact_enc, contact_key_id, payload_json, notes FROM submissions WHERE id = ?', created.submission_id).one(),
    );
    expect(submissionBefore.contact_enc).toEqual(expect.any(String));

    const open = await api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' });
    const batch = await readJson<{ id: string; checksum: string }>(open);
    const ndjson = await readText(await api(`/api/v1/admin/export?batch=${batch.id}`, { token: reader.token }));
    expect(`sha256:${await sha256Hex(ndjson)}`).toBe(batch.checksum);
    const complete = await api(`/api/v1/admin/exports/${batch.id}/complete`, {
      token: exporter.token,
      body: { checksum: batch.checksum, snapshot_version: '2026-12-28' },
    });
    expect(complete.status).toBe(200);

    // Second exported batch (completed 60 days ago): under the default 90-day grace it must stay intact.
    const secondExported = await createAddition(moderator.token, { notes: 'nota 60 dias' });
    const openSecond = await api('/api/v1/admin/exports', { token: exporter.token, method: 'POST' });
    expect(openSecond.status).toBe(201);
    const batchSecond = await readJson<{ id: string; checksum: string }>(openSecond);
    const completeSecond = await api(`/api/v1/admin/exports/${batchSecond.id}/complete`, {
      token: exporter.token,
      body: { checksum: batchSecond.checksum, snapshot_version: '2026-12-28' },
    });
    expect(completeSecond.status).toBe(200);

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const oldIso = new Date(now - 100 * dayMs).toISOString();
    const midIso = new Date(now - 60 * dayMs).toISOString();
    const yesterdayIso = new Date(now - dayMs).toISOString();

    await db((sql) => {
      sql.exec('UPDATE exports SET completed_at = ? WHERE id = ?', oldIso, batch.id);
      sql.exec('UPDATE exports SET completed_at = ? WHERE id = ?', midIso, batchSecond.id);
      sql.exec(
        'INSERT INTO idempotency (key_id, idempotency_key, request_hash, submission_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        exporter.keyId,
        '11111111-1111-4111-8111-111111111111',
        'hash',
        created.submission_id,
        '{}',
        oldIso,
        yesterdayIso,
      );
      sql.exec(
        "INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES ('compact-old-bucket', 1, ?)",
        now - 3 * dayMs,
      );
      sql.exec(
        "INSERT OR REPLACE INTO daily_counters (counter_key, value, updated_at) VALUES ('submit:global:old', 5, ?)",
        oldIso,
      );
    });

    // Also create a fresh, not-yet-exported approved submission: must stay untouched.
    const fresh = await createAddition(moderator.token, {
      contributor: { email: 'fresh@example.com', privacy_consent: true },
    });

    const unauth = await api('/api/v1/admin/maintenance/compact', { method: 'POST' });
    expect(unauth.status).toBe(401);
    const forbiddenRead = await api('/api/v1/admin/maintenance/compact', { token: reader.token, method: 'POST' });
    expect(forbiddenRead.status).toBe(403);
    const forbiddenMod = await api('/api/v1/admin/maintenance/compact', { token: moderator.token, method: 'POST' });
    expect(forbiddenMod.status).toBe(403);
    for (const body of [{ grace_days: 0 }, { grace_days: 366 }, { grace_days: 'abc' }, { foo: 1 }]) {
      const response = await api('/api/v1/admin/maintenance/compact', { token: exporter.token, body });
      expect(response.status, JSON.stringify(body)).toBe(422);
    }

    // Omitted grace_days defaults to 90: only the 100-day-old export qualifies, not the 60-day one.
    const dry = await api('/api/v1/admin/maintenance/compact', {
      token: exporter.token,
      body: { dry_run: true },
    });
    expect(dry.status).toBe(200);
    const dryResult = await readJson<Record<string, number | boolean>>(dry);
    expect(dryResult).toEqual({
      dry_run: true,
      idempotency_deleted: 1,
      token_buckets_deleted: 1,
      daily_counters_deleted: 1,
      sessions_deleted: 0,
      exported_submissions_compacted: 1,
      approved_contacts_deleted: 0,
    });
    const afterDry = await db((sql) => ({
      idem: Number(sql.exec('SELECT COUNT(*) AS c FROM idempotency').one().c),
      payload: sql.exec('SELECT payload_json FROM submissions WHERE id = ?', created.submission_id).one().payload_json,
      contact: sql.exec('SELECT contact_enc FROM submissions WHERE id = ?', created.submission_id).one().contact_enc,
    }));
    expect(afterDry.idem).toBe(1);
    expect(afterDry.payload).toEqual(expect.any(String));
    expect(afterDry.contact).toBe(submissionBefore.contact_enc);

    const realResponse = await api('/api/v1/admin/maintenance/compact', {
      token: exporter.token,
      method: 'POST',
    });
    expect(realResponse.status).toBe(200);
    expect(await readJson(realResponse)).toEqual({
      dry_run: false,
      idempotency_deleted: 1,
      token_buckets_deleted: 1,
      daily_counters_deleted: 1,
      sessions_deleted: 0,
      exported_submissions_compacted: 1,
      approved_contacts_deleted: 0,
    });
    const afterReal = await db((sql) => ({
      idempotency: Number(sql.exec('SELECT COUNT(*) AS c FROM idempotency').one().c),
      oldBucket: Number(sql.exec("SELECT COUNT(*) AS c FROM token_buckets WHERE bucket_key = 'compact-old-bucket'").one().c),
      oldCounter: Number(sql.exec("SELECT COUNT(*) AS c FROM daily_counters WHERE counter_key = 'submit:global:old'").one().c),
      submission: sql.exec('SELECT * FROM submissions WHERE id = ?', created.submission_id).one(),
      second: sql.exec('SELECT * FROM submissions WHERE id = ?', secondExported.submission_id).one(),
      fresh: sql.exec('SELECT * FROM submissions WHERE id = ?', fresh.submission_id).one(),
      additions: Number(sql.exec('SELECT COUNT(*) AS c FROM additions').one().c),
      events: Number(sql.exec('SELECT COUNT(*) AS c FROM submission_events').one().c),
      exports: Number(sql.exec('SELECT COUNT(*) AS c FROM exports').one().c),
    }));
    expect(afterReal.idempotency).toBe(0);
    expect(afterReal.oldBucket).toBe(0);
    expect(afterReal.oldCounter).toBe(0);
    expect(afterReal.submission.payload_json).toBeNull();
    expect(afterReal.submission.notes).toBeNull();
    expect(afterReal.submission.compacted_at).toEqual(expect.any(String));
    expect(afterReal.submission.contact_enc).toBe(submissionBefore.contact_enc);
    expect(afterReal.submission.contact_key_id).toBe('v1');
    expect(afterReal.fresh.payload_json).toEqual(expect.any(String));
    expect(afterReal.fresh.contact_enc).toEqual(expect.any(String));
    expect(afterReal.second.payload_json).toEqual(expect.any(String));
    expect(afterReal.second.notes).toBe('nota 60 dias');
    expect(afterReal.second.compacted_at).toBeNull();
    expect(afterReal.additions).toBe(3);
    expect(afterReal.events).toBeGreaterThanOrEqual(8);
    expect(afterReal.exports).toBe(2);

    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `admin:${exporter.keyId}`,
        Date.now(),
      );
    });
    const limited = await api('/api/v1/admin/maintenance/compact', { token: exporter.token, method: 'POST' });
    expect(limited.status).toBe(429);
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
    expect(limited.headers.get('ratelimit-limit')).toBe('300');
  });
});
