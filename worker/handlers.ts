import {
  canonicalJson,
  constantTimeEqual,
  constantTimeEqualStrings,
  decryptContact,
  encryptContact,
  formatAdditionId,
  fromBase64Url,
  generateApiKeyMaterial,
  generateInvitationToken,
  generateReceiptToken,
  generateSessionToken,
  hashApiKey,
  hashReceiptToken,
  hmacSha256,
  isValidReceiptToken,
  newInvitationId,
  newSubmissionId,
  parseApiKey,
  secondsUntilUtcMidnight,
  sha256Base64Url,
  sha256Hex,
  SESSION_TOKEN_RE,
  toBase64Url,
  ulid,
  utcCompactDate,
  utcDay,
  type ParsedApiKey,
} from './crypto.ts';
import type { Env } from './env.ts';
import { jsonResponse, problemResponse, withSecurityHeaders } from './http.ts';
import {
  BUCKET_SPECS,
  SUBMIT_DAILY_LIMITS,
  advanceBucket,
  bucketHeaders,
  type BucketResult,
  type BucketSpec,
  type BucketState,
} from './rate-limit.ts';
import {
  findSpecies,
  validateApiKeyCreateInput,
  validateIdempotencyKey,
  validateInvitationCreateInput,
  validateInvitationExchangeInput,
  validateSessionCreateInput,
  validateSubmission,
  type InvitationRole,
  type ProblemInfo,
  type PublicPayload,
  type Scope,
  type Tier,
} from './validation.ts';

type DbRow = Record<string, SqlStorageValue>;

const DAILY_CAP = 2000;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const LAST_USED_TOUCH_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const INVITATION_ID_RE = /^inv_[A-Za-z0-9]{26}$/;
const INVITATION_INVALID_DETAIL = 'La invitación no es válida, ya se usó o expiró.';
const DEFAULT_ALLOWED_ORIGIN = 'https://arboladoabiertobq.wsalas.com';
const SESSION_COOKIE_NAME = 'aabq_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const SESSION_LAST_SEEN_MS = 60 * 60 * 1000;
const EXPORT_ID_RE = /^exp_[A-Za-z0-9]{26}$/;

const TITLES: Record<string, string> = {
  invalid_json: 'JSON inválido',
  invalid_cursor: 'Cursor inválido',
  invalid_api_key: 'API key inválida',
  invalid_session: 'Sesión inválida',
  csrf_failed: 'CSRF inválido',
  insufficient_scope: 'Permisos insuficientes',
  not_found: 'No encontrado',
  method_not_allowed: 'Método no permitido',
  invalid_transition: 'Transición inválida',
  idempotency_conflict: 'Conflicto de idempotencia',
  validation_error: 'Solicitud inválida',
  out_of_coverage: 'Fuera de cobertura',
  unknown_species: 'Especie desconocida',
  payload_too_large: 'Cuerpo demasiado grande',
  unsupported_media_type: 'Tipo de contenido no soportado',
  rate_limited: 'Demasiadas peticiones',
  daily_cap_reached: 'Cupo diario alcanzado',
  bootstrap_disabled: 'Bootstrap deshabilitado',
  internal_error: 'Error interno',
  no_additions: 'Sin aportes',
  export_open: 'Exportación abierta',
  checksum_mismatch: 'Checksum incorrecto',
};

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly errors?: ProblemInfo['errors'];
  readonly headers: Record<string, string>;

  constructor(
    problem: ProblemInfo & { headers?: Record<string, string> },
  ) {
    super(problem.code);
    this.status = problem.status;
    this.code = problem.code;
    this.detail = problem.detail;
    this.errors = problem.errors;
    this.headers = problem.headers ?? {};
  }
}

function problemFromInfo(
  problem: ProblemInfo,
  requestId: string,
  instance: string,
  headers?: Record<string, string>,
): Response {
  const extra: Record<string, unknown> = {};
  if (problem.errors && problem.errors.length > 0) extra.errors = problem.errors;
  if (problem.extra) Object.assign(extra, problem.extra);
  const response = problemResponse(
    problem.status,
    problem.code,
    TITLES[problem.code] ?? 'Error',
    problem.detail,
    instance,
    requestId,
    extra,
  );
  for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
  return response;
}

function respondJson(
  body: unknown,
  requestId: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  const response = jsonResponse(body, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  });
  return withSecurityHeaders(response, requestId);
}

function notFound(instance: string, requestId: string, detail = 'El recurso solicitado no existe.'): Response {
  return withSecurityHeaders(
    problemResponse(404, 'not_found', TITLES.not_found, detail, instance, requestId),
    requestId,
  );
}

function methodNotAllowed(allow: string[], instance: string, requestId: string): Response {
  const response = problemResponse(
    405,
    'method_not_allowed',
    TITLES.method_not_allowed,
    `Métodos admitidos: ${allow.join(', ')}.`,
    instance,
    requestId,
  );
  response.headers.set('Allow', allow.join(', '));
  return withSecurityHeaders(response, requestId);
}

function unauthorizedWithChallenge(
  requestId: string,
  instance: string,
  detail = 'Credenciales ausentes o inválidas.',
): Response {
  const response = problemResponse(
    401,
    'invalid_api_key',
    TITLES.invalid_api_key,
    detail,
    instance,
    requestId,
  );
  response.headers.set('WWW-Authenticate', 'Bearer');
  return withSecurityHeaders(response, requestId);
}

function forbidden(requestId: string, instance: string, detail = 'La credencial no tiene el scope requerido.'): Response {
  return withSecurityHeaders(
    problemResponse(403, 'insufficient_scope', TITLES.insufficient_scope, detail, instance, requestId),
    requestId,
  );
}

function oneRow(sql: SqlStorage, query: string, ...bindings: SqlStorageValue[]): DbRow | undefined {
  const rows = sql.exec(query, ...bindings).toArray() as DbRow[];
  return rows[0];
}

