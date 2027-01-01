import catalog from '../worker/generated/census-catalog.json';

export interface CatalogEnums {
  estado: string[];
  riesgo: string[];
  empl: string[];
  barrio: string[];
  form: string[];
  observation_source: string[];
}

export const ENUMS = (catalog as { enums: CatalogEnums }).enums;
export const GRID_DEGREES = 0.0025;
export const DUPLICATE_WARNING_METERS = 3;
const EARTH_RADIUS_METERS = 6_371_000;

export interface SubmissionFormValues {
  lat?: string | number;
  lon?: string | number;
  species?: string;
  form?: string;
  common_name?: string;
  family?: string;
  height_m?: string | number;
  dbh_cm?: string | number;
  trunk_count?: string | number;
  estado?: string;
  riesgo?: string;
  empl?: string;
  barrio?: string;
  observed_at?: string;
  observation_source?: string;
  notes?: string;
  contributor_name?: string;
  contributor_email?: string;
  privacy_consent?: boolean;
  license_consent?: boolean;
}

export interface NearbyTree {
  id: string;
  sp: string;
  cn: string;
  distanceMeters: number;
}

export interface SpeciesEntry {
  name: string;
  common: string;
  family: string;
  form: string;
}

export const UNIDENTIFIED_SPECIES = 'Sin identificar';
export const KEY_REQUEST_EMAIL = 'william@wsalas.com';
export const INVITATION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function isValidInvitationToken(token: string): boolean {
  return typeof token === 'string' && INVITATION_TOKEN_RE.test(token);
}

export function parseInvitationHash(hash: string): string | null {
  if (typeof hash !== 'string') return null;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (raw === '' || raw.startsWith('?')) return null;
  const params = new URLSearchParams(raw);
  const token = params.get('invitacion');
  if (token === null) return null;
  return INVITATION_TOKEN_RE.test(token) ? token : null;
}

export function normalizeInvitationCode(value: string): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return INVITATION_TOKEN_RE.test(trimmed) ? trimmed : null;
}

export function buildKeyRequestMailto(email: string = KEY_REQUEST_EMAIL): string {
  const subject = 'Solicitud de clave de invitación para Arbolado Abierto BAQ';
  const body = [
    'Hola,',
    '',
    'Quisiera solicitar una clave de invitación para aportar árboles al censo de Arbolado Abierto BAQ.',
    '',
    'Nombre:',
    'Entidad o rol:',
    'Uso previsto:',
    'Volumen aproximado de aportes:',
    '',
    'Gracias.',
  ].join('\r\n');
  return `mailto:${email.trim()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function normalizeSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function filterSpecies<T extends SpeciesEntry>(
  species: readonly T[],
  query: string,
  limit: number = 50,
): T[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const normalized = normalizeSearch(query);
  const entries = species.map((entry, index) => {
    const common = normalizeSearch(entry.common);
    const name = normalizeSearch(entry.name);
    const family = normalizeSearch(entry.family);
    return { entry, index, common, name, family };
  });
  if (normalized === '') {
    return entries.slice(0, limit).map((item) => item.entry);
  }
  const tokens = normalized.split(' ');
  const matches: Array<{ entry: T; index: number; score: number }> = [];
  for (const item of entries) {
    const haystack = `${item.common} ${item.name} ${item.family}`;
    if (!tokens.every((token) => haystack.includes(token))) continue;
    let score = 2;
    if (item.common.startsWith(normalized) || item.name.startsWith(normalized)) {
      score = 0;
    } else if (
      tokens.some(
        (token) =>
          item.common.startsWith(token) ||
          item.name.startsWith(token) ||
          item.family.startsWith(token) ||
          item.common.split(' ').some((word) => word.startsWith(token)) ||
          item.family.split(' ').some((word) => word.startsWith(token)),
      )
    ) {
      score = 1;
    }
    matches.push({ entry: item.entry, index: item.index, score });
  }
  matches.sort((a, b) => a.score - b.score || a.index - b.index);
  return matches.slice(0, limit).map((match) => match.entry);
}

export function cellFor(lat: number, lon: number): string | null {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  return `${Math.floor(lat / GRID_DEGREES)}_${Math.floor(lon / GRID_DEGREES)}`;
}

export function neighborCells(cell: string): string[] {
  const match = /^(-?\d+)_(-?\d+)$/.exec(cell);
  if (!match) return [];
  const x = Number(match[1]);
  const y = Number(match[2]);
  const cells: string[] = [];
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      cells.push(`${x + dx}_${y + dy}`);
    }
  }
  return cells;
}

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  if (![lat1, lon1, lat2, lon2].every((value) => typeof value === 'number' && Number.isFinite(value))) {
    return Number.NaN;
  }
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function findNearbyTrees(
  trees: readonly unknown[],
  lat: number,
  lon: number,
  thresholdMeters: number = DUPLICATE_WARNING_METERS,
): NearbyTree[] {
  const nearby: NearbyTree[] = [];
  for (const raw of trees) {
    if (typeof raw !== 'object' || raw === null) continue;
    const tree = raw as Record<string, unknown>;
    if (
      typeof tree.id !== 'string' ||
      typeof tree.lat !== 'number' ||
      typeof tree.lon !== 'number'
    ) {
      continue;
    }
    const distanceMeters = haversineMeters(lat, lon, tree.lat, tree.lon);
    if (Number.isFinite(distanceMeters) && distanceMeters <= thresholdMeters) {
      nearby.push({
        id: tree.id,
        sp: typeof tree.sp === 'string' ? tree.sp : '',
        cn: typeof tree.cn === 'string' ? tree.cn : '',
        distanceMeters,
      });
    }
  }
  nearby.sort((a, b) => a.distanceMeters - b.distanceMeters || a.id.localeCompare(b.id));
  return nearby;
}

export function formatBarrioLabel(name: string): string {
  return name
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (_match, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`);
}

