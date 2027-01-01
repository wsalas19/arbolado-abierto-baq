import { INVITATION_TOKEN_RE } from './crypto.ts';
import catalogJson from './generated/census-catalog.json';

export interface CatalogSpecies {
  name: string;
  slug: string;
  common: string;
  family: string;
  form: string;
  origin: string;
}

export interface CatalogEnums {
  estado: string[];
  riesgo: string[];
  empl: string[];
  barrio: string[];
  form: string[];
  observation_source: string[];
}

export interface Catalog {
  species: CatalogSpecies[];
  enums: CatalogEnums;
}

export const CATALOG = catalogJson as unknown as Catalog;

export const ALLOWED_SCOPES = [
  'trees:write',
  'moderation:read',
  'moderation:write',
  'submissions:contact',
  'export:read',
  'export:write',
  'keys:admin',
] as const;
export type Scope = (typeof ALLOWED_SCOPES)[number];
export type Tier = 'collaborator' | 'trusted';

export function normalizeSpeciesName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const speciesByNormalized = new Map<string, CatalogSpecies>();
for (const entry of CATALOG.species) {
  const key = normalizeSpeciesName(entry.name);
  if (speciesByNormalized.has(key)) {
    throw new Error(`Especie duplicada tras normalizar: ${entry.name}`);
  }
  speciesByNormalized.set(key, entry);
}

export function findSpecies(name: string): CatalogSpecies | null {
  return speciesByNormalized.get(normalizeSpeciesName(name)) ?? null;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface ProblemInfo {
  status: number;
  code: string;
  detail: string;
  errors?: FieldError[];
  extra?: Record<string, unknown>;
}

export type Result<T> = { ok: true; value: T } | { ok: false; problem: ProblemInfo };

export interface PublicPayload {
  lat: number;
  lon: number;
  sp: string;
  cn: string;
  family: string | null;
  form: string;
  origin: string;
  h: number | null;
  dbh: number | null;
  trunk: number | null;
  estado: string;
  riesgo: string;
  empl: string;
  barrio: string;
  observation_source?: string;
  observed_at?: string;
}

export interface ValidatedSubmission {
  lat: number;
  lon: number;
  cell: string;
  species: string;
  payload: PublicPayload;
  notes: string | null;
  contact: { name?: string; email?: string } | null;
}

const SUBMISSION_FIELDS = new Set([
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
  'observed_at',
  'observation_source',
  'notes',
  'license_consent',
  'contributor',
]);

const CONTRIBUTOR_FIELDS = new Set(['name', 'email', 'privacy_consent']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OBSERVED_AT_RE = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const GRID_DEGREES = 0.0025;
const MAX_LAT = 11.1;
const MIN_LAT = 10.85;
const MAX_LON = -74.7;
const MIN_LON = -74.95;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return [...value].length;
}

function hasAtMost6Decimals(value: number): boolean {
  return Math.abs(value * 1e6 - Math.round(value * 1e6)) <= 1e-6;
}

function validationFailure(
  errors: FieldError[],
  flags: { outOfCoverage?: boolean; unknownSpecies?: boolean } = {},
): Result<never> {
  const code = flags.outOfCoverage
    ? 'out_of_coverage'
    : flags.unknownSpecies
      ? 'unknown_species'
      : 'validation_error';
  return {
    ok: false,
    problem: {
      status: 422,
      code,
      detail: errors[0]?.message ?? 'La solicitud no pasó la validación.',
      errors,
    },
  };
}

function checkObservedAt(
  value: string,
  nowMs: number,
): { ok: true; value: string } | { ok: false; message: string } {
  const match = OBSERVED_AT_RE.exec(value);
  if (!match) return { ok: false, message: 'observed_at debe tener formato AAAA-MM o AAAA-MM-DD' };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const dayText = match[3];
  const now = new Date(nowMs);
  const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const currentDate = `${currentMonth}-${String(now.getUTCDate()).padStart(2, '0')}`;
  if (year < 2000) return { ok: false, message: 'observed_at debe ser ≥ 2000-01-01' };
  if (month < 1 || month > 12) return { ok: false, message: 'observed_at tiene un mes inválido' };
  if (dayText !== undefined) {
    const day = Number(dayText);
    if (day < 1) return { ok: false, message: 'observed_at tiene un día inválido' };
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return { ok: false, message: 'observed_at tiene un día inválido' };
    }
    if (value > currentDate) return { ok: false, message: 'observed_at no puede ser futura' };
  } else {
    if (value > currentMonth) return { ok: false, message: 'observed_at no puede ser futura' };
  }
  return { ok: true, value };
}

