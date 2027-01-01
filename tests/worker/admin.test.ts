import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';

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

async function createSubmission(token: string, overrides: Record<string, unknown> = {}): Promise<{ id: string; created_at: string }> {
  const response = await api('/api/v1/submissions', { token, body: validSubmission(overrides) });
  expect(response.status).toBe(201);
  const data = await readJson<{ id: string; created_at: string }>(response);
  return data;
}

async function db<T>(fn: (sql: SqlStorage) => T): Promise<T> {
  const stub = exports.CensusStore.get(exports.CensusStore.idFromName('global'));
  return runInDurableObject(stub, (_instance, state) => fn(state.storage.sql));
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

describe('admin moderation', () => {
  it('lists submissions with filters, pagination and no contact data', async () => {
    const admin = await bootstrapAdmin();
    const reader = await mintKey(admin.token, ['moderation:read']);
    const contributor = await mintKey(admin.token, ['trees:write']);
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push(
        (await createSubmission(contributor.token, {
          contributor: { name: `Persona ${index}`, email: `p${index}@example.com`, privacy_consent: true },
        })).id,
      );
    }

    const unauth = await api('/api/v1/admin/submissions');
    expect(unauth.status).toBe(401);
    const forbidden = await api('/api/v1/admin/submissions', { token: contributor.token });
    expect(forbidden.status).toBe(403);
    expect((await readJson<{ code: string }>(forbidden)).code).toBe('insufficient_scope');

    const first = await api('/api/v1/admin/submissions?status=pending&limit=2', { token: reader.token });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const page1 = await readJson<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(first);
    expect(page1.items).toHaveLength(2);
    expect(page1.next_cursor).toEqual(expect.any(String));
    expect(page1.items[0]).not.toHaveProperty('contact');
    expect(JSON.stringify(page1)).not.toContain('@example.com');
    expect(JSON.stringify(page1)).not.toContain('contact_enc');
    expect(JSON.stringify(page1)).not.toMatch(/receipt_hash|key_hash/);
    expect(page1.items[0]).toMatchObject({
      status: 'pending',
      species: 'Mangifera indica',
      lat: 10.99,
      lon: -74.8,
      created_by_key: contributor.keyId,
      reviewed_at: null,
      review_reason: null,
      review_note: null,
      duplicate_of: null,
    });

    const page2 = await readJson<{ items: Array<{ id: string }>; next_cursor: string | null }>(
      await api(`/api/v1/admin/submissions?status=pending&limit=2&cursor=${encodeURIComponent(String(page1.next_cursor))}`, {
        token: reader.token,
      }),
    );
    expect(page2.items).toHaveLength(1);
    expect(page2.next_cursor).toBeNull();
    const seen = new Set([...page1.items.map((item) => String(item.id)), page2.items[0].id]);
    expect(seen).toEqual(new Set(ids));

    const approvedOnly = await readJson<{ items: unknown[]; next_cursor: null }>(
      await api('/api/v1/admin/submissions?status=approved', { token: reader.token }),
    );
    expect(approvedOnly.items).toEqual([]);

    const badStatus = await api('/api/v1/admin/submissions?status=nope', { token: reader.token });
    expect(badStatus.status).toBe(422);
    const badLimit = await api('/api/v1/admin/submissions?limit=101', { token: reader.token });
    expect(badLimit.status).toBe(422);
    const badCursor = await api('/api/v1/admin/submissions?cursor=garbage', { token: reader.token });
    expect(badCursor.status).toBe(400);
    expect((await readJson<{ code: string }>(badCursor)).code).toBe('invalid_cursor');

    await db((sql) => {
      sql.exec(
        'INSERT OR REPLACE INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, 0, ?)',
        `admin:${reader.keyId}`,
        Date.now(),
      );
    });
    const limited = await api('/api/v1/admin/submissions', { token: reader.token });
    expect(limited.status).toBe(429);
    expect((await readJson<{ code: string }>(limited)).code).toBe('rate_limited');
    expect(limited.headers.get('ratelimit-limit')).toBe('300');
  });

  it('shows detail, decrypts contact only with include_contact and scope, and audits contact_viewed', async () => {
    const admin = await bootstrapAdmin();
    const moderator = await mintKey(admin.token, ['moderation:read', 'submissions:contact']);
    const reader = await mintKey(admin.token, ['moderation:read']);
    const contributor = await mintKey(admin.token, ['trees:write']);
    const created = await createSubmission(contributor.token, {
      notes: 'nota interna',
      contributor: { name: 'Ana Secreta', email: 'ana.secreta@example.com', privacy_consent: true },
    });

    const plain = await api(`/api/v1/admin/submissions/${created.id}`, { token: moderator.token });
    expect(plain.status).toBe(200);
    const plainText = await plain.text();
    expect(plainText).not.toContain('ana.secreta@example.com');
    expect(plainText).not.toContain('Ana Secreta');
    expect(plainText).not.toContain('contact_enc');
    expect(plainText).not.toContain('contact');
    const plainBody = JSON.parse(plainText) as Record<string, unknown>;
    expect(plainBody).toMatchObject({
      id: created.id,
      status: 'pending',
      notes: 'nota interna',
      license_id: 'CC-BY-4.0',
      payload: { sp: 'Mangifera indica', cn: 'Mango', form: 'Tree', origin: 'Exotic' },
    });
    expect(plainBody).not.toHaveProperty('contact');

    const noScope = await api(`/api/v1/admin/submissions/${created.id}?include_contact=true`, {
      token: reader.token,
    });
    expect(noScope.status).toBe(403);
    expect((await readJson<{ code: string }>(noScope)).code).toBe('insufficient_scope');

    const withContact = await api(`/api/v1/admin/submissions/${created.id}?include_contact=true`, {
      token: moderator.token,
    });
    expect(withContact.status).toBe(200);
    const contactBody = await readJson<{ contact: { name: string; email: string } }>(withContact);
    expect(contactBody.contact).toEqual({ name: 'Ana Secreta', email: 'ana.secreta@example.com' });

    const events = await readJson<{ events: Array<{ event: string; actor: string; data: unknown }> }>(
      await api(`/api/v1/admin/events/${created.id}`, { token: reader.token }),
    );
    expect(events.events.map((event) => event.event)).toEqual(['created', 'contact_viewed']);
    expect(events.events[1].actor).toBe(moderator.keyId);
    expect(JSON.stringify(events)).not.toContain('ana.secreta@example.com');
    expect(JSON.stringify(events)).not.toContain('Ana Secreta');

    const unknown = await api(`/api/v1/admin/submissions/${'sub_' + '0'.repeat(26)}`, { token: reader.token });
    expect(unknown.status).toBe(404);
    const unknownEvents = await api(`/api/v1/admin/events/${'sub_' + '0'.repeat(26)}`, { token: reader.token });
    expect(unknownEvents.status).toBe(404);
  });

  it('approves with validated patch and records additions/events; rejects invalid transitions', async () => {
    const admin = await bootstrapAdmin();
    const moderator = await mintKey(admin.token, ['moderation:read', 'moderation:write']);
    const contributor = await mintKey(admin.token, ['trees:write']);

    const first = await createSubmission(contributor.token, {
      notes: 'nota',
      estado: 'Sano',
      contribur: undefined,
    });
    const approve = await api(`/api/v1/admin/submissions/${first.id}/approve`, {
      token: moderator.token,
      body: { note: 'revisado en campo', patch: { common_name: 'Mango criollo', height_m: 11.5, barrio: 'BARRIO ABAJO', trunk_count: 2 } },
    });
    expect(approve.status).toBe(200);
    const approvedBody = await readJson<Record<string, unknown>>(approve);
    expect(approvedBody).toMatchObject({
      id: first.id,
      status: 'approved',
      reviewer: moderator.keyId,
      review_note: 'revisado en campo',
      payload: {
        sp: 'Mangifera indica',
        cn: 'Mango criollo',
        family: 'Anacardiaceae',
        form: 'Tree',
        origin: 'Exotic',
        h: 11.5,
        trunk: 2,
        barrio: 'BARRIO ABAJO',
        estado: 'Sano',
      },
    });
    expect(approvedBody).not.toHaveProperty('contact');

    const state = await db((sql) => ({
      additions: sql.exec('SELECT * FROM additions').toArray(),
      events: sql.exec('SELECT event, actor, data_json FROM submission_events ORDER BY id').toArray(),
    }));
    expect(state.additions).toHaveLength(1);
    const addition = JSON.parse(String(state.additions[0].payload_json)) as Record<string, unknown>;
    expect(addition).toMatchObject({
      id: expect.stringMatching(/^AP-\d{8}-000001$/),
      submission_id: first.id,
      sp: 'Mangifera indica',
      cn: 'Mango criollo',
      family: 'Anacardiaceae',
      form: 'Tree',
      origin: 'Exotic',
      h: 11.5,
      trunk: 2,
      barrio: 'BARRIO ABAJO',
      estado: 'Sano',
      source: 'aporte_ciudadano',
    });
    expect(state.events.map((event) => event.event)).toEqual(['created', 'approved']);
    expect(JSON.parse(String(state.events[1].data_json))).toEqual({
      addition_id: addition.id,
      note: 'revisado en campo',
    });

    for (const [action, body] of [
      ['approve', {}],
      ['reject', { reason: 'other' }],
      ['duplicate', { duplicate_of: 'BAQ-0002-1-1' }],
    ] as const) {
      const repeat = await api(`/api/v1/admin/submissions/${first.id}/${action}`, {
        token: moderator.token,
        body,
      });
      expect(repeat.status, action).toBe(409);
      expect((await readJson<{ code: string }>(repeat)).code, action).toBe('invalid_transition');
    }

    // Species change re-derives cn/family/form/origin.
    const second = await createSubmission(contributor.token);
    const revised = await api(`/api/v1/admin/submissions/${second.id}/approve`, {
      token: moderator.token,
      body: { patch: { species: 'Roystonea regia', barrio: 'Otro' } },
    });
    expect(revised.status).toBe(200);
    const revisedBody = await readJson<{ payload: Record<string, unknown> }>(revised);
    expect(revisedBody.payload).toMatchObject({
      sp: 'Roystonea regia',
      family: 'Arecaceae',
      form: 'Palm',
      barrio: 'Sin barrio',
    });
    expect(revisedBody.payload.cn).not.toBe('Mango');

    // Patch validation failures.
    const third = await createSubmission(contributor.token);
    const badPatches: Array<[Record<string, unknown>, number, string]> = [
      [{ status: 'approved' }, 422, 'validation_error'],
      [{ contributor: { name: 'X' } }, 422, 'validation_error'],
      [{ license_consent: false }, 422, 'validation_error'],
      [{ sp: 'Otra' }, 422, 'validation_error'],
      [{ id: 'AP-20260101-000001' }, 422, 'validation_error'],
      [{ height_m: 100 }, 422, 'validation_error'],
      [{ lat: 0 }, 422, 'out_of_coverage'],
      [{ species: 'Especie fantasma' }, 422, 'unknown_species'],
      [{ form: 'Palm' }, 422, 'validation_error'],
      [{ family: 'Otra' }, 422, 'validation_error'],
      [{ notes: 'no permitido' }, 422, 'validation_error'],
    ];
    for (const [patch, status, code] of badPatches) {
      const response = await api(`/api/v1/admin/submissions/${third.id}/approve`, {
        token: moderator.token,
        body: { patch },
      });
      expect(response.status, JSON.stringify(patch)).toBe(status);
      expect((await readJson<{ code: string }>(response)).code, JSON.stringify(patch)).toBe(code);
    }
    const badNote = await api(`/api/v1/admin/submissions/${third.id}/approve`, {
      token: moderator.token,
      body: { note: 'x'.repeat(1001) },
    });
    expect(badNote.status).toBe(422);
    const unknownBody = await api(`/api/v1/admin/submissions/${third.id}/approve`, {
      token: moderator.token,
      body: { status: 'approved' },
    });
    expect(unknownBody.status).toBe(422);
    const badJson = await api(`/api/v1/admin/submissions/${third.id}/approve`, {
      token: moderator.token,
      rawBody: '{',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(badJson.status).toBe(400);
    expect((await readJson<{ code: string }>(badJson)).code).toBe('invalid_json');

    // Scope check happens before lookup.
    const forbidden = await api('/api/v1/admin/submissions/nope/approve', {
      token: contributor.token,
      body: {},
    });
    expect(forbidden.status).toBe(403);
    const missing = await api(`/api/v1/admin/submissions/${'sub_' + '0'.repeat(26)}/approve`, {
      token: moderator.token,
      body: {},
    });
    expect(missing.status).toBe(404);
    const events = await readJson<{ events: unknown[] }>(
      await api(`/api/v1/admin/events/${first.id}`, { token: moderator.token }),
    );
    expect(events.events).toHaveLength(2);
  });

  it('rejects and marks duplicates with strict bodies and audit events', async () => {
    const admin = await bootstrapAdmin();
    const moderator = await mintKey(admin.token, ['moderation:read', 'moderation:write']);
    const contributor = await mintKey(admin.token, ['trees:write']);

    const rejectedTarget = await createSubmission(contributor.token);
    const rejectBad: Array<[Record<string, unknown>, number, string]> = [
      [{}, 422, 'validation_error'],
      [{ reason: 'nope' }, 422, 'validation_error'],
      [{ reason: 'other', extra: 1 }, 422, 'validation_error'],
      [{ reason: 'other', note: 'x'.repeat(1001) }, 422, 'validation_error'],
    ];
    for (const [body, status, code] of rejectBad) {
      const response = await api(`/api/v1/admin/submissions/${rejectedTarget.id}/reject`, {
        token: moderator.token,
        body,
      });
      expect(response.status, JSON.stringify(body)).toBe(status);
      expect((await readJson<{ code: string }>(response)).code, JSON.stringify(body)).toBe(code);
    }
    const emptyReject = await api(`/api/v1/admin/submissions/${rejectedTarget.id}/reject`, {
      token: moderator.token,
      method: 'POST',
    });
    expect(emptyReject.status).toBe(400);
    expect((await readJson<{ code: string }>(emptyReject)).code).toBe('invalid_json');

    const rejected = await api(`/api/v1/admin/submissions/${rejectedTarget.id}/reject`, {
      token: moderator.token,
      body: { reason: 'incomplete', note: 'falta foto' },
    });
    expect(rejected.status).toBe(200);
    expect(await readJson(rejected)).toMatchObject({
      id: rejectedTarget.id,
      status: 'rejected',
      review_reason: 'incomplete',
      review_note: 'falta foto',
      reviewer: moderator.keyId,
    });
    const rejectAgain = await api(`/api/v1/admin/submissions/${rejectedTarget.id}/reject`, {
      token: moderator.token,
      body: { reason: 'other' },
    });
    expect(rejectAgain.status).toBe(409);

    const duplicateTarget = await createSubmission(contributor.token);
    for (const body of [
      {},
      { duplicate_of: 'XX-1' },
      { duplicate_of: 'sub_01ABC' },
      { duplicate_of: 'BAQ-0002-1-1', extra: true },
      { duplicate_of: 'BAQ-0002-1-1', note: 'x'.repeat(1001) },
    ]) {
      const response = await api(`/api/v1/admin/submissions/${duplicateTarget.id}/duplicate`, {
        token: moderator.token,
        body,
      });
      expect(response.status, JSON.stringify(body)).toBe(422);
    }
    const duplicated = await api(`/api/v1/admin/submissions/${duplicateTarget.id}/duplicate`, {
      token: moderator.token,
      body: { duplicate_of: 'BAQ-0002-1-1', note: 'mismo individuo' },
    });
    expect(duplicated.status).toBe(200);
    expect(await readJson(duplicated)).toMatchObject({
      id: duplicateTarget.id,
      status: 'duplicate',
      duplicate_of: 'BAQ-0002-1-1',
      review_reason: 'duplicate',
      review_note: 'mismo individuo',
    });
    const approveDuplicate = await api(`/api/v1/admin/submissions/${duplicateTarget.id}/approve`, {
      token: moderator.token,
      body: {},
    });
    expect(approveDuplicate.status).toBe(409);

    const state = await db((sql) => ({
      events: sql.exec('SELECT submission_id, event, actor, data_json FROM submission_events ORDER BY id').toArray(),
      additions: Number(sql.exec('SELECT COUNT(*) AS c FROM additions').one().c),
    }));
    expect(state.additions).toBe(0);
    const rejectedEvents = state.events.filter((event) => event.submission_id === rejectedTarget.id);
    expect(rejectedEvents.map((event) => event.event)).toEqual(['created', 'rejected']);
    expect(JSON.parse(String(rejectedEvents[1].data_json))).toEqual({ reason: 'incomplete', note: 'falta foto' });
    const duplicateEvents = state.events.filter((event) => event.submission_id === duplicateTarget.id);
    expect(duplicateEvents.map((event) => event.event)).toEqual(['created', 'duplicate']);
    expect(JSON.parse(String(duplicateEvents[1].data_json))).toEqual({
      duplicate_of: 'BAQ-0002-1-1',
      note: 'mismo individuo',
    });

    const events = await readJson<{ submission_id: string; events: Array<{ event: string; data: unknown }> }>(
      await api(`/api/v1/admin/events/${rejectedTarget.id}`, { token: moderator.token }),
    );
    expect(events.submission_id).toBe(rejectedTarget.id);
    expect(events.events).toHaveLength(2);
    expect(events.events[1].data).toEqual({ reason: 'incomplete', note: 'falta foto' });
  });
});