export function stripEmplCode(value: string): string {
  return value.replace(/^[A-Z]{1,4}\s+-\s+/, '');
}

function trimmed(value: string | undefined | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalNumber(value: string | number | undefined): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text === '') return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function buildSubmissionPayload(values: SubmissionFormValues): Record<string, unknown> {
  const payload: Record<string, unknown> = {};

  const lat = optionalNumber(values.lat);
  if (lat !== undefined) payload.lat = lat;
  const lon = optionalNumber(values.lon);
  if (lon !== undefined) payload.lon = lon;

  const species = trimmed(values.species);
  if (species) payload.species = species;
  const form = trimmed(values.form);
  if (form) payload.form = form;

  const commonName = trimmed(values.common_name);
  if (commonName) payload.common_name = commonName;
  const family = trimmed(values.family);
  if (family) payload.family = family;

  const height = optionalNumber(values.height_m);
  if (height !== undefined) payload.height_m = height;
  const dbh = optionalNumber(values.dbh_cm);
  if (dbh !== undefined) payload.dbh_cm = dbh;
  const trunk = optionalNumber(values.trunk_count);
  if (trunk !== undefined) payload.trunk_count = trunk;

  const estado = trimmed(values.estado);
  if (estado && estado !== 'Sin dato') payload.estado = estado;
  const riesgo = trimmed(values.riesgo);
  if (riesgo && riesgo !== 'Sin dato') payload.riesgo = riesgo;
  const empl = trimmed(values.empl);
  if (empl && empl !== 'Sin dato') payload.empl = empl;
  const barrio = trimmed(values.barrio);
  if (barrio) payload.barrio = barrio;

  const observedAt = trimmed(values.observed_at);
  if (observedAt) payload.observed_at = observedAt;
  const observationSource = trimmed(values.observation_source);
  if (observationSource) payload.observation_source = observationSource;
  const notes = trimmed(values.notes);
  if (notes) payload.notes = notes;

  const name = trimmed(values.contributor_name);
  const email = trimmed(values.contributor_email);
  if (name || email) {
    const contributor: Record<string, unknown> = {};
    if (name) contributor.name = name;
    if (email) contributor.email = email;
    contributor.privacy_consent = values.privacy_consent === true;
    payload.contributor = contributor;
  }

  payload.license_consent = true;
  return payload;
}

export function canonicalize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item === undefined ? null : item)).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
  }
  return 'null';
}

export function payloadFingerprint(payload: unknown): string {
  return canonicalize(payload);
}