export function validateSubmission(body: unknown, nowMs: number): Result<ValidatedSubmission> {
  if (!isPlainObject(body)) {
    return validationFailure([{ field: 'body', message: 'El cuerpo debe ser un objeto JSON.' }]);
  }
  const errors: FieldError[] = [];
  const flags: { outOfCoverage?: boolean; unknownSpecies?: boolean } = {};
  for (const key of Object.keys(body)) {
    if (!SUBMISSION_FIELDS.has(key)) {
      errors.push({ field: key, message: 'Campo desconocido.' });
    }
  }

  let lat: number | null = null;
  let lon: number | null = null;
  for (const [field, raw, min, max] of [
    ['lat', body.lat, MIN_LAT, MAX_LAT],
    ['lon', body.lon, MIN_LON, MAX_LON],
  ] as const) {
    if (raw === undefined) {
      errors.push({ field, message: 'Campo obligatorio.' });
      continue;
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      errors.push({ field, message: 'Debe ser un número finito.' });
      continue;
    }
    if (!hasAtMost6Decimals(raw)) {
      errors.push({ field, message: 'Máximo 6 decimales.' });
      continue;
    }
    if (raw < min || raw > max) {
      flags.outOfCoverage = true;
      errors.push({ field, message: `Debe estar entre ${min} y ${max}.` });
      continue;
    }
    if (field === 'lat') lat = raw;
    else lon = raw;
  }

  let speciesName: string | null = null;
  let speciesEntry: CatalogSpecies | null = null;
  if (body.species === undefined) {
    errors.push({ field: 'species', message: 'Campo obligatorio.' });
  } else if (typeof body.species !== 'string' || body.species.trim() === '') {
    errors.push({ field: 'species', message: 'Debe ser un texto no vacío.' });
  } else if (body.species === 'Sin identificar') {
    speciesName = 'Sin identificar';
  } else {
    const entry = findSpecies(body.species);
    if (!entry) {
      flags.unknownSpecies = true;
      errors.push({ field: 'species', message: 'Especie desconocida.' });
    } else {
      speciesName = entry.name;
      speciesEntry = entry;
    }
  }

  const formValues = CATALOG.enums.form;
  let form: string | null = null;
  if (body.form === undefined) {
    errors.push({ field: 'form', message: 'Campo obligatorio.' });
  } else if (typeof body.form !== 'string' || !formValues.includes(body.form)) {
    errors.push({ field: 'form', message: `Debe ser uno de: ${formValues.join(', ')}.` });
  } else if (speciesEntry && body.form !== speciesEntry.form) {
    errors.push({ field: 'form', message: 'No coincide con el formulario del catálogo para la especie.' });
  } else {
    form = body.form;
  }

  let commonNameOverride: string | null = null;
  if (body.common_name !== undefined) {
    if (typeof body.common_name !== 'string') {
      errors.push({ field: 'common_name', message: 'Debe ser texto.' });
    } else if (codePointLength(body.common_name) < 1 || codePointLength(body.common_name) > 80) {
      errors.push({ field: 'common_name', message: 'Debe tener entre 1 y 80 caracteres.' });
    } else if (speciesName === 'Sin identificar') {
      errors.push({ field: 'common_name', message: 'No permitido para Sin identificar.' });
    } else {
      commonNameOverride = body.common_name;
    }
  }

  if (body.family !== undefined) {
    if (typeof body.family !== 'string' || body.family.length < 1 || codePointLength(body.family) > 80) {
      errors.push({ field: 'family', message: 'Debe ser texto de 1 a 80 caracteres.' });
    } else if (!speciesEntry) {
      errors.push({ field: 'family', message: 'No permitido para Sin identificar.' });
    } else if (body.family !== speciesEntry.family) {
      errors.push({ field: 'family', message: 'No coincide con la familia del catálogo para la especie.' });
    }
  }

  let height: number | null = null;
  if (body.height_m !== undefined) {
    if (typeof body.height_m !== 'number' || !Number.isFinite(body.height_m) || body.height_m < 0.5 || body.height_m > 60) {
      errors.push({ field: 'height_m', message: 'Debe estar entre 0.5 y 60.' });
    } else {
      height = body.height_m;
    }
  }

  let dbh: number | null = null;
  if (body.dbh_cm !== undefined) {
    if (typeof body.dbh_cm !== 'number' || !Number.isFinite(body.dbh_cm) || body.dbh_cm < 1 || body.dbh_cm > 500) {
      errors.push({ field: 'dbh_cm', message: 'Debe estar entre 1 y 500.' });
    } else {
      dbh = body.dbh_cm;
    }
  }

  let trunk: number | null = null;
  if (body.trunk_count !== undefined) {
    if (
      typeof body.trunk_count !== 'number' ||
      !Number.isInteger(body.trunk_count) ||
      body.trunk_count < 1 ||
      body.trunk_count > 20
    ) {
      errors.push({ field: 'trunk_count', message: 'Debe ser un entero entre 1 y 20.' });
    } else {
      trunk = body.trunk_count;
    }
  }

  let estado = 'Sin dato';
  if (body.estado !== undefined) {
    if (typeof body.estado !== 'string' || (body.estado !== '' && !CATALOG.enums.estado.includes(body.estado))) {
      errors.push({ field: 'estado', message: `Debe ser vacío o uno de: ${CATALOG.enums.estado.join(', ')}.` });
    } else if (body.estado !== '') {
      estado = body.estado;
    }
  }

  let riesgo = 'sin_dato';
  if (body.riesgo !== undefined) {
    if (typeof body.riesgo !== 'string' || (body.riesgo !== '' && !CATALOG.enums.riesgo.includes(body.riesgo))) {
      errors.push({ field: 'riesgo', message: `Debe ser vacío o uno de: ${CATALOG.enums.riesgo.join(', ')}.` });
    } else if (body.riesgo !== '') {
      riesgo = body.riesgo;
    }
  }

  let empl = 'Sin dato';
  if (body.empl !== undefined) {
    if (typeof body.empl !== 'string' || !CATALOG.enums.empl.includes(body.empl)) {
      errors.push({ field: 'empl', message: 'Debe ser un valor del catálogo de emplazamientos.' });
    } else {
      empl = body.empl;
    }
  }

  let barrio = 'Sin barrio';
  if (body.barrio !== undefined) {
    if (
      typeof body.barrio !== 'string' ||
      (body.barrio !== 'Otro' && !CATALOG.enums.barrio.includes(body.barrio))
    ) {
      errors.push({ field: 'barrio', message: 'Debe ser un barrio del catálogo o `Otro`.' });
    } else {
      barrio = body.barrio === 'Otro' ? 'Sin barrio' : body.barrio;
    }
  }

  let observedAt: string | undefined;
  if (body.observed_at !== undefined) {
    if (typeof body.observed_at !== 'string') {
      errors.push({ field: 'observed_at', message: 'Debe ser texto.' });
    } else {
      const result = checkObservedAt(body.observed_at, nowMs);
      if (!result.ok) errors.push({ field: 'observed_at', message: result.message });
      else observedAt = result.value;
    }
  }

  let observationSource: string | undefined;
  if (body.observation_source !== undefined) {
    if (
      typeof body.observation_source !== 'string' ||
      !CATALOG.enums.observation_source.includes(body.observation_source)
    ) {
      errors.push({
        field: 'observation_source',
        message: `Debe ser uno de: ${CATALOG.enums.observation_source.join(', ')}.`,
      });
    } else {
      observationSource = body.observation_source;
    }
  }

  let notes: string | null = null;
  if (body.notes !== undefined) {
    if (typeof body.notes !== 'string' || codePointLength(body.notes) > 1000 || CONTROL_RE.test(body.notes)) {
      errors.push({ field: 'notes', message: 'Debe ser texto plano de máximo 1000 caracteres.' });
    } else if (body.notes !== '') {
      notes = body.notes;
    }
  }

  if (body.license_consent !== true) {
    errors.push({ field: 'license_consent', message: 'Debe ser true (licencia CC BY 4.0).' });
  }

  let contact: { name?: string; email?: string } | null = null;
  if (body.contributor !== undefined) {
    if (!isPlainObject(body.contributor)) {
      errors.push({ field: 'contributor', message: 'Debe ser un objeto.' });
    } else {
      const contributor = body.contributor;
      for (const key of Object.keys(contributor)) {
        if (!CONTRIBUTOR_FIELDS.has(key)) {
          errors.push({ field: `contributor.${key}`, message: 'Campo desconocido.' });
        }
      }
      let name: string | undefined;
      if (contributor.name !== undefined) {
        if (typeof contributor.name !== 'string') {
          errors.push({ field: 'contributor.name', message: 'Debe ser texto.' });
        } else {
          const trimmed = contributor.name.trim();
          if (trimmed.length < 1 || codePointLength(trimmed) > 80) {
            errors.push({ field: 'contributor.name', message: 'Debe tener entre 1 y 80 caracteres.' });
          } else {
            name = trimmed;
          }
        }
      }
      let email: string | undefined;
      if (contributor.email !== undefined) {
        if (typeof contributor.email !== 'string') {
          errors.push({ field: 'contributor.email', message: 'Debe ser texto.' });
        } else {
          const trimmed = contributor.email.trim();
          if (trimmed.length > 254 || !EMAIL_RE.test(trimmed)) {
            errors.push({ field: 'contributor.email', message: 'Email inválido.' });
          } else {
            email = trimmed;
          }
        }
      }
      if (contributor.privacy_consent !== undefined && contributor.privacy_consent !== true) {
        errors.push({ field: 'contributor.privacy_consent', message: 'Debe ser true.' });
      }
      const hasContactField = contributor.name !== undefined || contributor.email !== undefined;
      if (!hasContactField) {
        errors.push({ field: 'contributor', message: 'Debe incluir name o email.' });
      } else if (contributor.privacy_consent !== true) {
        errors.push({
          field: 'contributor.privacy_consent',
          message: 'Obligatorio y debe ser true cuando hay name o email.',
        });
      }
      if (name !== undefined || email !== undefined) {
        contact = {};
        if (name !== undefined) contact.name = name;
        if (email !== undefined) contact.email = email;
      }
    }
  }

  if (errors.length > 0 || lat === null || lon === null || speciesName === null || form === null) {
    return validationFailure(errors, flags);
  }

  const cn = speciesEntry
    ? commonNameOverride ?? speciesEntry.common
    : 'Sin identificar';
  const payload: PublicPayload = {
    lat,
    lon,
    sp: speciesName,
    cn,
    family: speciesEntry ? speciesEntry.family : null,
    form,
    origin: speciesEntry ? speciesEntry.origin : 'Unknown',
    h: height,
    dbh,
    trunk,
    estado,
    riesgo,
    empl,
    barrio,
  };
  if (observationSource !== undefined) payload.observation_source = observationSource;
  if (observedAt !== undefined) payload.observed_at = observedAt;

  return {
    ok: true,
    value: {
      lat,
      lon,
      cell: `${Math.floor(lat / GRID_DEGREES)}_${Math.floor(lon / GRID_DEGREES)}`,
      species: speciesName,
      payload,
      notes,
      contact,
    },
  };
}