function allRows(sql: SqlStorage, query: string, ...bindings: SqlStorageValue[]): DbRow[] {
  return sql.exec(query, ...bindings).toArray() as DbRow[];
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

interface ApiKeyRecord {
  keyId: string;
  keyHash: string;
  label: string;
  scopes: Scope[];
  tier: Tier;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

function rowToKey(row: DbRow): ApiKeyRecord {
  let scopes: Scope[] = [];
  try {
    const parsed: unknown = JSON.parse(String(row.scopes_json));
    if (Array.isArray(parsed)) {
      scopes = parsed.filter((item): item is Scope => typeof item === 'string') as Scope[];
    }
  } catch {
    scopes = [];
  }
  return {
    keyId: String(row.key_id),
    keyHash: String(row.key_hash),
    label: String(row.label),
    scopes,
    tier: row.tier === 'trusted' ? 'trusted' : 'collaborator',
    createdBy: row.created_by === null ? null : String(row.created_by),
    createdAt: String(row.created_at),
    expiresAt: row.expires_at === null ? null : String(row.expires_at),
    revokedAt: row.revoked_at === null ? null : String(row.revoked_at),
    lastUsedAt: row.last_used_at === null ? null : String(row.last_used_at),
  };
}

function readKey(sql: SqlStorage, keyId: string): ApiKeyRecord | null {
  const row = oneRow(sql, 'SELECT * FROM api_keys WHERE key_id = ?', keyId);
  return row ? rowToKey(row) : null;
}

function isKeyActive(key: ApiKeyRecord, nowMs: number): boolean {
  if (key.revokedAt !== null) return false;
  if (key.expiresAt !== null) {
    const expires = Date.parse(key.expiresAt);
    if (Number.isNaN(expires) || expires <= nowMs) return false;
  }
  return true;
}

function keyMetadata(key: ApiKeyRecord): Record<string, unknown> {
  return {
    key_id: key.keyId,
    label: key.label,
    scopes: key.scopes,
    tier: key.tier,
    created_by: key.createdBy,
    created_at: key.createdAt,
    expires_at: key.expiresAt,
    revoked_at: key.revokedAt,
    last_used_at: key.lastUsedAt,
  };
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return match ? match[1] : null;
}

async function authenticateToken(
  token: string,
  env: Env,
  sql: SqlStorage,
  nowMs: number,
): Promise<ApiKeyRecord | null> {
  const parsed = parseApiKey(token);
  if (!parsed) return null;
  const hashBytes = await hmacSha256(env.API_KEY_PEPPER, parsed.secret);
  const row = oneRow(sql, 'SELECT * FROM api_keys WHERE key_id = ?', parsed.keyId);
  if (!row) return null;
  const stored = fromBase64Url(String(row.key_hash));
  if (!stored || stored.length !== hashBytes.length) return null;
  if (!constantTimeEqual(stored, hashBytes)) return null;
  const key = rowToKey(row);
  if (!isKeyActive(key, nowMs)) return null;
  return key;
}

function maybeTouchLastUsed(sql: SqlStorage, key: ApiKeyRecord, nowMs: number): void {
  if (nowMs - LAST_USED_TOUCH_MS > 0 && key.lastUsedAt !== null) {
    const last = Date.parse(key.lastUsedAt);
    if (!Number.isNaN(last) && nowMs - last < LAST_USED_TOUCH_MS) return;
  }
  const nowIso = new Date(nowMs).toISOString();
  const threshold = new Date(nowMs - LAST_USED_TOUCH_MS).toISOString();
  sql.exec(
    'UPDATE api_keys SET last_used_at = ? WHERE key_id = ? AND (last_used_at IS NULL OR last_used_at <= ?)',
    nowIso,
    key.keyId,
    threshold,
  );
  key.lastUsedAt = nowIso;
}

// ---------------------------------------------------------------------------
// Token buckets
// ---------------------------------------------------------------------------

function readBucket(sql: SqlStorage, bucketKey: string): BucketState | null {
  const row = oneRow(
    sql,
    'SELECT tokens, updated_at_ms FROM token_buckets WHERE bucket_key = ?',
    bucketKey,
  );
  if (!row) return null;
  return { tokens: Number(row.tokens), updated_at_ms: Number(row.updated_at_ms) };
}

function writeBucket(sql: SqlStorage, bucketKey: string, state: BucketState): void {
  sql.exec(
    'INSERT INTO token_buckets (bucket_key, tokens, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(bucket_key) DO UPDATE SET tokens = excluded.tokens, updated_at_ms = excluded.updated_at_ms',
    bucketKey,
    state.tokens,
    state.updated_at_ms,
  );
}

function consumeBucket(
  sql: SqlStorage,
  bucketKey: string,
  spec: BucketSpec,
  nowMs: number,
  cost = 1,
): BucketResult {
  const result = advanceBucket(readBucket(sql, bucketKey), spec, nowMs, cost);
  writeBucket(sql, bucketKey, { tokens: result.tokens, updated_at_ms: result.updated_at_ms });
  return result;
}

function rateLimitError(result: BucketResult): HttpError {
  return new HttpError({
    status: 429,
    code: 'rate_limited',
    detail: 'Demasiadas peticiones; inténtalo más tarde.',
    headers: bucketHeaders(result),
  });
}

// ---------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------

interface SubmissionRow {
  id: string;
  status: string;
  payload_json: string | null;
  notes: string | null;
  lat: number;
  lon: number;
  cell: string;
  species: string;
  contact_enc: string | null;
  contact_key_id: string | null;
  created_by_key: string;
  receipt_hash: string;
  license_id: string;
  license_consent_at: string;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
  reviewer: string | null;
  review_reason: string | null;
  review_note: string | null;
  duplicate_of: string | null;
  compacted_at: string | null;
}

function rowToSubmission(row: DbRow): SubmissionRow {
  const text = (value: SqlStorageValue): string | null => (value === null ? null : String(value));
  return {
    id: String(row.id),
    status: String(row.status),
    payload_json: text(row.payload_json),
    notes: text(row.notes),
    lat: Number(row.lat),
    lon: Number(row.lon),
    cell: String(row.cell),
    species: String(row.species),
    contact_enc: text(row.contact_enc),
    contact_key_id: text(row.contact_key_id),
    created_by_key: String(row.created_by_key),
    receipt_hash: String(row.receipt_hash),
    license_id: String(row.license_id),
    license_consent_at: String(row.license_consent_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    reviewed_at: text(row.reviewed_at),
    reviewer: text(row.reviewer),
    review_reason: text(row.review_reason),
    review_note: text(row.review_note),
    duplicate_of: text(row.duplicate_of),
    compacted_at: text(row.compacted_at),
  };
}

function readSubmission(sql: SqlStorage, id: string): SubmissionRow | null {
  const row = oneRow(sql, 'SELECT * FROM submissions WHERE id = ?', id);
  return row ? rowToSubmission(row) : null;
}

function statusView(row: SubmissionRow): Record<string, unknown> {
  const view: Record<string, unknown> = {
    id: row.id,
    status: row.status,
    species: row.species,
    lat: row.lat,
    lon: row.lon,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.review_reason !== null) view.review_reason = row.review_reason;
  if (row.review_note !== null) view.review_note = row.review_note;
  return view;
}

function buildAdditionTree(id: string, submissionId: string, payload: PublicPayload): Record<string, unknown> {
  return {
    id,
    submission_id: submissionId,
    lat: payload.lat,
    lon: payload.lon,
    sp: payload.sp,
    cn: payload.cn,
    family: payload.family,
    form: payload.form,
    origin: payload.origin,
    h: payload.h,
    dbh: payload.dbh,
    trunk: payload.trunk,
    estado: payload.estado,
    riesgo: payload.riesgo,
    empl: payload.empl,
    barrio: payload.barrio,
    source: 'aporte_ciudadano',
  };
}

/** Shared transactional approval helper (also used by Phase 3 moderation). */
export function approveSubmissionTx(
  sql: SqlStorage,
  submission: SubmissionRow,
  reviewer: string,
  nowMs: number,
  note: string | null = null,
): { additionId: string } {
  if (submission.status !== 'pending') {
    throw new HttpError({
      status: 409,
      code: 'invalid_transition',
      detail: 'Solo se puede aprobar un alta en estado `pending`.',
    });
  }
  const nowIso = new Date(nowMs).toISOString();
  sql.exec(
    "UPDATE submissions SET status = 'approved', updated_at = ?, reviewed_at = ?, reviewer = ?, review_note = COALESCE(?, review_note) WHERE id = ? AND status = 'pending'",
    nowIso,
    nowIso,
    reviewer,
    note,
    submission.id,
  );
  const updatedRow = oneRow(sql, 'SELECT status FROM submissions WHERE id = ?', submission.id);
  if (!updatedRow || String(updatedRow.status) !== 'approved') {
    throw new HttpError({
      status: 409,
      code: 'invalid_transition',
      detail: 'Solo se puede aprobar un alta en estado `pending`.',
    });
  }
  const sequenceName = `addition:${utcCompactDate(nowMs)}`;
  const sequence = oneRow(sql, 'SELECT next_value FROM sequences WHERE name = ?', sequenceName);
  const nextValue = sequence ? Number(sequence.next_value) : 1;
  sql.exec(
    'INSERT INTO sequences (name, next_value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET next_value = excluded.next_value',
    sequenceName,
    nextValue + 1,
  );
  const additionId = formatAdditionId(nowMs, nextValue);
  const payload = JSON.parse(submission.payload_json ?? '{}') as PublicPayload;
  const addition = buildAdditionTree(additionId, submission.id, payload);
  sql.exec(
    'INSERT INTO additions (id, submission_id, payload_json, lat, lon, cell, species, created_at, export_batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)',
    additionId,
    submission.id,
    canonicalJson(addition),
    payload.lat,
    payload.lon,
    submission.cell,
    submission.species,
    nowIso,
  );
  sql.exec(
    "INSERT INTO submission_events (submission_id, event, actor, at, data_json) VALUES (?, 'approved', ?, ?, ?)",
    submission.id,
    reviewer,
    nowIso,
    canonicalJson(note ? { addition_id: additionId, note } : { addition_id: additionId }),
  );
  return { additionId };
}

async function handleCreateSubmission(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const instance = url.pathname;
  if (bodyText.trim() === '') {
    return withSecurityHeaders(
      problemResponse(400, 'invalid_json', TITLES.invalid_json, 'Cuerpo JSON requerido.', instance, requestId),
      requestId,
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return withSecurityHeaders(
      problemResponse(400, 'invalid_json', TITLES.invalid_json, 'JSON inválido.', instance, requestId),
      requestId,
    );
  }

  let autoApprove = false;
  const autoApproveRaw = url.searchParams.get('auto_approve');
  if (autoApproveRaw !== null) {
    if (autoApproveRaw === 'true') autoApprove = true;
    else if (autoApproveRaw !== 'false') {
      return withSecurityHeaders(
        problemFromInfo(
          {
            status: 422,
            code: 'validation_error',
            detail: 'auto_approve inválido.',
            errors: [{ field: 'auto_approve', message: 'Debe ser true o false.' }],
          },
          requestId,
          instance,
        ),
        requestId,
      );
    }
  }

  const idempotencyKeyResult = validateIdempotencyKey(request.headers.get('Idempotency-Key'));
  if (!idempotencyKeyResult.ok) {
    return withSecurityHeaders(problemFromInfo(idempotencyKeyResult.problem, requestId, instance), requestId);
  }
  const idempotencyKey = idempotencyKeyResult.value;

  const token = bearerToken(request);
  if (!token) return unauthorizedWithChallenge(requestId, instance);
  const sql = storage.sql;
  const key = await authenticateToken(token, env, sql, nowMs);
  if (!key) return unauthorizedWithChallenge(requestId, instance);
  if (!key.scopes.includes('trees:write')) {
    return forbidden(requestId, instance, 'Se requiere scope `trees:write`.');
  }
  if (
    autoApprove &&
    !(key.tier === 'trusted' && key.scopes.includes('moderation:write'))
  ) {
    return forbidden(requestId, instance, 'auto_approve requiere tier `trusted` y scope `moderation:write`.');
  }

  const validated = validateSubmission(body, nowMs);
  if (!validated.ok) {
    return withSecurityHeaders(problemFromInfo(validated.problem, requestId, instance), requestId);
  }
  const value = validated.value;

  const requestHash = await sha256Hex(`${bodyText}|${autoApprove ? '1' : '0'}`);
  const submissionId = newSubmissionId(nowMs);
  const receiptToken = generateReceiptToken();
  const receiptHash = await hashReceiptToken(receiptToken);
  const contactEnc =
    value.contact !== null
      ? await encryptContact(env.PII_KEY_V1, `${submissionId}|v1`, value.contact)
      : null;
  const payloadJson = canonicalJson(value.payload);
  const nowIso = new Date(nowMs).toISOString();
  const day = utcDay(nowMs);

  type Outcome =
    | { kind: 'replay'; responseJson: string }
    | { kind: 'created'; stored: Record<string, unknown> };

  let outcome: Outcome;
  try {
    outcome = storage.transactionSync((): Outcome => {
      const currentKey = readKey(sql, key.keyId);
      if (!currentKey || !isKeyActive(currentKey, nowMs)) {
        throw new HttpError({
          status: 401,
          code: 'invalid_api_key',
          detail: 'API key ausente o inválida.',
          headers: { 'WWW-Authenticate': 'Bearer' },
        });
      }
      if (!currentKey.scopes.includes('trees:write')) {
        throw new HttpError({
          status: 403,
          code: 'insufficient_scope',
          detail: 'Se requiere scope `trees:write`.',
        });
      }
      if (
        autoApprove &&
        !(currentKey.tier === 'trusted' && currentKey.scopes.includes('moderation:write'))
      ) {
        throw new HttpError({
          status: 403,
          code: 'insufficient_scope',
          detail: 'auto_approve requiere tier `trusted` y scope `moderation:write`.',
        });
      }

      if (idempotencyKey !== null) {
        const existing = oneRow(
          sql,
          'SELECT request_hash, response_json, expires_at FROM idempotency WHERE key_id = ? AND idempotency_key = ?',
          currentKey.keyId,
          idempotencyKey,
        );
        if (existing) {
          const expiresMs = Date.parse(String(existing.expires_at));
          if (!Number.isNaN(expiresMs) && expiresMs > nowMs) {
            if (String(existing.request_hash) === requestHash) {
              return { kind: 'replay', responseJson: String(existing.response_json) };
            }
            throw new HttpError({
              status: 409,
              code: 'idempotency_conflict',
              detail: 'La Idempotency-Key ya se usó con un cuerpo distinto.',
            });
          }
          sql.exec(
            'DELETE FROM idempotency WHERE key_id = ? AND idempotency_key = ?',
            currentKey.keyId,
            idempotencyKey,
          );
        }
      }

      const counterKey = `submissions:global:${day}`;
      const counter = oneRow(sql, 'SELECT value FROM daily_counters WHERE counter_key = ?', counterKey);
      const count = counter ? Number(counter.value) : 0;
      if (count >= DAILY_CAP) {
        throw new HttpError({
          status: 503,
          code: 'daily_cap_reached',
          detail: 'Se alcanzó el cupo diario global de altas.',
          headers: { 'Retry-After': String(secondsUntilUtcMidnight(nowMs)) },
        });
      }

      const hourSpec =
        currentKey.tier === 'trusted'
          ? BUCKET_SPECS.submitHourTrusted
          : BUCKET_SPECS.submitHourCollaborator;
      const hourKey = `submit:hour:${currentKey.keyId}`;
      const hourResult = advanceBucket(readBucket(sql, hourKey), hourSpec, nowMs);
      if (!hourResult.allowed) throw rateLimitError(hourResult);

      const midnightSeconds = secondsUntilUtcMidnight(nowMs);
      const keyDailyKey = `submit:key:${currentKey.keyId}:${day}`;
      const keyDailyRow = oneRow(
        sql,
        'SELECT value FROM daily_counters WHERE counter_key = ?',
        keyDailyKey,
      );
      const keyDailyCount = keyDailyRow ? Number(keyDailyRow.value) : 0;
      const keyDailyLimit =
        currentKey.tier === 'trusted'
          ? SUBMIT_DAILY_LIMITS.trusted
          : SUBMIT_DAILY_LIMITS.collaborator;
      if (keyDailyCount >= keyDailyLimit) {
        throw new HttpError({
          status: 429,
          code: 'rate_limited',
          detail: 'Cuota diaria de la API key agotada.',
          headers: {
            'Retry-After': String(midnightSeconds),
            'RateLimit-Limit': String(keyDailyLimit),
            'RateLimit-Remaining': '0',
            'RateLimit-Reset': String(midnightSeconds),
          },
        });
      }

      writeBucket(sql, hourKey, { tokens: hourResult.tokens, updated_at_ms: hourResult.updated_at_ms });
      sql.exec(
        'INSERT INTO daily_counters (counter_key, value, updated_at) VALUES (?, 1, ?) ON CONFLICT(counter_key) DO UPDATE SET value = value + 1, updated_at = excluded.updated_at',
        keyDailyKey,
        nowIso,
      );
      sql.exec(
        'INSERT INTO daily_counters (counter_key, value, updated_at) VALUES (?, 1, ?) ON CONFLICT(counter_key) DO UPDATE SET value = value + 1, updated_at = excluded.updated_at',
        counterKey,
        nowIso,
      );

      sql.exec(
        `INSERT INTO submissions (
          id, status, payload_json, notes, lat, lon, cell, species,
          contact_enc, contact_key_id, created_by_key, receipt_hash,
          license_id, license_consent_at, created_at, updated_at
        ) VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CC-BY-4.0', ?, ?, ?)`,
        submissionId,
        payloadJson,
        value.notes,
        value.lat,
        value.lon,
        value.cell,
        value.species,
        contactEnc,
        contactEnc === null ? null : 'v1',
        currentKey.keyId,
        receiptHash,
        nowIso,
        nowIso,
        nowIso,
      );
      sql.exec(
        "INSERT INTO submission_events (submission_id, event, actor, at, data_json) VALUES (?, 'created', ?, ?, ?)",
        submissionId,
        currentKey.keyId,
        nowIso,
        canonicalJson({ auto_approve: autoApprove }),
      );

      if (autoApprove) {
        const submission = readSubmission(sql, submissionId);
        if (!submission) throw new Error('submission missing after insert');
        approveSubmissionTx(sql, submission, currentKey.keyId, nowMs);
      }

      const stored: Record<string, unknown> = {
        id: submissionId,
        status: autoApprove ? 'approved' : 'pending',
        created_at: nowIso,
      };
      if (idempotencyKey !== null) {
        sql.exec(
          'INSERT INTO idempotency (key_id, idempotency_key, request_hash, submission_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          currentKey.keyId,
          idempotencyKey,
          requestHash,
          submissionId,
          JSON.stringify(stored),
          nowIso,
          new Date(nowMs + IDEMPOTENCY_TTL_MS).toISOString(),
        );
      }
      maybeTouchLastUsed(sql, currentKey, nowMs);
      return { kind: 'created', stored };
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          {
            status: error.status,
            code: error.code,
            detail: error.detail,
            errors: error.errors,
          },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }

  if (outcome.kind === 'replay') {
    return respondJson(JSON.parse(outcome.responseJson), requestId, 200);
  }
  return respondJson({ ...outcome.stored, receipt_token: receiptToken }, requestId, 201);
}

interface Credential {
  mode: 'key';
  key: ApiKeyRecord;
  bucketKey: string;
  actor: string;
}
interface ReceiptCredential {
  mode: 'receipt';
  receiptHash: string;
  bucketKey: string;
  actor: string;
}
type StatusCredential = Credential | ReceiptCredential;

async function resolveStatusCredential(
  request: Request,
  url: URL,
  env: Env,
  sql: SqlStorage,
  nowMs: number,
  requestId: string,
  instance: string,
): Promise<{ ok: true; credential: StatusCredential } | { ok: false; response: Response }> {
  const header = request.headers.get('Authorization');
  if (header !== null) {
    const token = bearerToken(request);
    if (!token) {
      return { ok: false, response: unauthorizedWithChallenge(requestId, instance) };
    }
    const key = await authenticateToken(token, env, sql, nowMs);
    if (!key) {
      return { ok: false, response: unauthorizedWithChallenge(requestId, instance) };
    }
    if (!key.scopes.includes('trees:write')) {
      return { ok: false, response: forbidden(requestId, instance, 'Se requiere scope `trees:write`.') };
    }
    return {
      ok: true,
      credential: { mode: 'key', key, bucketKey: `status:key:${key.keyId}`, actor: key.keyId },
    };
  }
  const receipt = request.headers.get('X-Receipt-Token');
  if (!receipt) {
    return { ok: false, response: unauthorizedWithChallenge(requestId, instance) };
  }
  if (!isValidReceiptToken(receipt)) {
    return { ok: false, response: unauthorizedWithChallenge(requestId, instance) };
  }
  const receiptHash = await hashReceiptToken(receipt);
  return {
    ok: true,
    credential: { mode: 'receipt', receiptHash, bucketKey: `status:receipt:${receiptHash}`, actor: 'public' },
  };
}

function ownsSubmission(credential: StatusCredential, row: SubmissionRow): boolean {
  if (credential.mode === 'key') return row.created_by_key === credential.key.keyId;
  const stored = fromBase64Url(row.receipt_hash);
  const given = fromBase64Url(credential.receiptHash);
  if (!stored || !given) return false;
  return constantTimeEqual(stored, given);
}

function submissionIdLooksValid(id: string): boolean {
  return /^sub_[A-Za-z0-9]{26}$/.test(id);
}

async function handleGetSubmission(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  id: string,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  const resolved = await resolveStatusCredential(request, url, env, sql, nowMs, requestId, instance);
  if (!resolved.ok) return resolved.response;
  const credential = resolved.credential;

  try {
    const result = storage.transactionSync(() => {
      if (credential.mode === 'key') {
        const currentKey = readKey(sql, credential.key.keyId);
        if (!currentKey || !isKeyActive(currentKey, nowMs)) {
          throw new HttpError({
            status: 401,
            code: 'invalid_api_key',
            detail: 'API key ausente o inválida.',
            headers: { 'WWW-Authenticate': 'Bearer' },
          });
        }
        credential.key = currentKey;
      }
      const bucket = consumeBucket(sql, credential.bucketKey, BUCKET_SPECS.status, nowMs);
      if (!bucket.allowed) throw rateLimitError(bucket);
      if (!submissionIdLooksValid(id)) return null;
      const row = readSubmission(sql, id);
      if (!row) return null;
      if (!ownsSubmission(credential, row)) return null;
      if (credential.mode === 'key') maybeTouchLastUsed(sql, credential.key, nowMs);
      return row;
    });
    if (!result) return notFound(instance, requestId, 'Alta inexistente.');
    return respondJson(statusView(result), requestId, 200);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

async function handleDeleteSubmission(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  id: string,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  const resolved = await resolveStatusCredential(request, url, env, sql, nowMs, requestId, instance);
  if (!resolved.ok) return resolved.response;
  const credential = resolved.credential;

  try {
    const result = storage.transactionSync(() => {
      if (credential.mode === 'key') {
        const currentKey = readKey(sql, credential.key.keyId);
        if (!currentKey || !isKeyActive(currentKey, nowMs)) {
          throw new HttpError({
            status: 401,
            code: 'invalid_api_key',
            detail: 'API key ausente o inválida.',
            headers: { 'WWW-Authenticate': 'Bearer' },
          });
        }
        credential.key = currentKey;
      }
      const bucket = consumeBucket(sql, credential.bucketKey, BUCKET_SPECS.status, nowMs);
      if (!bucket.allowed) throw rateLimitError(bucket);
      if (!submissionIdLooksValid(id)) return { kind: 'missing' as const };
      const row = readSubmission(sql, id);
      if (!row || !ownsSubmission(credential, row)) return { kind: 'missing' as const };
      if (row.status !== 'pending') {
        throw new HttpError({
          status: 409,
          code: 'invalid_transition',
          detail: 'Solo se puede retirar un alta en estado `pending`.',
        });
      }
      const nowIso = new Date(nowMs).toISOString();
      sql.exec(
        "UPDATE submissions SET status = 'withdrawn', updated_at = ? WHERE id = ? AND status = 'pending'",
        nowIso,
        row.id,
      );
      sql.exec(
        "INSERT INTO submission_events (submission_id, event, actor, at, data_json) VALUES (?, 'withdrawn', ?, ?, NULL)",
        row.id,
        credential.actor,
        nowIso,
      );
      if (credential.mode === 'key') maybeTouchLastUsed(sql, credential.key, nowMs);
      return { kind: 'ok' as const, row: { ...row, status: 'withdrawn', updated_at: nowIso } };
    });
    if (result.kind === 'missing') return notFound(instance, requestId, 'Alta inexistente.');
    return respondJson(statusView(result.row), requestId, 200);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Additions (public delta)
// ---------------------------------------------------------------------------

function encodeCursor(createdAt: string, id: string): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify([createdAt, id])));
}

function decodeCursor(value: string): { createdAt: string; id: string } | null {
  const bytes = fromBase64Url(value);
  if (!bytes || bytes.length === 0) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [createdAt, id] = parsed;
    if (typeof createdAt !== 'string' || typeof id !== 'string') return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt)) return null;
    if (Number.isNaN(Date.parse(createdAt))) return null;
    if (!/^AP-\d{8}-\d{6}$/.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function handleAdditions(
  url: URL,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  ipHash: string,
): Response {
  const instance = url.pathname;
  const sql = storage.sql;
  const params = url.searchParams;

  const limitRaw = params.get('limit');
  let limit = 100;
  if (limitRaw !== null) {
    if (!/^\d{1,4}$/.test(limitRaw)) {
      return withSecurityHeaders(
        problemFromInfo(
          {
            status: 400,
            code: 'validation_error',
            detail: 'limit inválido.',
            errors: [{ field: 'limit', message: 'Debe ser un entero entre 1 y 500.' }],
          },
          requestId,
          instance,
        ),
        requestId,
      );
    }
    limit = Number(limitRaw);
    if (limit < 1 || limit > 500) {
      return withSecurityHeaders(
        problemFromInfo(
          {
            status: 400,
            code: 'validation_error',
            detail: 'limit inválido.',
            errors: [{ field: 'limit', message: 'Debe ser un entero entre 1 y 500.' }],
          },
          requestId,
          instance,
        ),
        requestId,
      );
    }
  }

  let since: string | null = null;
  if (params.has('since')) {
    const raw = params.get('since') ?? '';
    if (!ISO_TIMESTAMP_RE.test(raw) || Number.isNaN(Date.parse(raw))) {
      return withSecurityHeaders(
        problemFromInfo(
          {
            status: 400,
            code: 'validation_error',
            detail: 'since inválido.',
            errors: [{ field: 'since', message: 'Debe ser un timestamp ISO-8601.' }],
          },
          requestId,
          instance,
        ),
        requestId,
      );
    }
    since = new Date(Date.parse(raw)).toISOString();
  }

  let cursor: { createdAt: string; id: string } | null = null;
  if (params.has('cursor')) {
    const raw = params.get('cursor') ?? '';
    cursor = decodeCursor(raw);
    if (!cursor) {
      return withSecurityHeaders(
        problemFromInfo(
          {
            status: 400,
            code: 'invalid_cursor',
            detail: 'Cursor inválido.',
            errors: [{ field: 'cursor', message: 'Cursor opaco inválido.' }],
          },
          requestId,
          instance,
        ),
        requestId,
      );
    }
  }

  try {
    const rows = storage.transactionSync(() => {
      const bucketKey = `additions:ip:${ipHash}`;
      const bucket = consumeBucket(sql, bucketKey, BUCKET_SPECS.additions, nowMs);
      if (!bucket.allowed) throw rateLimitError(bucket);
      let result: DbRow[];
      if (cursor) {
        result = allRows(
          sql,
          'SELECT id, payload_json, created_at FROM additions WHERE export_batch IS NULL AND (? IS NULL OR created_at >= ?) AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at ASC, id ASC LIMIT ?',
          since,
          since,
          cursor.createdAt,
          cursor.createdAt,
          cursor.id,
          limit + 1,
        );
      } else {
        result = allRows(
          sql,
          'SELECT id, payload_json, created_at FROM additions WHERE export_batch IS NULL AND (? IS NULL OR created_at >= ?) ORDER BY created_at ASC, id ASC LIMIT ?',
          since,
          since,
          limit + 1,
        );
      }
      return result;
    });
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    const items = pageRows.map((row) => JSON.parse(String(row.payload_json)) as unknown);
    let nextCursor: string | null = null;
    if (hasMore && pageRows.length > 0) {
      const last = pageRows[pageRows.length - 1];
      nextCursor = encodeCursor(String(last.created_at), String(last.id));
    }
    return respondJson({ items, next_cursor: nextCursor }, requestId, 200, {
      'Cache-Control': 'public, max-age=60',
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Sessions and panel roles
// ---------------------------------------------------------------------------

type PanelRole = 'admin' | 'reviewer';

function roleForScopes(scopes: Scope[]): PanelRole | null {
  if (scopes.includes('keys:admin')) return 'admin';
  if (scopes.includes('moderation:read') || scopes.includes('moderation:write')) return 'reviewer';
  return null;
}

function cookieValue(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

function sessionCookieHeader(request: Request, token: string, maxAgeSeconds: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  try {
    if (!isLocalHostname(new URL(request.url).hostname)) parts.push('Secure');
  } catch {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function clearSessionCookieHeader(request: Request): string {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  try {
    if (!isLocalHostname(new URL(request.url).hostname)) parts.push('Secure');
  } catch {
    parts.push('Secure');
  }
  return parts.join('; ');
}

type SessionAuthResult =
  | { status: 'missing' }
  | { status: 'invalid' }
  | { status: 'ok'; key: ApiKeyRecord; role: PanelRole; expiresAt: string };

async function authenticateSession(
  request: Request,
  sql: SqlStorage,
  nowMs: number,
): Promise<SessionAuthResult> {
  const token = cookieValue(request, SESSION_COOKIE_NAME);
  if (token === null) return { status: 'missing' };
  if (!SESSION_TOKEN_RE.test(token)) return { status: 'invalid' };
  const tokenHash = await sha256Hex(token);
  const row = oneRow(sql, 'SELECT * FROM sessions WHERE token_hash = ?', tokenHash);
  if (!row) return { status: 'invalid' };
  const expiresMs = Date.parse(String(row.expires_at));
  if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
    sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
    return { status: 'invalid' };
  }
  const key = readKey(sql, String(row.key_id));
  const role = key ? roleForScopes(key.scopes) : null;
  if (!key || !isKeyActive(key, nowMs) || !role) {
    sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
    return { status: 'invalid' };
  }
  const lastSeenMs = Date.parse(String(row.last_seen_at));
  if (Number.isNaN(lastSeenMs) || nowMs - lastSeenMs >= SESSION_LAST_SEEN_MS) {
    sql.exec(
      'UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?',
      new Date(nowMs).toISOString(),
      tokenHash,
    );
  }
  return { status: 'ok', key, role, expiresAt: String(row.expires_at) };
}

function invalidSessionResponse(
  request: Request,
  instance: string,
  requestId: string,
  detail = 'Sesión ausente, inválida o expirada.',
): Response {
  const response = problemResponse(
    401,
    'invalid_session',
    TITLES.invalid_session,
    detail,
    instance,
    requestId,
  );
  if (cookieValue(request, SESSION_COOKIE_NAME) !== null) {
    response.headers.set('Set-Cookie', clearSessionCookieHeader(request));
  }
  return withSecurityHeaders(response, requestId);
}

async function handleCreateSession(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  ipHash: string,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  try {
    const body = parseJsonBody(bodyText, false);
    const validated = validateSessionCreateInput(body);
    if (!validated.ok) {
      return withSecurityHeaders(problemFromInfo(validated.problem, requestId, instance), requestId);
    }
    const apiKey = validated.value;
    const parsed = parseApiKey(apiKey);
    let hashBytes: Uint8Array | null = null;
    if (parsed) hashBytes = await hmacSha256(env.API_KEY_PEPPER, parsed.secret);
    const sessionToken = generateSessionToken();
    const tokenHash = await sha256Hex(sessionToken);
    const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
    type SessionOutcome =
      | { kind: 'ok'; data: Record<string, unknown> }
      | { kind: 'unauthorized' }
      | { kind: 'forbidden' };
    const outcome = storage.transactionSync((): SessionOutcome => {
      const bucket = consumeBucket(sql, `session:ip:${ipHash}:hour`, BUCKET_SPECS.sessionCreate, nowMs);
      if (!bucket.allowed) throw rateLimitError(bucket);
      if (!parsed || !hashBytes) return { kind: 'unauthorized' };
      const row = oneRow(sql, 'SELECT * FROM api_keys WHERE key_id = ?', parsed.keyId);
      if (!row) return { kind: 'unauthorized' };
      const stored = fromBase64Url(String(row.key_hash));
      if (!stored || stored.length !== hashBytes.length || !constantTimeEqual(stored, hashBytes)) {
        return { kind: 'unauthorized' };
      }
      const key = rowToKey(row);
      if (!isKeyActive(key, nowMs)) return { kind: 'unauthorized' };
      const role = roleForScopes(key.scopes);
      if (!role) return { kind: 'forbidden' };
      const nowIso = new Date(nowMs).toISOString();
      sql.exec(
        'INSERT INTO sessions (token_hash, key_id, role, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
        tokenHash,
        key.keyId,
        role,
        nowIso,
        expiresAt,
        nowIso,
      );
      maybeTouchLastUsed(sql, key, nowMs);
      return {
        kind: 'ok',
        data: {
          role,
          key_id: key.keyId,
          label: key.label,
          scopes: key.scopes,
          expires_at: expiresAt,
        },
      };
    });
    if (outcome.kind === 'unauthorized') return unauthorizedWithChallenge(requestId, instance);
    if (outcome.kind === 'forbidden') {
      return forbidden(requestId, instance, 'Esta clave no tiene acceso a los paneles.');
    }
    return respondJson(outcome.data, requestId, 201, {
      'Set-Cookie': sessionCookieHeader(request, sessionToken, SESSION_TTL_SECONDS),
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

async function handleGetSession(
  request: Request,
  url: URL,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const instance = url.pathname;
  const auth = await authenticateSession(request, storage.sql, nowMs);
  if (auth.status !== 'ok') return invalidSessionResponse(request, instance, requestId);
  return respondJson(
    {
      role: auth.role,
      key_id: auth.key.keyId,
      label: auth.key.label,
      scopes: auth.key.scopes,
      expires_at: auth.expiresAt,
    },
    requestId,
    200,
  );
}

async function handleDeleteSession(
  request: Request,
  url: URL,
  storage: DurableObjectStorage,
  requestId: string,
): Promise<Response> {
  const instance = url.pathname;
  const token = cookieValue(request, SESSION_COOKIE_NAME);
  if (token === null) {
    return withSecurityHeaders(
      problemResponse(
        401,
        'invalid_session',
        TITLES.invalid_session,
        'Sesión ausente o inválida.',
        instance,
        requestId,
      ),
      requestId,
    );
  }
  if (SESSION_TOKEN_RE.test(token)) {
    const tokenHash = await sha256Hex(token);
    storage.sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
  }
  const response = new Response(null, {
    status: 204,
    headers: {
      'Set-Cookie': clearSessionCookieHeader(request),
      'Cache-Control': 'no-store',
    },
  });
  return withSecurityHeaders(response, requestId);
}

// ---------------------------------------------------------------------------
// Invitations (single-use)
// ---------------------------------------------------------------------------

interface InvitationRow {
  id: string;
  tokenHash: string;
  label: string;
  keyValidDays: number;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  keyId: string | null;
  keyExpiresAt: string | null;
  role: InvitationRole;
}

function rowToInvitation(row: DbRow): InvitationRow {
  const text = (value: SqlStorageValue): string | null => (value === null ? null : String(value));
  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    label: String(row.label),
    keyValidDays: Number(row.key_valid_days),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
    usedAt: text(row.used_at),
    revokedAt: text(row.revoked_at),
    keyId: text(row.key_id),
    keyExpiresAt: text(row.key_expires_at),
    role: row.role === 'reviewer' ? 'reviewer' : 'collaborator',
  };
}

function readInvitationById(sql: SqlStorage, id: string): InvitationRow | null {
  const row = oneRow(sql, 'SELECT * FROM invitations WHERE id = ?', id);
  return row ? rowToInvitation(row) : null;
}

type InvitationStatus = 'active' | 'used' | 'revoked' | 'expired';

function invitationStatus(row: InvitationRow, nowMs: number): InvitationStatus {
  if (row.usedAt !== null) return 'used';
  if (row.revokedAt !== null) return 'revoked';
  const expires = Date.parse(row.expiresAt);
  if (Number.isNaN(expires) || expires <= nowMs) return 'expired';
  return 'active';
}

function invitationMetadata(row: InvitationRow, nowMs: number): Record<string, unknown> {
  return {
    id: row.id,
    label: row.label,
    key_valid_days: row.keyValidDays,
    created_by: row.createdBy,
    created_at: row.createdAt,
    expires_at: row.expiresAt,
    used_at: row.usedAt,
    revoked_at: row.revokedAt,
    key_id: row.keyId,
    key_expires_at: row.keyExpiresAt,
    role: row.role,
    status: invitationStatus(row, nowMs),
  };
}

function firstAllowedOrigin(env: Env): string {
  const origin = (env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .find(Boolean);
  if (!origin) return DEFAULT_ALLOWED_ORIGIN;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // ignore invalid origin
  }
  return DEFAULT_ALLOWED_ORIGIN;
}

function decodeInvitationCursor(value: string): { createdAt: string; id: string } | null {
  const bytes = fromBase64Url(value);
  if (!bytes || bytes.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [createdAt, id] = parsed;
    if (typeof createdAt !== 'string' || typeof id !== 'string') return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt)) return null;
    if (Number.isNaN(Date.parse(createdAt))) return null;
    if (!INVITATION_ID_RE.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

function consumeInvitationAdminBuckets(sql: SqlStorage, key: ApiKeyRecord, nowMs: number): void {
  consumeAdminBuckets(sql, key, nowMs);
  const bucket = consumeBucket(sql, `invite:key:${key.keyId}:hour`, BUCKET_SPECS.inviteCreate, nowMs);
  if (!bucket.allowed) throw rateLimitError(bucket);
}

async function handleCreateInvitation(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  try {
    const key = await requireApiKey(request, env, sql, nowMs);
    ensureScopes(key, ['keys:admin']);
    const body = parseJsonBody(bodyText, false);
    const validated = validateInvitationCreateInput(body);
    if (!validated.ok) {
      return withSecurityHeaders(problemFromInfo(validated.problem, requestId, instance), requestId);
    }
    const input = validated.value;
    const token = generateInvitationToken();
    const tokenHash = await sha256Base64Url(token);
    const invitationId = newInvitationId(nowMs);
    const expiresAt = new Date(nowMs + input.expiresInDays * DAY_MS).toISOString();
    const invitePath = input.role === 'reviewer' ? '/login/' : '/aportar/';
    const inviteUrl = `${firstAllowedOrigin(env)}${invitePath}#invitacion=${token}`;
    const metadata = storage.transactionSync(() => {
      const current = recheckKey(sql, key.keyId, ['keys:admin'], nowMs);
      consumeInvitationAdminBuckets(sql, current, nowMs);
      maybeTouchLastUsed(sql, current, nowMs);
      const nowIso = new Date(nowMs).toISOString();
      sql.exec(
        'INSERT INTO invitations (id, token_hash, label, key_valid_days, created_by, created_at, expires_at, role) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        invitationId,
        tokenHash,
        input.label,
        input.keyValidDays,
        current.keyId,
        nowIso,
        expiresAt,
        input.role,
      );
      const row = readInvitationById(sql, invitationId);
      if (!row) throw new Error('invitation missing after insert');
      return invitationMetadata(row, nowMs);
    });
    return respondJson({ ...metadata, token, url: inviteUrl }, requestId, 201);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

async function handleListInvitations(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  try {
    const key = await requireApiKey(request, env, sql, nowMs);
    ensureScopes(key, ['keys:admin']);
    const limit = parseLimitValue(url.searchParams.get('limit'), 1, 100, 50);
    let cursor: { createdAt: string; id: string } | null = null;
    if (url.searchParams.has('cursor')) {
      cursor = decodeInvitationCursor(url.searchParams.get('cursor') ?? '');
      if (!cursor) {
        throw httpError(400, 'invalid_cursor', 'Cursor inválido.', undefined, [
          { field: 'cursor', message: 'Cursor opaco inválido.' },
        ]);
      }
    }
    const page = storage.transactionSync(() => {
      const current = recheckKey(sql, key.keyId, ['keys:admin'], nowMs);
      consumeInvitationAdminBuckets(sql, current, nowMs);
      maybeTouchLastUsed(sql, current, nowMs);
      const rows = cursor
        ? allRows(
            sql,
            'SELECT * FROM invitations WHERE (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at ASC, id ASC LIMIT ?',
            cursor.createdAt,
            cursor.createdAt,
            cursor.id,
            limit + 1,
          )
        : allRows(sql, 'SELECT * FROM invitations ORDER BY created_at ASC, id ASC LIMIT ?', limit + 1);
      const hasMore = rows.length > limit;
      const pageRows = rows.slice(0, limit);
      const items = pageRows.map((row) => invitationMetadata(rowToInvitation(row), nowMs));
      let nextCursor: string | null = null;
      if (hasMore && pageRows.length > 0) {
        const last = pageRows[pageRows.length - 1];
        nextCursor = encodeCursor(String(last.created_at), String(last.id));
      }
      return { items, next_cursor: nextCursor };
    });
    return respondJson(page, requestId, 200);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

async function handleRevokeInvitation(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  targetId: string,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  try {
    const key = await requireApiKey(request, env, sql, nowMs);
    ensureScopes(key, ['keys:admin']);
    const metadata = storage.transactionSync(() => {
      const current = recheckKey(sql, key.keyId, ['keys:admin'], nowMs);
      consumeInvitationAdminBuckets(sql, current, nowMs);
      maybeTouchLastUsed(sql, current, nowMs);
      if (!INVITATION_ID_RE.test(targetId)) return null;
      const row = readInvitationById(sql, targetId);
      if (!row) return null;
      if (row.usedAt !== null) {
        throw httpError(409, 'invalid_transition', 'La invitación ya fue usada.');
      }
      if (row.revokedAt === null) {
        const nowIso = new Date(nowMs).toISOString();
        sql.exec(
          'UPDATE invitations SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
          nowIso,
          targetId,
        );
        row.revokedAt = nowIso;
      }
      return invitationMetadata(row, nowMs);
    });
    if (!metadata) return notFound(instance, requestId, 'Invitación inexistente.');
    return respondJson(metadata, requestId, 200);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

async function handleExchangeInvitation(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  ipHash: string,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  try {
    const body = parseJsonBody(bodyText, false);
    const validated = validateInvitationExchangeInput(body);
    if (!validated.ok) {
      return withSecurityHeaders(problemFromInfo(validated.problem, requestId, instance), requestId);
    }
    const token = validated.value;
    const tokenHash = await sha256Base64Url(token);
    const material = generateApiKeyMaterial('prod');
    const keyHash = await hashApiKey(env.API_KEY_PEPPER, material.secret);
    const nowIso = new Date(nowMs).toISOString();
    type ExchangeOutcome =
      | { ok: true; data: Record<string, unknown> }
      | { ok: false };
    const outcome = storage.transactionSync((): ExchangeOutcome => {
      const bucket = consumeBucket(
        sql,
        `exchange:ip:${ipHash}:hour`,
        BUCKET_SPECS.invitationExchange,
        nowMs,
      );
      if (!bucket.allowed) throw rateLimitError(bucket);
      const row = oneRow(sql, 'SELECT * FROM invitations WHERE token_hash = ?', tokenHash);
      if (!row) return { ok: false };
      const invitation = rowToInvitation(row);
      if (invitation.usedAt !== null || invitation.revokedAt !== null) return { ok: false };
      const expiresMs = Date.parse(invitation.expiresAt);
      if (Number.isNaN(expiresMs) || expiresMs <= nowMs) return { ok: false };
      const keyExpiresAt = new Date(nowMs + invitation.keyValidDays * DAY_MS).toISOString();
      const reviewer = invitation.role === 'reviewer';
      const keyTier: Tier = reviewer ? 'trusted' : 'collaborator';
      const keyScopes: Scope[] = reviewer ? ['moderation:read', 'moderation:write'] : ['trees:write'];
      sql.exec(
        'UPDATE invitations SET used_at = ?, key_id = ?, key_expires_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
        nowIso,
        material.keyId,
        keyExpiresAt,
        invitation.id,
      );
      const updated = oneRow(
        sql,
        'SELECT used_at, key_id FROM invitations WHERE id = ?',
        invitation.id,
      );
      if (
        !updated ||
        String(updated.used_at ?? '') !== nowIso ||
        String(updated.key_id ?? '') !== material.keyId
      ) {
        throw new Error('invitation exchange guard failed');
      }
      sql.exec(
        'INSERT INTO api_keys (key_id, key_hash, label, scopes_json, tier, created_by, created_at, expires_at, revoked_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)',
        material.keyId,
        keyHash,
        invitation.label,
        JSON.stringify(keyScopes),
        keyTier,
        `invite:${invitation.id}`,
        nowIso,
        keyExpiresAt,
      );
      return {
        ok: true,
        data: {
          api_key: material.token,
          key_id: material.keyId,
          label: invitation.label,
          tier: keyTier,
          scopes: keyScopes,
          created_at: nowIso,
          expires_at: keyExpiresAt,
        },
      };
    });
    if (!outcome.ok) return notFound(instance, requestId, INVITATION_INVALID_DETAIL);
    return respondJson(outcome.data, requestId, 201);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Admin keys
// ---------------------------------------------------------------------------

interface KeyActor {
  kind: 'key';
  key: ApiKeyRecord;
}
interface BootstrapActor {
  kind: 'bootstrap';
}
type KeyAdminActor = KeyActor | BootstrapActor;

async function resolveKeyAdminActor(
  request: Request,
  env: Env,
  sql: SqlStorage,
  nowMs: number,
  requestId: string,
  instance: string,
  allowBootstrap: boolean,
): Promise<{ ok: true; actor: KeyAdminActor } | { ok: false; response: Response }> {
  const authorization = request.headers.get('Authorization');
  if (authorization === null) {
    const session = await authenticateSession(request, sql, nowMs);
    if (session.status === 'ok') {
      if (!session.key.scopes.includes('keys:admin')) {
        return { ok: false, response: forbidden(requestId, instance, 'Se requiere scope `keys:admin`.') };
      }
      return { ok: true, actor: { kind: 'key', key: session.key } };
    }
    if (session.status === 'invalid') {
      return {
        ok: false,
        response: invalidSessionResponse(request, instance, requestId, 'Sesión inválida o expirada.'),
      };
    }
    return { ok: false, response: unauthorizedWithChallenge(requestId, instance) };
  }
  const token = bearerToken(request);
  if (!token) return { ok: false, response: unauthorizedWithChallenge(requestId, instance) };
  const parsed: ParsedApiKey | null = parseApiKey(token);
  let key: ApiKeyRecord | null = null;
  if (parsed) {
    key = await authenticateToken(token, env, sql, nowMs);
  }
  if (key) {
    if (!key.scopes.includes('keys:admin')) {
      return { ok: false, response: forbidden(requestId, instance, 'Se requiere scope `keys:admin`.') };
    }
    return { ok: true, actor: { kind: 'key', key } };
  }
  const bootstrapSecret =
    (env as Env & { ADMIN_BOOTSTRAP_KEY?: string }).ADMIN_BOOTSTRAP_KEY ?? '';
  if (allowBootstrap && bootstrapSecret !== '' && constantTimeEqualStrings(token, bootstrapSecret)) {
    const count = oneRow(sql, 'SELECT COUNT(*) AS total FROM api_keys');
    if (count && Number(count.total) > 0) {
      return {
        ok: false,
        response: withSecurityHeaders(
          problemResponse(
            403,
            'bootstrap_disabled',
            TITLES.bootstrap_disabled,
            'El bootstrap solo está permitido mientras no existan API keys.',
            instance,
            requestId,
          ),
          requestId,
        ),
      };
    }
    return { ok: true, actor: { kind: 'bootstrap' } };
  }
  return { ok: false, response: unauthorizedWithChallenge(requestId, instance) };
}

async function handleListKeys(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  const resolved = await resolveKeyAdminActor(request, env, sql, nowMs, requestId, instance, false);
  if (!resolved.ok) return resolved.response;
  if (resolved.actor.kind !== 'key') return unauthorizedWithChallenge(requestId, instance);
  const actorKeyId = resolved.actor.key.keyId;

  let includeRevoked = false;
  if (url.searchParams.has('include_revoked')) {
    const raw = url.searchParams.get('include_revoked');
    if (raw === 'true') includeRevoked = true;
    else if (raw !== 'false') {
      return withSecurityHeaders(
        problemFromInfo(
          {
            status: 422,
            code: 'validation_error',
            detail: 'include_revoked inválido.',
            errors: [{ field: 'include_revoked', message: 'Debe ser true o false.' }],
          },
          requestId,
          instance,
        ),
        requestId,
      );
    }
  }

  try {
    const keys = storage.transactionSync(() => {
      const currentKey = readKey(sql, actorKeyId);
      if (!currentKey || !isKeyActive(currentKey, nowMs)) {
        throw new HttpError({
          status: 401,
          code: 'invalid_api_key',
          detail: 'API key ausente o inválida.',
          headers: { 'WWW-Authenticate': 'Bearer' },
        });
      }
      if (!currentKey.scopes.includes('keys:admin')) {
        throw new HttpError({
          status: 403,
          code: 'insufficient_scope',
          detail: 'Se requiere scope `keys:admin`.',
        });
      }
      const bucket = consumeBucket(sql, `admin:${currentKey.keyId}`, BUCKET_SPECS.admin, nowMs);
      if (!bucket.allowed) throw rateLimitError(bucket);
      maybeTouchLastUsed(sql, currentKey, nowMs);
      const rows = includeRevoked
        ? allRows(sql, 'SELECT * FROM api_keys ORDER BY created_at DESC, key_id ASC')
        : allRows(sql, 'SELECT * FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC, key_id ASC');
      return rows.map((row) => keyMetadata(rowToKey(row)));
    });
    return respondJson({ keys }, requestId, 200);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

async function handleCreateKey(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  const resolved = await resolveKeyAdminActor(request, env, sql, nowMs, requestId, instance, true);
  if (!resolved.ok) return resolved.response;
  const actor = resolved.actor;

  if (bodyText.trim() === '') {
    return withSecurityHeaders(
      problemResponse(400, 'invalid_json', TITLES.invalid_json, 'Cuerpo JSON requerido.', instance, requestId),
      requestId,
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return withSecurityHeaders(
      problemResponse(400, 'invalid_json', TITLES.invalid_json, 'JSON inválido.', instance, requestId),
      requestId,
    );
  }

  const validated = validateApiKeyCreateInput(body, nowMs, { bootstrap: actor.kind === 'bootstrap' });
  if (!validated.ok) {
    return withSecurityHeaders(problemFromInfo(validated.problem, requestId, instance), requestId);
  }
  const input = validated.value;

  const material = generateApiKeyMaterial('prod');
  const keyHash = await hashApiKey(env.API_KEY_PEPPER, material.secret);
  const nowIso = new Date(nowMs).toISOString();
  const createdBy = actor.kind === 'key' ? actor.key.keyId : 'bootstrap';

  try {
    const metadata = storage.transactionSync(() => {
      if (actor.kind === 'key') {
        const currentKey = readKey(sql, actor.key.keyId);
        if (!currentKey || !isKeyActive(currentKey, nowMs)) {
          throw new HttpError({
            status: 401,
            code: 'invalid_api_key',
            detail: 'API key ausente o inválida.',
            headers: { 'WWW-Authenticate': 'Bearer' },
          });
        }
        if (!currentKey.scopes.includes('keys:admin')) {
          throw new HttpError({
            status: 403,
            code: 'insufficient_scope',
            detail: 'Se requiere scope `keys:admin`.',
          });
        }
        const adminBucket = consumeBucket(sql, `admin:${currentKey.keyId}`, BUCKET_SPECS.admin, nowMs);
        if (!adminBucket.allowed) throw rateLimitError(adminBucket);
        const createBucket = consumeBucket(
          sql,
          `keys:create:${currentKey.keyId}`,
          BUCKET_SPECS.keyCreate,
          nowMs,
        );
        if (!createBucket.allowed) throw rateLimitError(createBucket);
        maybeTouchLastUsed(sql, currentKey, nowMs);
      } else {
        const count = oneRow(sql, 'SELECT COUNT(*) AS total FROM api_keys');
        if (count && Number(count.total) > 0) {
          throw new HttpError({
            status: 403,
            code: 'bootstrap_disabled',
            detail: 'El bootstrap solo está permitido mientras no existan API keys.',
          });
        }
      }
      sql.exec(
        'INSERT INTO api_keys (key_id, key_hash, label, scopes_json, tier, created_by, created_at, expires_at, revoked_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)',
        material.keyId,
        keyHash,
        input.label,
        JSON.stringify(input.scopes),
        input.tier,
        createdBy,
        nowIso,
        input.expiresAt,
      );
      const record: ApiKeyRecord = {
        keyId: material.keyId,
        keyHash,
        label: input.label,
        scopes: input.scopes,
        tier: input.tier,
        createdBy,
        createdAt: nowIso,
        expiresAt: input.expiresAt,
        revokedAt: null,
        lastUsedAt: null,
      };
      return keyMetadata(record);
    });
    return respondJson({ key: metadata, api_key: material.token }, requestId, 201);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

async function handleRevokeKey(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  targetId: string,
): Promise<Response> {
  const instance = url.pathname;
  const sql = storage.sql;
  const resolved = await resolveKeyAdminActor(request, env, sql, nowMs, requestId, instance, false);
  if (!resolved.ok) return resolved.response;
  if (resolved.actor.kind !== 'key') return unauthorizedWithChallenge(requestId, instance);
  const actorKeyId = resolved.actor.key.keyId;

  try {
    const metadata = storage.transactionSync(() => {
      const currentKey = readKey(sql, actorKeyId);
      if (!currentKey || !isKeyActive(currentKey, nowMs)) {
        throw new HttpError({
          status: 401,
          code: 'invalid_api_key',
          detail: 'API key ausente o inválida.',
          headers: { 'WWW-Authenticate': 'Bearer' },
        });
      }
      if (!currentKey.scopes.includes('keys:admin')) {
        throw new HttpError({
          status: 403,
          code: 'insufficient_scope',
          detail: 'Se requiere scope `keys:admin`.',
        });
      }
      const bucket = consumeBucket(sql, `admin:${currentKey.keyId}`, BUCKET_SPECS.admin, nowMs);
      if (!bucket.allowed) throw rateLimitError(bucket);
      maybeTouchLastUsed(sql, currentKey, nowMs);
      if (!/^[0-9a-f]{16}$/.test(targetId)) return null;
      const target = readKey(sql, targetId);
      if (!target) return null;
      if (target.revokedAt === null) {
        const nowIso = new Date(nowMs).toISOString();
        sql.exec('UPDATE api_keys SET revoked_at = ? WHERE key_id = ? AND revoked_at IS NULL', nowIso, targetId);
        target.revokedAt = nowIso;
      }
      sql.exec('DELETE FROM sessions WHERE key_id = ?', targetId);
      return keyMetadata(target);
    });
    if (!metadata) return notFound(instance, requestId, 'Clave inexistente.');
    return respondJson(metadata, requestId, 200);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Admin: shared helpers
// ---------------------------------------------------------------------------

function httpError(
  status: number,
  code: string,
  detail: string,
  headers?: Record<string, string>,
  errors?: ProblemInfo['errors'],
): HttpError {
  return new HttpError({ status, code, detail, headers, errors });
}

function validationHttpError(detail: string, errors: ProblemInfo['errors']): HttpError {
  return httpError(422, 'validation_error', detail, undefined, errors);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointCount(value: string): number {
  return [...value].length;
}

function parseJsonBody(bodyText: string, allowEmpty: boolean): unknown {
  if (bodyText.trim() === '') {
    if (allowEmpty) return undefined;
    throw httpError(400, 'invalid_json', 'Cuerpo JSON requerido.');
  }
  try {
    return JSON.parse(bodyText) as unknown;
  } catch {
    throw httpError(400, 'invalid_json', 'JSON inválido.');
  }
}

async function requireApiKey(
  request: Request,
  env: Env,
  sql: SqlStorage,
  nowMs: number,
): Promise<ApiKeyRecord> {
  const unauthorizedHeaders = { 'WWW-Authenticate': 'Bearer' };
  const authorization = request.headers.get('Authorization');
  if (authorization !== null) {
    const token = bearerToken(request);
    if (!token) throw httpError(401, 'invalid_api_key', 'Credenciales ausentes o inválidas.', unauthorizedHeaders);
    const key = await authenticateToken(token, env, sql, nowMs);
    if (!key) throw httpError(401, 'invalid_api_key', 'Credenciales ausentes o inválidas.', unauthorizedHeaders);
    return key;
  }
  const session = await authenticateSession(request, sql, nowMs);
  if (session.status === 'ok') return session.key;
  if (session.status === 'invalid') {
    throw httpError(401, 'invalid_session', 'Sesión inválida o expirada.');
  }
  throw httpError(401, 'invalid_api_key', 'Credenciales ausentes o inválidas.', unauthorizedHeaders);
}

function ensureScopes(key: ApiKeyRecord, scopes: Scope[]): void {
  for (const scope of scopes) {
    if (!key.scopes.includes(scope)) {
      throw httpError(403, 'insufficient_scope', `Se requiere scope \`${scope}\`.`);
    }
  }
}

function recheckKey(sql: SqlStorage, keyId: string, scopes: Scope[], nowMs: number): ApiKeyRecord {
  const current = readKey(sql, keyId);
  if (!current || !isKeyActive(current, nowMs)) {
    throw httpError(401, 'invalid_api_key', 'Credenciales ausentes o inválidas.', {
      'WWW-Authenticate': 'Bearer',
    });
  }
  ensureScopes(current, scopes);
  return current;
}

function consumeAdminBuckets(
  sql: SqlStorage,
  key: ApiKeyRecord,
  nowMs: number,
  options: { exportAction?: boolean } = {},
): void {
  const admin = consumeBucket(sql, `admin:${key.keyId}`, BUCKET_SPECS.admin, nowMs);
  if (!admin.allowed) throw rateLimitError(admin);
  if (options.exportAction) {
    const action = consumeBucket(
      sql,
      `export:action:${key.keyId}`,
      BUCKET_SPECS.exportAction,
      nowMs,
    );
    if (!action.allowed) throw rateLimitError(action);
  }
}

function parseLimitValue(
  raw: unknown,
  min: number,
  max: number,
  defaultValue: number,
  field = 'limit',
): number {
  if (raw === null || raw === undefined) return defaultValue;
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < min || raw > max) {
      throw validationHttpError(`${field} inválido.`, [
        { field, message: `Debe ser un entero entre ${min} y ${max}.` },
      ]);
    }
    return raw;
  }
  if (typeof raw === 'string') {
    if (!/^\d{1,5}$/.test(raw)) {
      throw validationHttpError(`${field} inválido.`, [
        { field, message: `Debe ser un entero entre ${min} y ${max}.` },
      ]);
    }
    const value = Number(raw);
    if (value < min || value > max) {
      throw validationHttpError(`${field} inválido.`, [
        { field, message: `Debe ser un entero entre ${min} y ${max}.` },
      ]);
    }
    return value;
  }
  throw validationHttpError(`${field} inválido.`, [
    { field, message: `Debe ser un entero entre ${min} y ${max}.` },
  ]);
}

function decodeSubmissionCursor(value: string): { createdAt: string; id: string } | null {
  const bytes = fromBase64Url(value);
  if (!bytes || bytes.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [createdAt, id] = parsed;
    if (typeof createdAt !== 'string' || typeof id !== 'string') return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt)) return null;
    if (Number.isNaN(Date.parse(createdAt))) return null;
    if (!/^sub_[A-Za-z0-9]{26}$/.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

const SUBMISSION_STATUSES = ['pending', 'approved', 'rejected', 'duplicate', 'withdrawn'] as const;
type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

function summaryView(row: SubmissionRow): Record<string, unknown> {
  const payload = parsePayload(row);
  const commonName = typeof payload?.cn === 'string' && payload.cn !== '' ? payload.cn : null;
  const barrio = typeof payload?.barrio === 'string' && payload.barrio !== '' ? payload.barrio : null;
  return {
    id: row.id,
    status: row.status,
    species: row.species,
    common_name: commonName,
    barrio,
    lat: row.lat,
    lon: row.lon,
    cell: row.cell,
    created_at: row.created_at,
    updated_at: row.updated_at,
    reviewed_at: row.reviewed_at,
    review_reason: row.review_reason,
    review_note: row.review_note,
    duplicate_of: row.duplicate_of,
    created_by_key: row.created_by_key,
  };
}

function parsePayload(row: SubmissionRow): Record<string, unknown> | null {
  if (row.payload_json === null) return null;
  try {
    const parsed: unknown = JSON.parse(row.payload_json);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function detailView(row: SubmissionRow, contact?: { name?: string; email?: string }): Record<string, unknown> {
  const view = summaryView(row);
  view.payload = parsePayload(row);
  view.notes = row.notes;
  view.reviewer = row.reviewer;
  view.license_id = row.license_id;
  view.license_consent_at = row.license_consent_at;
  view.compacted_at = row.compacted_at;
  if (contact !== undefined) view.contact = contact;
  return view;
}

// ---------------------------------------------------------------------------
// Admin: moderation
// ---------------------------------------------------------------------------

async function handleAdminListSubmissions(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['moderation:read']);

  const statusParam = url.searchParams.get('status');
  let status: SubmissionStatus | null = null;
  if (statusParam !== null && statusParam !== '') {
    if (!(SUBMISSION_STATUSES as readonly string[]).includes(statusParam)) {
      throw validationHttpError('status inválido.', [
        { field: 'status', message: `Debe ser uno de: ${SUBMISSION_STATUSES.join(', ')}.` },
      ]);
    }
    status = statusParam as SubmissionStatus;
  }
  const limit = parseLimitValue(url.searchParams.get('limit'), 1, 100, 50);
  let cursor: { createdAt: string; id: string } | null = null;
  if (url.searchParams.has('cursor')) {
    cursor = decodeSubmissionCursor(url.searchParams.get('cursor') ?? '');
    if (!cursor) {
      throw httpError(400, 'invalid_cursor', 'Cursor inválido.', undefined, [
        { field: 'cursor', message: 'Cursor opaco inválido.' },
      ]);
    }
  }

  const result = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['moderation:read'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    const rows = cursor
      ? allRows(
          sql,
          'SELECT * FROM submissions WHERE (? IS NULL OR status = ?) AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at ASC, id ASC LIMIT ?',
          status,
          status,
          cursor.createdAt,
          cursor.createdAt,
          cursor.id,
          limit + 1,
        )
      : allRows(
          sql,
          'SELECT * FROM submissions WHERE (? IS NULL OR status = ?) ORDER BY created_at ASC, id ASC LIMIT ?',
          status,
          status,
          limit + 1,
        );
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit).map(rowToSubmission);
    let nextCursor: string | null = null;
    if (hasMore && pageRows.length > 0) {
      const last = pageRows[pageRows.length - 1];
      nextCursor = encodeCursor(last.created_at, last.id);
    }
    return { items: pageRows.map(summaryView), next_cursor: nextCursor };
  });
  return respondJson(result, requestId, 200);
}

async function handleAdminGetSubmission(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  id: string,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['moderation:read']);

  let includeContact = false;
  if (url.searchParams.has('include_contact')) {
    const raw = url.searchParams.get('include_contact');
    if (raw === 'true') includeContact = true;
    else if (raw !== 'false') {
      throw validationHttpError('include_contact inválido.', [
        { field: 'include_contact', message: 'Debe ser true o false.' },
      ]);
    }
  }
  if (includeContact) ensureScopes(key, ['submissions:contact']);

  const row = storage.transactionSync(() => {
    const current = recheckKey(
      sql,
      key.keyId,
      includeContact ? ['moderation:read', 'submissions:contact'] : ['moderation:read'],
      nowMs,
    );
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    if (!submissionIdLooksValid(id)) return null;
    return readSubmission(sql, id);
  });
  if (!row) throw httpError(404, 'not_found', 'Alta inexistente.');

  let contact: { name?: string; email?: string } | undefined;
  if (includeContact && row.contact_enc !== null) {
    contact = await decryptStoredContact(env, row.id, row.contact_enc);
    const nowIso = new Date(nowMs).toISOString();
    storage.transactionSync(() => {
      const current = recheckKey(sql, key.keyId, ['moderation:read', 'submissions:contact'], nowMs);
      sql.exec(
        "INSERT INTO submission_events (submission_id, event, actor, at, data_json) VALUES (?, 'contact_viewed', ?, ?, ?)",
        row.id,
        current.keyId,
        nowIso,
        canonicalJson({ contact_key_id: row.contact_key_id ?? 'v1' }),
      );
    });
  } else if (includeContact) {
    contact = {};
  }
  return respondJson(detailView(row, contact), requestId, 200);
}

function parseAdminNote(raw: unknown, field = 'note'): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || codePointCount(raw) > 1000) {
    throw validationHttpError('note inválido.', [
      { field, message: 'Debe ser texto de máximo 1000 caracteres.' },
    ]);
  }
  return raw;
}

const PATCH_ALLOWED_FIELDS = new Set([
  'lat',
  'lon',
  'species',
  'form',
  'common_name',
  'family',
  'height_m',
  'dbh_cm',
  'trunk_count',
  'estado',
  'riesgo',
  'empl',
  'barrio',
  'observation_source',
  'observed_at',
]);

function buildMergedSubmissionInput(
  row: SubmissionRow,
  patch: Record<string, unknown> | null,
): Record<string, unknown> {
  const current = parsePayload(row) ?? {};
  const merged: Record<string, unknown> = {
    lat: current.lat,
    lon: current.lon,
    species: current.sp,
    form: current.form,
    license_consent: true,
  };
  if (current.h !== null && current.h !== undefined) merged.height_m = current.h;
  if (current.dbh !== null && current.dbh !== undefined) merged.dbh_cm = current.dbh;
  if (current.trunk !== null && current.trunk !== undefined) merged.trunk_count = current.trunk;
  if (typeof current.sp === 'string' && current.sp !== 'Sin identificar') {
    const entry = findSpecies(current.sp);
    if (entry) {
      if (typeof current.cn === 'string' && current.cn !== entry.common) merged.common_name = current.cn;
      if (typeof current.family === 'string' && current.family !== entry.family) merged.family = current.family;
    }
  }
  if (typeof current.estado === 'string' && current.estado !== 'Sin dato') merged.estado = current.estado;
  if (typeof current.riesgo === 'string' && current.riesgo !== 'sin_dato') merged.riesgo = current.riesgo;
  if (typeof current.empl === 'string' && current.empl !== 'Sin dato') merged.empl = current.empl;
  if (typeof current.barrio === 'string' && current.barrio !== 'Sin barrio') merged.barrio = current.barrio;
  if (typeof current.observation_source === 'string') merged.observation_source = current.observation_source;
  if (typeof current.observed_at === 'string') merged.observed_at = current.observed_at;

  if (patch) {
    const speciesChanged = Object.prototype.hasOwnProperty.call(patch, 'species');
    if (speciesChanged) {
      delete merged.common_name;
      delete merged.family;
      delete merged.form;
    }
    for (const [name, value] of Object.entries(patch)) merged[name] = value;
    if (speciesChanged && merged.form === undefined) {
      const rawSpecies = merged.species;
      const entry =
        typeof rawSpecies === 'string' && rawSpecies !== 'Sin identificar'
          ? findSpecies(rawSpecies)
          : null;
      if (entry) merged.form = entry.form;
      else if (typeof current.form === 'string') merged.form = current.form;
      else merged.form = 'Tree';
    }
  }
  return merged;
}

async function handleAdminApproveSubmission(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  id: string,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['moderation:write']);

  const body = parseJsonBody(bodyText, true);
  let patch: Record<string, unknown> | null = null;
  let note: string | null = null;
  if (body !== undefined) {
    if (!isPlainRecord(body)) {
      throw validationHttpError('Cuerpo inválido.', [{ field: 'body', message: 'Debe ser un objeto JSON.' }]);
    }
    for (const field of Object.keys(body)) {
      if (field !== 'patch' && field !== 'note') {
        throw validationHttpError('Campo desconocido.', [{ field, message: 'Campo desconocido.' }]);
      }
    }
    if (body.note !== undefined) note = parseAdminNote(body.note);
    if (body.patch !== undefined) {
      if (!isPlainRecord(body.patch)) {
        throw validationHttpError('patch inválido.', [{ field: 'patch', message: 'Debe ser un objeto.' }]);
      }
      for (const field of Object.keys(body.patch)) {
        if (!PATCH_ALLOWED_FIELDS.has(field)) {
          throw validationHttpError('Campo no permitido en patch.', [
            { field: `patch.${field}`, message: 'Campo no permitido en patch.' },
          ]);
        }
      }
      patch = body.patch;
    }
  }

  if (!submissionIdLooksValid(id)) throw httpError(404, 'not_found', 'Alta inexistente.');
  const existing = readSubmission(sql, id);
  if (!existing) throw httpError(404, 'not_found', 'Alta inexistente.');
  if (existing.status !== 'pending') {
    throw httpError(409, 'invalid_transition', 'Solo se puede aprobar un alta en estado `pending`.');
  }
  if (existing.payload_json === null) {
    throw httpError(409, 'invalid_transition', 'El alta no tiene payload para aprobar.');
  }

  const merged = buildMergedSubmissionInput(existing, patch);
  const validated = validateSubmission(merged, nowMs);
  if (!validated.ok) {
    throw httpError(validated.problem.status, validated.problem.code, validated.problem.detail, undefined, validated.problem.errors);
  }
  const finalValue = validated.value;
  const finalPayloadJson = canonicalJson(finalValue.payload);

  const updated = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['moderation:write'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    const row = readSubmission(sql, id);
    if (!row) return null;
    if (row.status !== 'pending') {
      throw httpError(409, 'invalid_transition', 'Solo se puede aprobar un alta en estado `pending`.');
    }
    const nowIso = new Date(nowMs).toISOString();
    sql.exec(
      "UPDATE submissions SET payload_json = ?, lat = ?, lon = ?, cell = ?, species = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
      finalPayloadJson,
      finalValue.lat,
      finalValue.lon,
      finalValue.cell,
      finalValue.species,
      nowIso,
      id,
    );
    const fresh = readSubmission(sql, id);
    if (!fresh) return null;
    approveSubmissionTx(sql, fresh, current.keyId, nowMs, note);
    const approved = readSubmission(sql, id);
    if (!approved) return null;
    if (note !== null && approved.review_note === null) approved.review_note = note;
    return approved;
  });
  if (!updated) throw httpError(404, 'not_found', 'Alta inexistente.');
  return respondJson(detailView(updated), requestId, 200);
}

async function handleAdminRejectSubmission(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  id: string,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['moderation:write']);
  const body = parseJsonBody(bodyText, false);
  if (!isPlainRecord(body)) {
    throw validationHttpError('Cuerpo inválido.', [{ field: 'body', message: 'Debe ser un objeto JSON.' }]);
  }
  for (const field of Object.keys(body)) {
    if (field !== 'reason' && field !== 'note') {
      throw validationHttpError('Campo desconocido.', [{ field, message: 'Campo desconocido.' }]);
    }
  }
  const reasons = ['incomplete', 'duplicate', 'off_topic', 'invalid', 'other'];
  if (typeof body.reason !== 'string' || !reasons.includes(body.reason)) {
    throw validationHttpError('reason inválido.', [
      { field: 'reason', message: `Debe ser uno de: ${reasons.join(', ')}.` },
    ]);
  }
  const note = parseAdminNote(body.note);

  if (!submissionIdLooksValid(id)) throw httpError(404, 'not_found', 'Alta inexistente.');
  const updated = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['moderation:write'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    const row = readSubmission(sql, id);
    if (!row) return null;
    if (row.status !== 'pending') {
      throw httpError(409, 'invalid_transition', 'Solo se puede rechazar un alta en estado `pending`.');
    }
    const nowIso = new Date(nowMs).toISOString();
    sql.exec(
      "UPDATE submissions SET status = 'rejected', updated_at = ?, reviewed_at = ?, reviewer = ?, review_reason = ?, review_note = COALESCE(?, review_note) WHERE id = ? AND status = 'pending'",
      nowIso,
      nowIso,
      current.keyId,
      body.reason,
      note,
      id,
    );
    sql.exec(
      "INSERT INTO submission_events (submission_id, event, actor, at, data_json) VALUES (?, 'rejected', ?, ?, ?)",
      id,
      current.keyId,
      nowIso,
      canonicalJson(note ? { reason: body.reason, note } : { reason: body.reason }),
    );
    const fresh = readSubmission(sql, id);
    return fresh;
  });
  if (!updated) throw httpError(404, 'not_found', 'Alta inexistente.');
  return respondJson(detailView(updated), requestId, 200);
}

async function handleAdminDuplicateSubmission(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  id: string,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['moderation:write']);
  const body = parseJsonBody(bodyText, false);
  if (!isPlainRecord(body)) {
    throw validationHttpError('Cuerpo inválido.', [{ field: 'body', message: 'Debe ser un objeto JSON.' }]);
  }
  for (const field of Object.keys(body)) {
    if (field !== 'duplicate_of' && field !== 'note') {
      throw validationHttpError('Campo desconocido.', [{ field, message: 'Campo desconocido.' }]);
    }
  }
  if (
    typeof body.duplicate_of !== 'string' ||
    !/^(?:AP-\d{8}-\d{6}|BAQ-[A-Za-z0-9-]+|BV-[A-Za-z0-9-]+)$/.test(body.duplicate_of)
  ) {
    throw validationHttpError('duplicate_of inválido.', [
      { field: 'duplicate_of', message: 'Debe ser un ID AP-YYYYMMDD-NNNNNN, BAQ-* o BV-*.' },
    ]);
  }
  const note = parseAdminNote(body.note);

  if (!submissionIdLooksValid(id)) throw httpError(404, 'not_found', 'Alta inexistente.');
  const updated = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['moderation:write'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    const row = readSubmission(sql, id);
    if (!row) return null;
    if (row.status !== 'pending') {
      throw httpError(409, 'invalid_transition', 'Solo se puede marcar duplicado un alta en estado `pending`.');
    }
    const nowIso = new Date(nowMs).toISOString();
    sql.exec(
      "UPDATE submissions SET status = 'duplicate', updated_at = ?, reviewed_at = ?, reviewer = ?, duplicate_of = ?, review_reason = 'duplicate', review_note = COALESCE(?, review_note) WHERE id = ? AND status = 'pending'",
      nowIso,
      nowIso,
      current.keyId,
      body.duplicate_of,
      note,
      id,
    );
    sql.exec(
      "INSERT INTO submission_events (submission_id, event, actor, at, data_json) VALUES (?, 'duplicate', ?, ?, ?)",
      id,
      current.keyId,
      nowIso,
      canonicalJson(
        note ? { duplicate_of: body.duplicate_of, note } : { duplicate_of: body.duplicate_of },
      ),
    );
    const fresh = readSubmission(sql, id);
    return fresh;
  });
  if (!updated) throw httpError(404, 'not_found', 'Alta inexistente.');
  return respondJson(detailView(updated), requestId, 200);
}

async function handleAdminEvents(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  submissionId: string,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['moderation:read']);
  const events = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['moderation:read'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    if (!submissionIdLooksValid(submissionId)) return null;
    const submission = oneRow(sql, 'SELECT id FROM submissions WHERE id = ?', submissionId);
    if (!submission) return null;
    const rows = allRows(
      sql,
      'SELECT id, submission_id, event, actor, at, data_json FROM submission_events WHERE submission_id = ? ORDER BY id ASC',
      submissionId,
    );
    return rows.map((row) => ({
      id: Number(row.id),
      submission_id: String(row.submission_id),
      event: String(row.event),
      actor: String(row.actor),
      at: String(row.at),
      data: row.data_json === null ? null : JSON.parse(String(row.data_json)),
    }));
  });
  if (!events) throw httpError(404, 'not_found', 'Alta inexistente.');
  return respondJson({ submission_id: submissionId, events }, requestId, 200);
}

// ---------------------------------------------------------------------------
// Admin: exports
// ---------------------------------------------------------------------------

interface ExportRow {
  id: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  tree_count: number;
  checksum: string;
  snapshot_version: string | null;
}

function rowToExport(row: DbRow): ExportRow {
  return {
    id: String(row.id),
    status: String(row.status),
    created_at: String(row.created_at),
    completed_at: row.completed_at === null ? null : String(row.completed_at),
    tree_count: Number(row.tree_count),
    checksum: String(row.checksum),
    snapshot_version: row.snapshot_version === null ? null : String(row.snapshot_version),
  };
}

function readExport(sql: SqlStorage, id: string): ExportRow | null {
  const row = oneRow(sql, 'SELECT * FROM exports WHERE id = ?', id);
  return row ? rowToExport(row) : null;
}

function exportBatchView(row: ExportRow): Record<string, unknown> {
  return {
    id: row.id,
    status: row.status,
    created_at: row.created_at,
    completed_at: row.completed_at,
    tree_count: row.tree_count,
    checksum: row.checksum,
    snapshot_version: row.snapshot_version,
  };
}

interface ExportItemRow {
  addition_id: string;
  payload_json: string;
}

function buildExportNdjson(
  batchId: string,
  createdAt: string,
  items: ExportItemRow[],
): string {
  let out = `{"type":"export_batch","batch_id":${JSON.stringify(batchId)},"created_at":${JSON.stringify(createdAt)},"tree_count":${items.length}}\n`;
  for (const item of items) {
    out += `{"type":"addition","tree":${item.payload_json}}\n`;
  }
  return out;
}

function exportItemsForBatch(sql: SqlStorage, batchId: string): ExportItemRow[] {
  const rows = allRows(
    sql,
    'SELECT a.id AS addition_id, a.payload_json AS payload_json FROM export_items ei JOIN additions a ON a.id = ei.addition_id WHERE ei.export_id = ? ORDER BY ei.position ASC',
    batchId,
  );
  return rows.map((row) => ({
    addition_id: String(row.addition_id),
    payload_json: String(row.payload_json),
  }));
}

function eligibleAdditions(sql: SqlStorage, limit: number): ExportItemRow[] {
  const rows = allRows(
    sql,
    'SELECT a.id AS addition_id, a.payload_json AS payload_json FROM additions a WHERE a.export_batch IS NULL AND NOT EXISTS (SELECT 1 FROM export_items ei WHERE ei.addition_id = a.id) ORDER BY a.created_at ASC, a.id ASC LIMIT ?',
    limit,
  );
  return rows.map((row) => ({
    addition_id: String(row.addition_id),
    payload_json: String(row.payload_json),
  }));
}

function sameExportItems(a: ExportItemRow[], b: ExportItemRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index].addition_id !== b[index].addition_id || a[index].payload_json !== b[index].payload_json) {
      return false;
    }
  }
  return true;
}

async function handleOpenExport(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['export:write']);

  let bodyLimit: unknown;
  const body = parseJsonBody(bodyText, true);
  if (body !== undefined) {
    if (!isPlainRecord(body)) {
      throw validationHttpError('Cuerpo inválido.', [{ field: 'body', message: 'Debe ser un objeto JSON.' }]);
    }
    for (const field of Object.keys(body)) {
      if (field !== 'limit') {
        throw validationHttpError('Campo desconocido.', [{ field, message: 'Campo desconocido.' }]);
      }
    }
    bodyLimit = body.limit;
  }
  const queryLimit = url.searchParams.get('limit');
  const rawLimit = bodyLimit !== undefined ? bodyLimit : queryLimit;
  const limit = parseLimitValue(rawLimit, 1, 1000, 1000);

  const batchId = `exp_${ulid(nowMs)}`;
  const nowIso = new Date(nowMs).toISOString();

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidate = eligibleAdditions(sql, limit);
    if (candidate.length === 0) {
      // Still enforce auth/buckets/open-batch ordering in a transaction.
      storage.transactionSync(() => {
        const current = recheckKey(sql, key.keyId, ['export:write'], nowMs);
        consumeAdminBuckets(sql, current, nowMs, { exportAction: true });
        maybeTouchLastUsed(sql, current, nowMs);
        if (oneRow(sql, "SELECT id FROM exports WHERE status = 'open' LIMIT 1")) {
          throw httpError(409, 'export_open', 'Ya existe un lote de exportación abierto.');
        }
        throw httpError(409, 'no_additions', 'No hay additions aprobadas sin exportar.');
      });
      throw httpError(409, 'no_additions', 'No hay additions aprobadas sin exportar.');
    }
    const text = buildExportNdjson(batchId, nowIso, candidate);
    const checksum = `sha256:${await sha256Hex(text)}`;
    type CommitResult =
      | { kind: 'ok'; batch: ExportRow }
      | { kind: 'retry' };
    const committed = storage.transactionSync((): CommitResult => {
      const current = recheckKey(sql, key.keyId, ['export:write'], nowMs);
      consumeAdminBuckets(sql, current, nowMs, { exportAction: true });
      maybeTouchLastUsed(sql, current, nowMs);
      if (oneRow(sql, "SELECT id FROM exports WHERE status = 'open' LIMIT 1")) {
        throw httpError(409, 'export_open', 'Ya existe un lote de exportación abierto.');
      }
      const fresh = eligibleAdditions(sql, limit);
      if (fresh.length === 0) {
        throw httpError(409, 'no_additions', 'No hay additions aprobadas sin exportar.');
      }
      if (!sameExportItems(candidate, fresh)) return { kind: 'retry' };
      sql.exec(
        "INSERT INTO exports (id, status, created_at, completed_at, tree_count, checksum, snapshot_version) VALUES (?, 'open', ?, NULL, ?, ?, NULL)",
        batchId,
        nowIso,
        fresh.length,
        checksum,
      );
      fresh.forEach((item, index) => {
        sql.exec(
          'INSERT INTO export_items (addition_id, export_id, position) VALUES (?, ?, ?)',
          item.addition_id,
          batchId,
          index,
        );
      });
      const batch: ExportRow = {
        id: batchId,
        status: 'open',
        created_at: nowIso,
        completed_at: null,
        tree_count: fresh.length,
        checksum,
        snapshot_version: null,
      };
      return { kind: 'ok', batch };
    });
    if (committed.kind === 'ok') {
      return respondJson(exportBatchView(committed.batch), requestId, 201);
    }
  }
  throw httpError(409, 'invalid_transition', 'No se pudo reservar el lote; reintenta.');
}

async function handleGetExportNdjson(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['export:read']);
  if (!url.searchParams.has('batch') || (url.searchParams.get('batch') ?? '') === '') {
    throw httpError(400, 'validation_error', 'batch es obligatorio.', undefined, [
      { field: 'batch', message: 'Debe indicar el ID del lote.' },
    ]);
  }
  const batchId = url.searchParams.get('batch') ?? '';
  const result = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['export:read'], nowMs);
    consumeAdminBuckets(sql, current, nowMs, { exportAction: true });
    maybeTouchLastUsed(sql, current, nowMs);
    const batch = readExport(sql, batchId);
    if (!batch) return null;
    if (batch.status === 'abandoned') {
      throw httpError(409, 'invalid_transition', 'El lote fue abandonado y no se puede exportar.');
    }
    const items = exportItemsForBatch(sql, batchId);
    return { batch, items };
  });
  if (!result) throw httpError(404, 'not_found', 'Lote inexistente.');
  const text = buildExportNdjson(result.batch.id, result.batch.created_at, result.items);
  const checksum = `sha256:${await sha256Hex(text)}`;
  if (checksum !== result.batch.checksum) {
    throw httpError(500, 'internal_error', 'El checksum del lote no coincide con el NDJSON regenerado.');
  }
  const response = new Response(text, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="export_${result.batch.id}.ndjson"`,
      'Cache-Control': 'no-store',
    },
  });
  return withSecurityHeaders(response, requestId);
}

async function handleCompleteExport(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  batchId: string,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['export:write']);
  const body = parseJsonBody(bodyText, false);
  if (!isPlainRecord(body)) {
    throw validationHttpError('Cuerpo inválido.', [{ field: 'body', message: 'Debe ser un objeto JSON.' }]);
  }
  const errors: NonNullable<ProblemInfo['errors']> = [];
  for (const field of Object.keys(body)) {
    if (field !== 'checksum' && field !== 'snapshot_version') {
      errors.push({ field, message: 'Campo desconocido.' });
    }
  }
  if (typeof body.checksum !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(body.checksum)) {
    errors.push({ field: 'checksum', message: 'Debe ser `sha256:<64 hex>`. ' });
  }
  if (
    typeof body.snapshot_version !== 'string' ||
    body.snapshot_version.trim() === '' ||
    body.snapshot_version.length > 64
  ) {
    errors.push({ field: 'snapshot_version', message: 'Debe ser texto no vacío de hasta 64 caracteres.' });
  }
  if (errors.length > 0) throw validationHttpError('Cuerpo inválido.', errors);
  const checksum = body.checksum as string;
  const snapshotVersion = body.snapshot_version as string;

  const result = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['export:write'], nowMs);
    consumeAdminBuckets(sql, current, nowMs, { exportAction: true });
    maybeTouchLastUsed(sql, current, nowMs);
    const batch = readExport(sql, batchId);
    if (!batch) return { kind: 'missing' as const };
    if (batch.status === 'abandoned') {
      throw httpError(409, 'invalid_transition', 'El lote fue abandonado.');
    }
    if (batch.status === 'completed') {
      if (batch.checksum === checksum && batch.snapshot_version === snapshotVersion) {
        return { kind: 'ok' as const, batch };
      }
      if (batch.checksum !== checksum) {
        throw httpError(409, 'checksum_mismatch', 'El checksum no coincide con el lote.');
      }
      throw httpError(409, 'invalid_transition', 'El lote ya se completó con otra snapshot_version.');
    }
    if (batch.checksum !== checksum) {
      throw httpError(409, 'checksum_mismatch', 'El checksum no coincide con el lote.');
    }
    const nowIso = new Date(nowMs).toISOString();
    sql.exec(
      "UPDATE exports SET status = 'completed', completed_at = ?, snapshot_version = ? WHERE id = ? AND status = 'open'",
      nowIso,
      snapshotVersion,
      batchId,
    );
    sql.exec(
      'UPDATE additions SET export_batch = ? WHERE id IN (SELECT addition_id FROM export_items WHERE export_id = ?) AND export_batch IS NULL',
      batchId,
      batchId,
    );
    sql.exec(
      "INSERT INTO submission_events (submission_id, event, actor, at, data_json) SELECT a.submission_id, 'exported', ?, ?, ? FROM additions a JOIN export_items ei ON ei.addition_id = a.id WHERE ei.export_id = ?",
      current.keyId,
      nowIso,
      canonicalJson({ batch_id: batchId, snapshot_version: snapshotVersion }),
      batchId,
    );
    const updated = readExport(sql, batchId);
    return { kind: 'ok' as const, batch: updated ?? batch };
  });
  if (result.kind === 'missing') throw httpError(404, 'not_found', 'Lote inexistente.');
  return respondJson(exportBatchView(result.batch), requestId, 200);
}

async function handleAbandonExport(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
  batchId: string,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['export:write']);
  const result = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['export:write'], nowMs);
    consumeAdminBuckets(sql, current, nowMs, { exportAction: true });
    maybeTouchLastUsed(sql, current, nowMs);
    const batch = readExport(sql, batchId);
    if (!batch) return null;
    if (batch.status !== 'open') {
      throw httpError(409, 'invalid_transition', 'Solo se puede abandonar un lote abierto.');
    }
    sql.exec("UPDATE exports SET status = 'abandoned' WHERE id = ? AND status = 'open'", batchId);
    sql.exec('DELETE FROM export_items WHERE export_id = ?', batchId);
    return { ...batch, status: 'abandoned' };
  });
  if (!result) throw httpError(404, 'not_found', 'Lote inexistente.');
  return respondJson(exportBatchView(result), requestId, 200);
}

// ---------------------------------------------------------------------------
// Admin: overview and exports list
// ---------------------------------------------------------------------------

function countScalar(sql: SqlStorage, query: string, ...bindings: SqlStorageValue[]): number {
  return Number(oneRow(sql, query, ...bindings)?.c ?? 0);
}

async function handleOverview(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['keys:admin']);
  const nowIso = new Date(nowMs).toISOString();
  const day = utcDay(nowMs);
  const overview = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['keys:admin'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    const submissions = {
      pending: 0,
      approved: 0,
      rejected: 0,
      duplicate: 0,
      withdrawn: 0,
      total: 0,
    };
    for (const row of allRows(sql, 'SELECT status, COUNT(*) AS c FROM submissions GROUP BY status')) {
      const count = Number(row.c ?? 0);
      const status = String(row.status);
      if (status === 'pending') submissions.pending = count;
      else if (status === 'approved') submissions.approved = count;
      else if (status === 'rejected') submissions.rejected = count;
      else if (status === 'duplicate') submissions.duplicate = count;
      else if (status === 'withdrawn') submissions.withdrawn = count;
      submissions.total += count;
    }
    const additions = {
      unexported: countScalar(sql, 'SELECT COUNT(*) AS c FROM additions WHERE export_batch IS NULL'),
      total: countScalar(sql, 'SELECT COUNT(*) AS c FROM additions'),
    };
    const keys = {
      active: countScalar(
        sql,
        "SELECT COUNT(*) AS c FROM api_keys WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
        nowIso,
      ),
      revoked: countScalar(sql, 'SELECT COUNT(*) AS c FROM api_keys WHERE revoked_at IS NOT NULL'),
      total: countScalar(sql, 'SELECT COUNT(*) AS c FROM api_keys'),
    };
    const invitations = {
      pending: countScalar(
        sql,
        'SELECT COUNT(*) AS c FROM invitations WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?',
        nowIso,
      ),
      used: countScalar(sql, 'SELECT COUNT(*) AS c FROM invitations WHERE used_at IS NOT NULL'),
      revoked: countScalar(
        sql,
        'SELECT COUNT(*) AS c FROM invitations WHERE used_at IS NULL AND revoked_at IS NOT NULL',
      ),
      expired: countScalar(
        sql,
        'SELECT COUNT(*) AS c FROM invitations WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at <= ?',
        nowIso,
      ),
      total: countScalar(sql, 'SELECT COUNT(*) AS c FROM invitations'),
    };
    const exports = {
      open: countScalar(sql, "SELECT COUNT(*) AS c FROM exports WHERE status = 'open'"),
      completed: countScalar(sql, "SELECT COUNT(*) AS c FROM exports WHERE status = 'completed'"),
      abandoned: countScalar(sql, "SELECT COUNT(*) AS c FROM exports WHERE status = 'abandoned'"),
      total: countScalar(sql, 'SELECT COUNT(*) AS c FROM exports'),
    };
    const dailyCounter = oneRow(
      sql,
      'SELECT value FROM daily_counters WHERE counter_key = ?',
      `submissions:global:${day}`,
    );
    const daily = {
      date: day,
      submissions_used: dailyCounter ? Number(dailyCounter.value) : 0,
      limit: DAILY_CAP,
    };
    return { submissions, additions, keys, invitations, exports, daily };
  });
  return respondJson(overview, requestId, 200);
}

function decodeExportCursor(value: string): { createdAt: string; id: string } | null {
  const bytes = fromBase64Url(value);
  if (!bytes || bytes.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [createdAt, id] = parsed;
    if (typeof createdAt !== 'string' || typeof id !== 'string') return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt)) return null;
    if (Number.isNaN(Date.parse(createdAt))) return null;
    if (!EXPORT_ID_RE.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

async function handleListExports(
  request: Request,
  url: URL,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['export:read']);
  const limit = parseLimitValue(url.searchParams.get('limit'), 1, 100, 20);
  let cursor: { createdAt: string; id: string } | null = null;
  if (url.searchParams.has('cursor')) {
    cursor = decodeExportCursor(url.searchParams.get('cursor') ?? '');
    if (!cursor) {
      throw httpError(400, 'invalid_cursor', 'Cursor inválido.', undefined, [
        { field: 'cursor', message: 'Cursor opaco inválido.' },
      ]);
    }
  }
  const page = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['export:read'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    const rows = cursor
      ? allRows(
          sql,
          'SELECT * FROM exports WHERE (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?',
          cursor.createdAt,
          cursor.createdAt,
          cursor.id,
          limit + 1,
        )
      : allRows(sql, 'SELECT * FROM exports ORDER BY created_at DESC, id DESC LIMIT ?', limit + 1);
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    const items = pageRows.map((row) => exportBatchView(rowToExport(row)));
    let nextCursor: string | null = null;
    if (hasMore && pageRows.length > 0) {
      const last = pageRows[pageRows.length - 1];
      nextCursor = encodeCursor(String(last.created_at), String(last.id));
    }
    return { items, next_cursor: nextCursor };
  });
  return respondJson(page, requestId, 200);
}

// ---------------------------------------------------------------------------
// Admin: compaction
// ---------------------------------------------------------------------------

async function handleCompact(
  request: Request,
  url: URL,
  bodyText: string,
  env: Env,
  storage: DurableObjectStorage,
  requestId: string,
  nowMs: number,
): Promise<Response> {
  const sql = storage.sql;
  const key = await requireApiKey(request, env, sql, nowMs);
  ensureScopes(key, ['export:write']);
  const body = parseJsonBody(bodyText, true);
  let dryRun = false;
  let graceDays = 90;
  if (body !== undefined) {
    if (!isPlainRecord(body)) {
      throw validationHttpError('Cuerpo inválido.', [{ field: 'body', message: 'Debe ser un objeto JSON.' }]);
    }
    for (const field of Object.keys(body)) {
      if (field !== 'dry_run' && field !== 'grace_days') {
        throw validationHttpError('Campo desconocido.', [{ field, message: 'Campo desconocido.' }]);
      }
    }
    if (body.dry_run !== undefined) {
      if (typeof body.dry_run !== 'boolean') {
        throw validationHttpError('dry_run inválido.', [
          { field: 'dry_run', message: 'Debe ser booleano.' },
        ]);
      }
      dryRun = body.dry_run;
    }
    if (body.grace_days !== undefined) {
      graceDays = parseLimitValue(body.grace_days, 1, 365, 90, 'grace_days');
    }
  }

  const result = storage.transactionSync(() => {
    const current = recheckKey(sql, key.keyId, ['export:write'], nowMs);
    consumeAdminBuckets(sql, current, nowMs);
    maybeTouchLastUsed(sql, current, nowMs);
    const nowIso = new Date(nowMs).toISOString();
    const dayMs = 24 * 60 * 60 * 1000;
    const graceCutoff = new Date(nowMs - graceDays * dayMs).toISOString();
    const bucketCutoffMs = nowMs - 2 * dayMs;
    const counterCutoff = new Date(nowMs - 30 * dayMs).toISOString();

    const idempotencyWhere = 'expires_at < ?';
    const idempotencyCount = Number(
      oneRow(sql, `SELECT COUNT(*) AS c FROM idempotency WHERE ${idempotencyWhere}`, nowIso)?.c ?? 0,
    );
    const bucketCount = Number(
      oneRow(sql, 'SELECT COUNT(*) AS c FROM token_buckets WHERE updated_at_ms < ?', bucketCutoffMs)?.c ?? 0,
    );
    const counterCount = Number(
      oneRow(sql, 'SELECT COUNT(*) AS c FROM daily_counters WHERE updated_at < ?', counterCutoff)?.c ?? 0,
    );
    const sessionCount = Number(
      oneRow(sql, 'SELECT COUNT(*) AS c FROM sessions WHERE expires_at <= ?', nowIso)?.c ?? 0,
    );
    const compactCondition = `s.status = 'approved' AND e.status = 'completed' AND e.completed_at IS NOT NULL AND e.completed_at < ? AND (s.payload_json IS NOT NULL OR s.notes IS NOT NULL) AND s.compacted_at IS NULL`;
    const compactCount = Number(
      oneRow(
        sql,
        `SELECT COUNT(*) AS c FROM submissions s JOIN additions a ON a.submission_id = s.id JOIN exports e ON e.id = a.export_batch WHERE ${compactCondition}`,
        graceCutoff,
      )?.c ?? 0,
    );

    if (!dryRun) {
      sql.exec(`DELETE FROM idempotency WHERE ${idempotencyWhere}`, nowIso);
      sql.exec('DELETE FROM token_buckets WHERE updated_at_ms < ?', bucketCutoffMs);
      sql.exec('DELETE FROM daily_counters WHERE updated_at < ?', counterCutoff);
      sql.exec('DELETE FROM sessions WHERE expires_at <= ?', nowIso);
      sql.exec(
        `UPDATE submissions SET payload_json = NULL, notes = NULL, compacted_at = ?
         WHERE id IN (
           SELECT s.id FROM submissions s JOIN additions a ON a.submission_id = s.id JOIN exports e ON e.id = a.export_batch
           WHERE ${compactCondition}
         )`,
        nowIso,
        graceCutoff,
      );
    }
    return {
      dry_run: dryRun,
      idempotency_deleted: idempotencyCount,
      token_buckets_deleted: bucketCount,
      daily_counters_deleted: counterCount,
      sessions_deleted: sessionCount,
      exported_submissions_compacted: compactCount,
      approved_contacts_deleted: 0,
    };
  });
  return respondJson(result, requestId, 200);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export async function handleCensusStoreRequest(
  storage: DurableObjectStorage,
  env: Env,
  request: Request,
  requestId: string,
  ipHash: string,
  nowMs: number = Date.now(),
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  const method = request.method.toUpperCase();
  const instance = url.pathname;
  const sql = storage.sql;
  try {
    if (path === '/api/v1/additions') {
      if (method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], instance, requestId);
      return handleAdditions(url, storage, requestId, nowMs, ipHash);
    }
    if (path === '/api/v1/session') {
      if (method === 'POST') {
        const bodyText = await request.text();
        return await handleCreateSession(request, url, bodyText, env, storage, requestId, nowMs, ipHash);
      }
      if (method === 'GET') {
        return await handleGetSession(request, url, storage, requestId, nowMs);
      }
      if (method === 'DELETE') {
        return await handleDeleteSession(request, url, storage, requestId);
      }
      return methodNotAllowed(['GET', 'POST', 'DELETE', 'OPTIONS'], instance, requestId);
    }
    if (path === '/api/v1/invitations/exchange') {
      if (method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS'], instance, requestId);
      const bodyText = await request.text();
      return await handleExchangeInvitation(request, url, bodyText, env, storage, requestId, nowMs, ipHash);
    }
    if (path === '/api/v1/submissions') {
      if (method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS'], instance, requestId);
      const bodyText = await request.text();
      return await handleCreateSubmission(request, url, bodyText, env, storage, requestId, nowMs);
    }
    if (path.startsWith('/api/v1/submissions/')) {
      const rest = path.slice('/api/v1/submissions/'.length);
      if (!rest.includes('/')) {
        if (method === 'GET') {
          return await handleGetSubmission(request, url, env, storage, requestId, nowMs, rest);
        }
        if (method === 'DELETE') {
          return await handleDeleteSubmission(request, url, env, storage, requestId, nowMs, rest);
        }
        return methodNotAllowed(['GET', 'DELETE', 'OPTIONS'], instance, requestId);
      }
    }
    if (path === '/api/v1/admin/overview') {
      if (method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], instance, requestId);
      return await handleOverview(request, url, env, storage, requestId, nowMs);
    }
    if (path === '/api/v1/admin/invitations') {
      if (method === 'GET') {
        return await handleListInvitations(request, url, env, storage, requestId, nowMs);
      }
      if (method === 'POST') {
        const bodyText = await request.text();
        return await handleCreateInvitation(request, url, bodyText, env, storage, requestId, nowMs);
      }
      return methodNotAllowed(['GET', 'POST', 'OPTIONS'], instance, requestId);
    }
    const invitationRevokeMatch = /^\/api\/v1\/admin\/invitations\/([^/]+)\/revoke$/.exec(path);
    if (invitationRevokeMatch) {
      if (method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS'], instance, requestId);
      return await handleRevokeInvitation(
        request,
        url,
        env,
        storage,
        requestId,
        nowMs,
        invitationRevokeMatch[1],
      );
    }
    if (path === '/api/v1/admin/keys') {
      if (method === 'GET') {
        return await handleListKeys(request, url, env, storage, requestId, nowMs);
      }
      if (method === 'POST') {
        const bodyText = await request.text();
        return await handleCreateKey(request, url, bodyText, env, storage, requestId, nowMs);
      }
      return methodNotAllowed(['GET', 'POST', 'OPTIONS'], instance, requestId);
    }
    const revokeMatch = /^\/api\/v1\/admin\/keys\/([^/]+)\/revoke$/.exec(path);
    if (revokeMatch) {
      if (method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS'], instance, requestId);
      return await handleRevokeKey(request, url, env, storage, requestId, nowMs, revokeMatch[1]);
    }
    if (path === '/api/v1/admin/submissions') {
      if (method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], instance, requestId);
      return await handleAdminListSubmissions(request, url, env, storage, requestId, nowMs);
    }
    const submissionActionMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)\/(approve|reject|duplicate)$/.exec(path);
    if (submissionActionMatch) {
      if (method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS'], instance, requestId);
      const bodyText = await request.text();
      const [, submissionId, action] = submissionActionMatch;
      if (action === 'approve') {
        return await handleAdminApproveSubmission(request, url, bodyText, env, storage, requestId, nowMs, submissionId);
      }
      if (action === 'reject') {
        return await handleAdminRejectSubmission(request, url, bodyText, env, storage, requestId, nowMs, submissionId);
      }
      return await handleAdminDuplicateSubmission(request, url, bodyText, env, storage, requestId, nowMs, submissionId);
    }
    const adminSubmissionMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)$/.exec(path);
    if (adminSubmissionMatch) {
      if (method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], instance, requestId);
      return await handleAdminGetSubmission(request, url, env, storage, requestId, nowMs, adminSubmissionMatch[1]);
    }
    const eventsMatch = /^\/api\/v1\/admin\/events\/([^/]+)$/.exec(path);
    if (eventsMatch) {
      if (method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], instance, requestId);
      return await handleAdminEvents(request, url, env, storage, requestId, nowMs, eventsMatch[1]);
    }
    if (path === '/api/v1/admin/export') {
      if (method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], instance, requestId);
      return await handleGetExportNdjson(request, url, env, storage, requestId, nowMs);
    }
    if (path === '/api/v1/admin/exports') {
      if (method === 'GET') {
        return await handleListExports(request, url, env, storage, requestId, nowMs);
      }
      if (method === 'POST') {
        const bodyText = await request.text();
        return await handleOpenExport(request, url, bodyText, env, storage, requestId, nowMs);
      }
      return methodNotAllowed(['GET', 'POST', 'OPTIONS'], instance, requestId);
    }
    const exportActionMatch = /^\/api\/v1\/admin\/exports\/([^/]+)\/(complete|abandon)$/.exec(path);
    if (exportActionMatch) {
      if (method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS'], instance, requestId);
      const bodyText = await request.text();
      const [, batchId, action] = exportActionMatch;
      if (action === 'complete') {
        return await handleCompleteExport(request, url, bodyText, env, storage, requestId, nowMs, batchId);
      }
      return await handleAbandonExport(request, url, env, storage, requestId, nowMs, batchId);
    }
    const adminExportMatch = /^\/api\/v1\/admin\/exports\/([^/]+)$/.exec(path);
    if (adminExportMatch) {
      if (method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], instance, requestId);
      const key = await requireApiKey(request, env, sql, nowMs);
      ensureScopes(key, ['export:read']);
      const batch = storage.transactionSync(() => {
        const current = recheckKey(sql, key.keyId, ['export:read'], nowMs);
        consumeAdminBuckets(sql, current, nowMs);
        maybeTouchLastUsed(sql, current, nowMs);
        return readExport(sql, adminExportMatch[1]);
      });
      if (!batch) throw httpError(404, 'not_found', 'Lote inexistente.');
      return respondJson(exportBatchView(batch), requestId, 200);
    }
    if (path === '/api/v1/admin/maintenance/compact') {
      if (method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS'], instance, requestId);
      const bodyText = await request.text();
      return await handleCompact(request, url, bodyText, env, storage, requestId, nowMs);
    }
    return notFound(instance, requestId);
  } catch (error) {
    if (error instanceof HttpError) {
      return withSecurityHeaders(
        problemFromInfo(
          { status: error.status, code: error.code, detail: error.detail, errors: error.errors },
          requestId,
          instance,
          error.headers,
        ),
        requestId,
      );
    }
    console.error('CensusStore unexpected error', requestId, error instanceof Error ? error.name : 'unknown');
    return withSecurityHeaders(
      problemResponse(500, 'internal_error', TITLES.internal_error, 'Error interno del servidor.', instance, requestId),
      requestId,
    );
  }
}

// Helper exported for tests / Phase 3 contact inspection.
export async function decryptStoredContact(
  env: Env,
  submissionId: string,
  contactEnc: string,
): Promise<{ name?: string; email?: string }> {
  return (await decryptContact(env.PII_KEY_V1, `${submissionId}|v1`, contactEnc)) as {
    name?: string;
    email?: string;
  };
}
