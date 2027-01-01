import { describe, expect, it } from 'vitest';
import {
  DUPLICATE_WARNING_METERS,
  ENUMS,
  KEY_REQUEST_EMAIL,
  UNIDENTIFIED_SPECIES,
  buildKeyRequestMailto,
  buildSubmissionPayload,
  cellFor,
  filterSpecies,
  findNearbyTrees,
  formatBarrioLabel,
  haversineMeters,
  isValidInvitationToken,
  neighborCells,
  normalizeInvitationCode,
  normalizeSearch,
  parseInvitationHash,
  payloadFingerprint,
  stripEmplCode,
  type SpeciesEntry,
} from '../../src/aportar-logic.ts';

describe('aportar grid helpers', () => {
  it('computes cells with floor(lat/0.0025)_floor(lon/0.0025)', () => {
    expect(cellFor(10.988814, -74.780664)).toBe('4395_-29913');
    expect(cellFor(10.99, -74.8)).toBe('4396_-29920');
    // negative longitude floors toward -infinity
    expect(cellFor(10.85, -74.95)).toBe('4340_-29980');
    expect(cellFor(Number.NaN, -74.8)).toBeNull();
    expect(cellFor(10.99, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('lists the 3x3 neighboring cells deterministically', () => {
    const cells = neighborCells('4395_-29913');
    expect(cells).toHaveLength(9);
    expect(new Set(cells).size).toBe(9);
    expect(cells).toContain('4395_-29913');
    expect(cells).toContain('4394_-29914');
    expect(cells).toContain('4396_-29912');
    expect(cells[0]).toBe('4394_-29914');
    expect(cells[8]).toBe('4396_-29912');
    expect(neighborCells('bad')).toEqual([]);
  });
});

describe('haversine and duplicate detection', () => {
  it('returns 0 for identical points and ~111.2 km per degree of latitude', () => {
    expect(haversineMeters(10.99, -74.8, 10.99, -74.8)).toBe(0);
    const oneDegree = haversineMeters(10, -74.8, 11, -74.8);
    expect(oneDegree).toBeGreaterThan(111_000);
    expect(oneDegree).toBeLessThan(111_400);
    expect(Number.isNaN(haversineMeters(Number.NaN, -74.8, 10.99, -74.8))).toBe(true);
  });

  it('flags trees within 3 m and ignores those farther away', () => {
    expect(DUPLICATE_WARNING_METERS).toBe(3);
    // ~1.11 m north of the candidate
    const within = { id: 'BAQ-1', lat: 10.99001, lon: -74.8, sp: 'Mangifera indica', cn: 'Mango' };
    // ~5.56 m north
    const outside = { id: 'BAQ-2', lat: 10.99005, lon: -74.8, sp: 'Tabebuia rosea', cn: 'Apamate' };
    // exactly 3 m north-ish: 0.000027 degrees ≈ 3.003 m (slightly over) use 0.000026 ≈ 2.89 m
    const almost = { id: 'BAQ-3', lat: 10.990026, lon: -74.8, sp: 'Sin identificar', cn: 'Sin identificar' };
    const nearby = findNearbyTrees([outside, within, almost], 10.99, -74.8, 3);
    expect(nearby.map((tree) => tree.id)).toEqual(['BAQ-1', 'BAQ-3']);
    expect(nearby[0].distanceMeters).toBeGreaterThan(1);
    expect(nearby[0].distanceMeters).toBeLessThan(1.2);
    expect(nearby.every((tree) => tree.distanceMeters <= 3)).toBe(true);
    expect(findNearbyTrees([closeAt(2.99)], 10.99, -74.8, 3)).toHaveLength(1);
    expect(findNearbyTrees([closeAt(3.05)], 10.99, -74.8, 3)).toHaveLength(0);
    expect(findNearbyTrees([{ id: 'bad', lat: 'x' }], 10.99, -74.8, 3)).toEqual([]);
  });

  function closeAt(meters: number) {
    // 1 degree latitude ≈ 111194.9 m under the helper's Earth radius
    const degrees = meters / (Math.PI * 6_371_000 / 180);
    return { id: `T-${meters}`, lat: 10.99 + degrees, lon: -74.8, sp: 'S', cn: 'C' };
  }
});

describe('buildSubmissionPayload', () => {
  it('builds a minimal valid body with license_consent always true', () => {
    const payload = buildSubmissionPayload({
      lat: '10.99',
      lon: '-74.8',
      species: 'Mangifera indica',
      form: 'Tree',
      license_consent: true,
    });
    expect(payload).toEqual({
      lat: 10.99,
      lon: -74.8,
      species: 'Mangifera indica',
      form: 'Tree',
      license_consent: true,
    });
  });

  it('omits empty fields and Sin dato enums', () => {
    const payload = buildSubmissionPayload({
      lat: '10.99',
      lon: '-74.8',
      species: 'Sin identificar',
      form: 'Shrub',
      common_name: '   ',
      family: '',
      height_m: '2.5',
      dbh_cm: '',
      trunk_count: '3',
      estado: 'Sin dato',
      riesgo: 'Sin dato',
      empl: 'Sin dato',
      barrio: 'Otro',
      observed_at: '  ',
      observation_source: '',
      notes: '  nota con espacios  ',
      contributor_name: '  ',
      contributor_email: '',
      privacy_consent: false,
      license_consent: true,
    });
    expect(payload).toEqual({
      lat: 10.99,
      lon: -74.8,
      species: 'Sin identificar',
      form: 'Shrub',
      height_m: 2.5,
      trunk_count: 3,
      barrio: 'Otro',
      notes: 'nota con espacios',
      license_consent: true,
    });
    expect(payload).not.toHaveProperty('estado');
    expect(payload).not.toHaveProperty('riesgo');
    expect(payload).not.toHaveProperty('empl');
    expect(payload).not.toHaveProperty('contributor');
    expect(payload).not.toHaveProperty('common_name');
    expect(payload).not.toHaveProperty('family');
  });

  it('includes estado/riesgo/empl when provided and contributor with privacy_consent when there is contact', () => {
    const payload = buildSubmissionPayload({
      lat: 10.99,
      lon: -74.8,
      species: 'Mangifera indica',
      form: 'Tree',
      estado: 'Sano',
      riesgo: 'ninguno',
      empl: 'AN - Anden',
      observed_at: '2026-12',
      observation_source: 'foto',
      contributor_name: ' Ana ',
      contributor_email: ' ana@example.com ',
      privacy_consent: true,
      license_consent: true,
    });
    expect(payload).toMatchObject({
      lat: 10.99,
      lon: -74.8,
      species: 'Mangifera indica',
      form: 'Tree',
      estado: 'Sano',
      riesgo: 'ninguno',
      empl: 'AN - Anden',
      observed_at: '2026-12',
      observation_source: 'foto',
      contributor: { name: 'Ana', email: 'ana@example.com', privacy_consent: true },
      license_consent: true,
    });
    const emailOnly = buildSubmissionPayload({
      lat: 10.99,
      lon: -74.8,
      species: 'Mangifera indica',
      form: 'Tree',
      contributor_email: 'ana@example.com',
      privacy_consent: true,
    });
    expect(emailOnly.contributor).toEqual({ email: 'ana@example.com', privacy_consent: true });
  });

  it('forces license_consent true and preserves privacy_consent boolean when contact is present', () => {
    const payload = buildSubmissionPayload({
      lat: 10.99,
      lon: -74.8,
      species: 'Mangifera indica',
      form: 'Tree',
      contributor_name: 'Ana',
      privacy_consent: false,
      license_consent: false,
    });
    expect(payload.license_consent).toBe(true);
    expect(payload.contributor).toEqual({ name: 'Ana', privacy_consent: false });
  });

  it('produces stable fingerprints independent of key order', () => {
    const a = buildSubmissionPayload({ lat: '10.99', lon: '-74.8', species: 'Mangifera indica', form: 'Tree' });
    const b = buildSubmissionPayload({
      form: 'Tree',
      species: 'Mangifera indica',
      lon: -74.8,
      lat: 10.99,
      license_consent: true,
    });
    expect(payloadFingerprint(a)).toBe(payloadFingerprint(b));
    const c = buildSubmissionPayload({ lat: '10.990001', lon: '-74.8', species: 'Mangifera indica', form: 'Tree' });
    expect(payloadFingerprint(c)).not.toBe(payloadFingerprint(a));
    expect(payloadFingerprint({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });

  it('exposes the catalog enums and display helpers', () => {
    expect(ENUMS.form).toEqual(['Tree', 'Palm', 'Shrub', 'Grass']);
    expect(ENUMS.estado).toContain('Sano');
    expect(ENUMS.riesgo).toEqual(['ninguno', 'moderado', 'severo']);
    expect(ENUMS.observation_source).toEqual(['campo', 'foto', 'vecino', 'otro']);
    expect(ENUMS.empl.length).toBeGreaterThan(0);
    expect(stripEmplCode('SCU - Sistema circulación urbana')).toBe('Sistema circulación urbana');
    expect(stripEmplCode('Sin código')).toBe('Sin código');
    expect(formatBarrioLabel('BARRIO ABAJO')).toBe('Barrio Abajo');
    expect(formatBarrioLabel('JOSE ANTONIO GALAN')).toBe('Jose Antonio Galan');
  });
});

describe('species combobox search', () => {
  const species: SpeciesEntry[] = [
    { name: 'Mangifera indica', common: 'Mango', family: 'Anacardiaceae', form: 'Tree' },
    { name: 'Rhizophora mangle', common: 'Mangle rojo', family: 'Rhizophoraceae', form: 'Tree' },
    { name: 'Cocos nucifera', common: 'Coco', family: 'Arecaceae', form: 'Palm' },
    { name: 'Attalea butyracea', common: 'Palma de vino', family: 'Arecaceae', form: 'Palm' },
    { name: 'Tabebuia rosea', common: 'Guayacán', family: 'Bignoniaceae', form: 'Tree' },
    { name: UNIDENTIFIED_SPECIES, common: UNIDENTIFIED_SPECIES, family: '', form: 'Tree' },
  ];

  it('normalizes accents, case and whitespace', () => {
    expect(normalizeSearch('  Guayacán   ROSEA ')).toBe('guayacan rosea');
    expect(normalizeSearch('MANGÍFERA ÍNDICA')).toBe('mangifera indica');
    expect(normalizeSearch('')).toBe('');
  });

  it('matches common, scientific and family names ignoring accents and case', () => {
    expect(filterSpecies(species, 'guayacan').map((s) => s.name)).toEqual(['Tabebuia rosea']);
    expect(filterSpecies(species, 'GUAYACÁN').map((s) => s.name)).toEqual(['Tabebuia rosea']);
    expect(filterSpecies(species, 'mangifera').map((s) => s.name)).toEqual(['Mangifera indica']);
    expect(filterSpecies(species, 'arecaceae').map((s) => s.name)).toEqual([
      'Cocos nucifera',
      'Attalea butyracea',
    ]);
    expect(filterSpecies(species, 'mangle rojo').map((s) => s.name)).toEqual(['Rhizophora mangle']);
  });

  it('ranks prefix matches before substring and family-only matches', () => {
    const list: SpeciesEntry[] = [
      { name: 'Xylosma palmae', common: 'Espino', family: 'Salicaceae', form: 'Tree' },
      { name: 'Cocos nucifera', common: 'Palma de coco', family: 'Arecaceae', form: 'Palm' },
      { name: 'Attalea butyracea', common: 'Palma de vino', family: 'Arecaceae', form: 'Palm' },
    ];
    expect(filterSpecies(list, 'palma').map((s) => s.name)).toEqual([
      'Cocos nucifera',
      'Attalea butyracea',
      'Xylosma palmae',
    ]);
    expect(filterSpecies(list, 'arecaceae').map((s) => s.name)).toEqual([
      'Cocos nucifera',
      'Attalea butyracea',
    ]);
  });

  it('honors the result limit and keeps empty-query catalog order', () => {
    expect(filterSpecies(species, '', 2).map((s) => s.name)).toEqual([
      'Mangifera indica',
      'Rhizophora mangle',
    ]);
    expect(filterSpecies(species, '', 0)).toEqual([]);
    expect(filterSpecies(species, 'palma', 1).map((s) => s.name)).toEqual(['Attalea butyracea']);
    expect(filterSpecies(species, 'zzz')).toEqual([]);
  });

  it('finds Sin identificar and allows it as the only fallback', () => {
    expect(filterSpecies(species, 'sin').map((s) => s.name)).toEqual([UNIDENTIFIED_SPECIES]);
    expect(filterSpecies(species, 'identificar').map((s) => s.name)).toEqual([UNIDENTIFIED_SPECIES]);
    expect(filterSpecies([species[5]], '').map((s) => s.name)).toEqual([UNIDENTIFIED_SPECIES]);
  });
});

describe('invitation link and email helpers', () => {
  const token = `${'a'.repeat(40)}Z_-`;

  it('validates invitation tokens (base64url, 43 chars)', () => {
    expect(token).toHaveLength(43);
    expect(isValidInvitationToken(token)).toBe(true);
    expect(isValidInvitationToken(`${'a'.repeat(42)}+`)).toBe(false);
    expect(isValidInvitationToken('a'.repeat(42))).toBe(false);
    expect(isValidInvitationToken('a'.repeat(44))).toBe(false);
    expect(isValidInvitationToken('')).toBe(false);
  });

  it('parses only valid invitacion tokens from the URL hash', () => {
    expect(parseInvitationHash(`#invitacion=${token}`)).toBe(token);
    expect(parseInvitationHash(`invitacion=${token}`)).toBe(token);
    expect(parseInvitationHash(`#invitacion=${token}&foo=bar`)).toBe(token);
    expect(parseInvitationHash('#invitacion=')).toBeNull();
    expect(parseInvitationHash('#otra=1')).toBeNull();
    expect(parseInvitationHash('')).toBeNull();
    expect(parseInvitationHash('#invitacion=short')).toBeNull();
    expect(parseInvitationHash(`#invitacion=${'a'.repeat(42)}+`)).toBeNull();
    expect(parseInvitationHash(`?invitacion=${token}`)).toBeNull();
  });

  it('normalizes manually entered invitation codes', () => {
    expect(normalizeInvitationCode(`  ${token}  `)).toBe(token);
    expect(normalizeInvitationCode('')).toBeNull();
    expect(normalizeInvitationCode('no-es-un-token')).toBeNull();
    expect(normalizeInvitationCode(`${token} extra`)).toBeNull();
  });

  it('builds a prefilled Spanish key-request mailto without secrets', () => {
    expect(KEY_REQUEST_EMAIL).toBe('william@wsalas.com');
    const mailto = buildKeyRequestMailto();
    expect(mailto.startsWith('mailto:william@wsalas.com?subject=')).toBe(true);
    expect(mailto).not.toContain('—');
    expect(mailto).not.toMatch(/aabq_|rct_|clave=/i);
    const [address, query] = mailto.slice('mailto:'.length).split('?');
    expect(address).toBe('william@wsalas.com');
    const params = new URLSearchParams(query);
    expect(params.get('subject')).toBe('Solicitud de clave de invitación para Arbolado Abierto BAQ');
    const body = params.get('body') ?? '';
    for (const field of ['Nombre:', 'Entidad o rol:', 'Uso previsto:', 'Volumen aproximado de aportes:']) {
      expect(body).toContain(field);
    }
    expect(buildKeyRequestMailto('otro@example.com').startsWith('mailto:otro@example.com?subject=')).toBe(true);
  });
});