export const IDEMPOTENCY_UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function validateIdempotencyKey(value: string | null): Result<string | null> {
  if (value === null) return { ok: true, value: null };
  if (!IDEMPOTENCY_UUID_V4_RE.test(value)) {
    return {
      ok: false,
      problem: {
        status: 422,
        code: 'validation_error',
        detail: 'Idempotency-Key inválido.',
        errors: [
          {
            field: 'Idempotency-Key',
            message: 'Debe ser un UUID v4 canónico en minúsculas (8-4-4-4-12 hex).',
          },
        ],
      },
    };
  }
  return { ok: true, value };
}

export interface ApiKeyCreateValue {
  label: string;
  scopes: Scope[];
  tier: Tier;
  expiresAt: string | null;
}

const API_KEY_FIELDS = new Set(['label', 'scopes', 'tier', 'expires_at']);
const DEFAULT_EXPIRES_MS = 90 * 24 * 60 * 60 * 1000;
const ISO_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export function validateApiKeyCreateInput(
  body: unknown,
  nowMs: number,
  options: { bootstrap: boolean },
): Result<ApiKeyCreateValue> {
  const errors: FieldError[] = [];
  if (!isPlainObject(body)) {
    return validationFailure([{ field: 'body', message: 'El cuerpo debe ser un objeto JSON.' }]);
  }
  for (const key of Object.keys(body)) {
    if (!API_KEY_FIELDS.has(key)) errors.push({ field: key, message: 'Campo desconocido.' });
  }
  let label = '';
  if (typeof body.label !== 'string') {
    errors.push({ field: 'label', message: 'Debe ser texto.' });
  } else if (body.label.trim().length < 1 || codePointLength(body.label.trim()) > 80) {
    errors.push({ field: 'label', message: 'Debe tener entre 1 y 80 caracteres.' });
  } else {
    label = body.label.trim();
  }

  let scopes: Scope[] = [];
  if (!Array.isArray(body.scopes) || body.scopes.length < 1) {
    errors.push({ field: 'scopes', message: 'Debe ser un arreglo no vacío de scopes.' });
  } else {
    const seen = new Set<string>();
    let scopesOk = true;
    for (const scope of body.scopes) {
      if (typeof scope !== 'string' || !(ALLOWED_SCOPES as readonly string[]).includes(scope)) {
        errors.push({ field: 'scopes', message: `Scope desconocido: ${String(scope)}` });
        scopesOk = false;
      } else if (seen.has(scope)) {
        errors.push({ field: 'scopes', message: `Scope duplicado: ${scope}` });
        scopesOk = false;
      } else {
        seen.add(scope);
        scopes.push(scope as Scope);
      }
    }
    if (!scopesOk) scopes = [];
  }

  let tier: Tier = 'collaborator';
  if (body.tier !== undefined) {
    if (body.tier !== 'collaborator' && body.tier !== 'trusted') {
      errors.push({ field: 'tier', message: 'Debe ser `collaborator` o `trusted`.' });
    } else {
      tier = body.tier;
    }
  }

  let expiresAt: string | null = new Date(nowMs + DEFAULT_EXPIRES_MS).toISOString();
  if (Object.prototype.hasOwnProperty.call(body, 'expires_at')) {
    const raw = body.expires_at;
    if (raw === null) {
      expiresAt = null;
    } else if (typeof raw !== 'string' || !ISO_DATE_TIME_RE.test(raw) || Number.isNaN(Date.parse(raw))) {
      errors.push({ field: 'expires_at', message: 'Debe ser una fecha ISO-8601 válida o null.' });
    } else {
      const ms = Date.parse(raw);
      if (ms <= nowMs) {
        errors.push({ field: 'expires_at', message: 'Debe ser una fecha futura.' });
      } else {
        expiresAt = new Date(ms).toISOString();
      }
    }
  }

  if (tier === 'collaborator' && scopes.some((scope) => scope !== 'trees:write')) {
    errors.push({ field: 'scopes', message: 'El tier collaborator solo permite `trees:write`.' });
  }
  if (scopes.includes('keys:admin') && tier !== 'trusted') {
    errors.push({ field: 'scopes', message: '`keys:admin` requiere tier `trusted`.' });
  }
  if (options.bootstrap) {
    if (tier !== 'trusted' || !scopes.includes('keys:admin')) {
      errors.push({
        field: 'tier',
        message: 'La primera clave (bootstrap) debe ser `trusted` e incluir `keys:admin`.',
      });
    }
  }

  if (errors.length > 0) return validationFailure(errors);
  return { ok: true, value: { label, scopes, tier, expiresAt } };
}

export type InvitationRole = 'collaborator' | 'reviewer';

export interface InvitationCreateValue {
  label: string;
  expiresInDays: number;
  keyValidDays: number;
  role: InvitationRole;
}

const INVITATION_CREATE_FIELDS = new Set(['label', 'expires_in_days', 'key_valid_days', 'role']);
const INVITATION_EXCHANGE_FIELDS = new Set(['token']);
const SESSION_CREATE_FIELDS = new Set(['api_key']);

function parseOptionalIntField(
  body: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
  defaultValue: number,
  errors: FieldError[],
): number {
  const raw = body[field];
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    errors.push({ field, message: `Debe ser un entero entre ${min} y ${max}.` });
    return defaultValue;
  }
  return raw;
}

export function validateInvitationCreateInput(body: unknown): Result<InvitationCreateValue> {
  if (!isPlainObject(body)) {
    return validationFailure([{ field: 'body', message: 'El cuerpo debe ser un objeto JSON.' }]);
  }
  const errors: FieldError[] = [];
  for (const key of Object.keys(body)) {
    if (!INVITATION_CREATE_FIELDS.has(key)) {
      errors.push({ field: key, message: 'Campo desconocido.' });
    }
  }
  let label = '';
  if (typeof body.label !== 'string') {
    errors.push({ field: 'label', message: 'Debe ser texto.' });
  } else if (body.label.trim().length < 1 || codePointLength(body.label.trim()) > 80) {
    errors.push({ field: 'label', message: 'Debe tener entre 1 y 80 caracteres.' });
  } else {
    label = body.label.trim();
  }
  const expiresInDays = parseOptionalIntField(body, 'expires_in_days', 1, 30, 7, errors);
  const keyValidDays = parseOptionalIntField(body, 'key_valid_days', 1, 365, 90, errors);
  let role: InvitationRole = 'collaborator';
  if (body.role !== undefined) {
    if (body.role !== 'collaborator' && body.role !== 'reviewer') {
      errors.push({ field: 'role', message: "Debe ser 'collaborator' o 'reviewer'." });
    } else {
      role = body.role;
    }
  }
  if (errors.length > 0) return validationFailure(errors);
  return { ok: true, value: { label, expiresInDays, keyValidDays, role } };
}

export function validateSessionCreateInput(body: unknown): Result<string> {
  if (!isPlainObject(body)) {
    return validationFailure([{ field: 'body', message: 'El cuerpo debe ser un objeto JSON.' }]);
  }
  const errors: FieldError[] = [];
  for (const key of Object.keys(body)) {
    if (!SESSION_CREATE_FIELDS.has(key)) {
      errors.push({ field: key, message: 'Campo desconocido.' });
    }
  }
  let apiKey = '';
  if (
    typeof body.api_key !== 'string' ||
    body.api_key.trim().length < 1 ||
    body.api_key.length > 512
  ) {
    errors.push({ field: 'api_key', message: 'Debe ser un texto no vacío de hasta 512 caracteres.' });
  } else {
    apiKey = body.api_key.trim();
  }
  if (errors.length > 0) return validationFailure(errors);
  return { ok: true, value: apiKey };
}

export function validateInvitationExchangeInput(body: unknown): Result<string> {
  if (!isPlainObject(body)) {
    return validationFailure([{ field: 'body', message: 'El cuerpo debe ser un objeto JSON.' }]);
  }
  const errors: FieldError[] = [];
  for (const key of Object.keys(body)) {
    if (!INVITATION_EXCHANGE_FIELDS.has(key)) {
      errors.push({ field: key, message: 'Campo desconocido.' });
    }
  }
  let token = '';
  if (typeof body.token !== 'string' || !INVITATION_TOKEN_RE.test(body.token)) {
    errors.push({
      field: 'token',
      message: 'Debe ser un token de invitación válido (base64url de 43 caracteres).',
    });
  } else {
    token = body.token;
  }
  if (errors.length > 0) return validationFailure(errors);
  return { ok: true, value: token };
}
