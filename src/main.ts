import '@fontsource-variable/fraunces';
import '@fontsource-variable/inter';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import { Map as MapLibreMap, Popup, type ExpressionSpecification, type LayerSpecification, type StyleSpecification } from 'maplibre-gl';
import type { FeatureCollection, Geometry } from 'geojson';
import { Trees3DLayer } from './trees3d';
import { currentTheme, initTheme, onThemeChange, type Theme } from './theme';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

initTheme();

const HOME = { center: [-74.7828, 10.9905] as [number, number], zoom: 15.5, pitch: 58, bearing: -24 };
const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
type MaskProps = { banda?: number; op?: number };
type MaskCollection = FeatureCollection<Geometry, MaskProps>;

const FILTERS_STORAGE_KEY = 'arbolado-abierto-baq:filtros:v1';

interface SavedFilters {
  layers: Record<string, boolean>;
  services: string[];
}

function getLayerInputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('input[data-layer]')];
}

function collectLayerState(): Record<string, boolean> {
  const state: Record<string, boolean> = {};
  for (const input of getLayerInputs()) {
    if (input.dataset.layer) state[input.dataset.layer] = input.checked;
  }
  return state;
}

function validateFilters(raw: unknown, validLayers: string[], validTags: string[]): SavedFilters | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { layers?: Record<string, unknown>; services?: unknown };
  if (!obj.layers || typeof obj.layers !== 'object') return null;
  const layers: Record<string, boolean> = {};
  for (const key of validLayers) layers[key] = obj.layers[key] !== false;
  const services = Array.isArray(obj.services)
    ? obj.services.filter((t): t is string => typeof t === 'string' && validTags.includes(t))
    : [];
  return { layers, services };
}

function readFiltersFromUrl(validLayers: string[], validTags: string[]): SavedFilters | null {
  const params = new URLSearchParams(window.location.search);
  if (!params.has('capas') && !params.has('servicios')) return null;
  const activeLayers = params.has('capas')
    ? new Set((params.get('capas') || '').split(',').map((x) => x.trim()).filter(Boolean))
    : new Set(validLayers);
  const layers: Record<string, boolean> = {};
  for (const key of validLayers) layers[key] = activeLayers.has(key);
  const services = params.has('servicios')
    ? (params.get('servicios') || '').split(',').map((x) => x.trim()).filter((x) => validTags.includes(x))
    : [];
  return { layers, services };
}

function readFiltersFromStorage(validLayers: string[], validTags: string[]): SavedFilters | null {
  try {
    const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) return null;
    return validateFilters(JSON.parse(raw), validLayers, validTags);
  } catch {
    return null;
  }
}

function saveFilters(layers: Record<string, boolean>, services: string[]) {
  try {
    localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify({ layers, services }));
  } catch {
    // storage may be unavailable (private mode); URL remains the source of truth
  }
  const params = new URLSearchParams(window.location.search);
  const allOn = Object.values(layers).every(Boolean);
  if (allOn && services.length === 0) {
    params.delete('capas');
    params.delete('servicios');
  } else {
    params.set('capas', Object.entries(layers).filter(([, on]) => on).map(([key]) => key).join(','));
    if (services.length) params.set('servicios', services.join(','));
    else params.delete('servicios');
  }
  const query = params.toString().replace(/%2C/g, ',');
  const next = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', next);
}

interface ContextMeta {
  barrio: string;
  localidad: string;
  areaHa: number;
  verde: number;
  agua: number;
}

interface CensusMeta {
  cobertura?: { areaHa?: number };
}

interface SpeciesEntry {
  name: string;
  slug: string;
  model: string;
  common?: string | null;
  family?: string;
  genus?: string;
  abundance: number;
  origin?: string;
  form?: string;
  leaf?: string;
  matHeightM?: number | null;
  services?: {
    tags?: string[];
    food?: string | null;
    shade?: string;
    foliage?: string | null;
    native?: boolean;
    pollinators?: string[];
    dispersal?: string[];
  };
}

interface CensusCompact {
  count: number;
  dict: {
    sp: string[];
    estado: string[];
    riesgo: string[];
    empl: string[];
    barrio: string[];
  };
  lat: number[];
  lon: number[];
  sp: number[];
  h: (number | null)[];
  dbh: (number | null)[];
  trunk: (number | null)[];
  estado: number[];
  riesgo: number[];
  empl: number[];
  barrio: number[];
}

const RISK_ES: Record<string, string> = { ninguno: 'Ninguno', moderado: 'Moderado', severo: 'Severo', sin_dato: 'Sin dato' };

const MODELS_WITH_ISO_PREVIEW = new Set([
  'adonidia_merrillii',
  'roystonea_regia',
  'plumeria_obtusa',
  'gliricidia_sepium',
  'mangifera_indica',
  'azadirachta_indica',
  'plectrocarpa_arborea',
  'guaiacum_officinale',
  'ficus_benjamina',
  'tabebuia_rosea',
  'terminalia_catappa',
  'ceiba_pentandra',
]);
const FALLBACK_PREVIEW = 'generico_redondo';
const numberFmt = new Intl.NumberFormat('es-CO');
const FORM_ES: Record<string, string> = { Tree: 'Árbol', Palm: 'Palmera', Shrub: 'Arbusto', Grass: 'Herbácea' };
const ORIGIN_ES: Record<string, string> = { Native: 'Nativa', Exotic: 'Exótica', Unknown: 'Sin dato' };

function setLoading(text: string) {
  const el = document.getElementById('loading-text');
  if (el) el.textContent = text;
}

type StylePaint = Record<string, unknown>;
type PaintProperty = Parameters<MapLibreMap['setPaintProperty']>[1];
type PaintValue = Parameters<MapLibreMap['setPaintProperty']>[2];

async function loadStyle(): Promise<StyleSpecification | null> {
  try {
    const res = await fetch(STYLE_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const style = (await res.json()) as StyleSpecification;
    retintLight(style);
    return style;
  } catch (err) {
    console.warn('Estilo base sin personalizar; se usa Liberty directo.', err);
    return null;
  }
}

/** Warm-paper palette so OpenFreeMap matches the Arbolado Abierto BAQ light theme. */
function retintLight(style: StyleSpecification) {
  const find = (id: string) => style.layers.find((l) => l.id === id);
  const paint = (id: string, patch: Record<string, unknown>) => {
    const layer = find(id);
    if (!layer || !('paint' in layer) || !layer.paint) return;
    Object.assign(layer.paint, patch);
  };

  paint('background', { 'background-color': '#f0eadc' });
  paint('park', { 'fill-color': '#cfe1bf', 'fill-opacity': 0.72 });
  paint('water', { 'fill-color': '#93c4c7' });
  paint('waterway_river', { 'line-color': '#93c4c7' });
  paint('waterway_other', { 'line-color': '#a7cfd1' });
  paint('landcover_wood', { 'fill-color': '#b9d3ad', 'fill-opacity': 0.55 });
  paint('landcover_grass', { 'fill-color': '#d5e5c6', 'fill-opacity': 0.38 });
  paint('landuse_residential', {
    'fill-color': ['interpolate', ['linear'], ['zoom'], 9, 'hsla(38, 30%, 88%, 0.7)', 12, 'hsla(38, 34%, 90%, 0.5)'],
  });
  paint('building', {
    'fill-color': '#e9e1d2',
    'fill-outline-color': ['interpolate', ['linear'], ['zoom'], 13, 'hsla(35, 12%, 80%, 0.25)', 14, 'hsl(35, 12%, 80%)'],
  });
  paint('building-3d', {
    'fill-extrusion-color': '#e9e1d2',
    'fill-extrusion-height': [
      'interpolate',
      ['linear'],
      ['zoom'],
      13,
      0,
      13.7,
      ['get', 'render_height'],
    ] as unknown as ExpressionSpecification,
    'fill-extrusion-opacity': 0.9,
  });
  paint('road_minor', { 'line-color': '#fdfaf3' });
  paint('road_secondary_tertiary', { 'line-color': '#f3e3bd' });
  paint('road_trunk_primary', { 'line-color': '#eed8a4' });
  paint('road_motorway', { 'line-color': '#e8c28c' });
  paint('road_motorway_link', { 'line-color': '#e8c28c' });
  paint('road_link', { 'line-color': '#f3e3bd' });
  paint('road_area_pattern', { 'fill-color': '#e8e0d1' });

  // Slightly warmer building tones inside components that reference them.
  for (const layer of style.layers) {
    if (!('paint' in layer) || !layer.paint) continue;
    const p = layer.paint as Record<string, unknown>;
    if (layer.type === 'fill-extrusion' && layer.id !== 'building-3d') {
      if (typeof p['fill-extrusion-color'] === 'string') p['fill-extrusion-color'] = '#e9e1d2';
    }
  }
}

/** Night palette for the Liberty style: same layer roles, forest-ink tones and legible labels. */
function darkPaintForLayer(layer: LayerSpecification): StylePaint {
  const paint = ('paint' in layer && layer.paint ? layer.paint : {}) as StylePaint;
  const patch: StylePaint = {};
  const set = (prop: string, value: unknown) => {
    if (prop in paint) patch[prop] = value;
  };
  const id = layer.id;

  switch (id) {
    case 'background':
      set('background-color', '#101713');
      break;
    case 'park':
      set('fill-color', '#1c372a');
      set('fill-opacity', 0.72);
      break;
    case 'park_outline':
      set('line-color', 'rgba(56, 96, 72, 0.55)');
      break;
    case 'landcover_wood':
      set('fill-color', '#1d3a2a');
      set('fill-opacity', 0.55);
      break;
    case 'landcover_grass':
      set('fill-color', '#234330');
      set('fill-opacity', 0.36);
      break;
    case 'landcover_sand':
      set('fill-color', '#3a3524');
      break;
    case 'landuse_residential':
      set('fill-color', [
        'interpolate',
        ['linear'],
        ['zoom'],
        9,
        'hsla(150, 18%, 11%, 0.72)',
        12,
        'hsla(150, 20%, 12%, 0.5)',
      ]);
      break;
    case 'landuse_pitch':
    case 'landuse_track':
      set('fill-color', '#1c3428');
      break;
    case 'landuse_cemetery':
      set('fill-color', '#213b2c');
      break;
    case 'landuse_hospital':
      set('fill-color', '#24302b');
      break;
    case 'landuse_school':
      set('fill-color', '#253a2d');
      break;
    case 'water':
    case 'waterway_river':
      set('fill-color', '#1a4b56');
      set('line-color', '#1a4b56');
      break;
    case 'waterway_other':
    case 'waterway_tunnel':
      set('line-color', '#245b66');
      break;
    case 'aeroway_fill':
      set('fill-color', '#1c2923');
      break;
    case 'aeroway_runway':
    case 'aeroway_taxiway':
      set('line-color', '#2e4037');
      break;
    case 'building':
      set('fill-color', '#24342c');
      set('fill-outline-color', [
        'interpolate',
        ['linear'],
        ['zoom'],
        13,
        'hsla(150, 12%, 55%, 0.28)',
        14,
        'hsl(150, 12%, 38%)',
      ]);
      break;
    case 'building-3d':
      set('fill-extrusion-color', '#24342c');
      set('fill-extrusion-opacity', 0.9);
      break;
    case 'road_area_pattern':
      set('fill-color', '#1c2923');
      break;
    case 'boundary_3':
      set('line-color', '#34463c');
      break;
    case 'boundary_2':
    case 'boundary_disputed':
      set('line-color', '#5a6c61');
      break;
    case 'waterway_line_label':
      set('text-color', '#79b8cc');
      set('text-halo-color', 'rgba(8, 18, 20, 0.8)');
      break;
    case 'water_name_point_label':
    case 'water_name_line_label':
      set('text-color', '#8fc7d6');
      set('text-halo-color', 'rgba(8, 18, 20, 0.8)');
      break;
    case 'poi_transit':
      set('text-color', '#9dc2dd');
      set('text-halo-color', '#101713');
      break;
    case 'highway-name-path':
      set('text-color', '#8e9e92');
      set('text-halo-color', '#101713');
      break;
    case 'highway-name-minor':
    case 'highway-name-major':
      set('text-color', '#9eada2');
      break;
    case 'label_other':
    case 'label_state':
      set('text-color', '#c2ccc1');
      set('text-halo-color', '#101713');
      break;
    case 'label_village':
    case 'label_town':
    case 'label_city':
    case 'label_city_capital':
    case 'label_country_1':
    case 'label_country_2':
    case 'label_country_3':
      set('text-color', '#f1eadc');
      set('text-halo-color', '#0c120f');
      break;
  }

  if (id.endsWith('_casing')) {
    set('line-color', '#0a100d');
  } else if (/^(tunnel|road|bridge)_/.test(id)) {
    const tunnel = id.startsWith('tunnel_');
    if (id.includes('rail')) set('line-color', tunnel ? '#26352e' : '#2c3d34');
    else if (id.endsWith('_motorway') || id.endsWith('_motorway_link')) set('line-color', tunnel ? '#4a3d2a' : '#6a5335');
    else if (id.endsWith('_trunk_primary')) set('line-color', tunnel ? '#3d3627' : '#574a33');
    else if (id.endsWith('_secondary_tertiary') || id.endsWith('_link')) set('line-color', tunnel ? '#34342a' : '#46402f');
    else if (id.endsWith('_minor') || id.endsWith('_street')) set('line-color', tunnel ? '#22322a' : '#2c3d34');
    else set('line-color', tunnel ? '#1d2b24' : '#22312a');
  }

  if (layer.type === 'fill-extrusion' && id !== 'building-3d' && typeof paint['fill-extrusion-color'] === 'string') {
    patch['fill-extrusion-color'] = '#24342c';
  }
  if (id === 'airport' || (layer.type === 'symbol' && id.startsWith('poi_'))) {
    set('text-color', '#a9b8ad');
    set('text-halo-color', '#101713');
  }

  return patch;
}

function applyDarkToStyle(style: StyleSpecification, theme: Theme): StyleSpecification {
  if (theme !== 'dark') return style;
  for (const layer of style.layers) {
    if (!('paint' in layer) || !layer.paint) continue;
    Object.assign(layer.paint, darkPaintForLayer(layer));
  }
  return style;
}

/** Switches base style layers live, restoring the light values stored in `baseStyle`. */
function applyBaseTheme(map: MapLibreMap, baseStyle: StyleSpecification, theme: Theme) {
  for (const layer of baseStyle.layers) {
    if (!('paint' in layer) || !layer.paint || !map.getLayer(layer.id)) continue;
    const light = layer.paint as StylePaint;
    const dark = darkPaintForLayer(layer);
    for (const prop of Object.keys(dark)) {
      map.setPaintProperty(
        layer.id,
        prop as PaintProperty,
        (theme === 'dark' ? dark[prop] : light[prop]) as PaintValue
      );
    }
  }
}

/** Census, context and mask layers that sit on top of the base style. */
function applyPilotTheme(map: MapLibreMap, theme: Theme) {
  const dark = theme === 'dark';
  const set = (id: string, prop: PaintProperty, value: unknown) => {
    if (map.getLayer(id)) map.setPaintProperty(id, prop, value as PaintValue);
  };

  set('pilot-barrio-fill', 'fill-color', dark ? '#84c99d' : '#2f6b4a');
  set('pilot-barrio-fill', 'fill-opacity', dark ? 0.1 : 0.07);
  set(
    'pilot-verde-fill',
    'fill-color',
    dark
      ? ['match', ['get', 'capa'], 'Corredor verde', '#4c8f63', '#3c7c5c']
      : ['match', ['get', 'capa'], 'Corredor verde', '#7fb069', '#5f9a66']
  );
  set('pilot-verde-fill', 'fill-opacity', dark ? 0.6 : 0.55);
  set('pilot-verde-fill', 'fill-outline-color', dark ? 'rgba(132, 201, 157, 0.55)' : 'rgba(47, 107, 74, 0.45)');
  set('pilot-agua-fill', 'fill-color', dark ? '#2b6d79' : '#7fb6bb');
  set('pilot-agua-fill', 'fill-opacity', dark ? 0.82 : 0.75);
  set('pilot-agua-fill', 'fill-outline-color', dark ? 'rgba(130, 205, 215, 0.5)' : 'rgba(56, 120, 128, 0.5)');
  set('pilot-barrio-outline', 'line-color', dark ? '#93d6ac' : '#1f5138');

  for (const layer of map.getStyle()?.layers ?? []) {
    if (layer.id.startsWith('pilot-mask-fuera-')) {
      map.setPaintProperty(layer.id, 'fill-color', dark ? '#070b09' : '#767c78');
    }
  }

  set('trees-census', 'circle-stroke-color', dark ? '#0e1612' : '#fbf7ee');
  set(
    'trees-census',
    'circle-color',
    dark
      ? ['match', ['get', 'form'], 'Palm', '#3aa99b', 'Shrub', '#d7a34c', 'Grass', '#a8bb63', '#63b586']
      : ['match', ['get', 'form'], 'Palm', '#1f7a6e', 'Shrub', '#c08a34', 'Grass', '#8a9a4c', '#2f6b4a']
  );
  set('trees-census', 'circle-opacity', dark ? 0.95 : 0.92);
}

function buildTreeFeatures(census: CensusCompact, speciesByName: Map<string, SpeciesEntry>): FeatureCollection {
  const features = new Array(census.count);
  for (let i = 0; i < census.count; i++) {
    const sp = census.dict.sp[census.sp[i]] ?? '';
    const info = speciesByName.get(sp);
    features[i] = {
      type: 'Feature',
      properties: {
        sp,
        cn: info?.common ?? (sp === 'Sin identificar' ? 'Sin identificar' : sp),
        family: info?.family ?? '',
        form: info?.form ?? 'Tree',
        origin: info?.origin ?? 'Unknown',
        h: census.h[i],
        dbh: census.dbh[i],
        trunk: census.trunk[i],
        estado: census.dict.estado[census.estado[i]] ?? '',
        riesgo: census.dict.riesgo[census.riesgo[i]] ?? '',
        empl: census.dict.empl[census.empl[i]] ?? '',
        barrio: census.dict.barrio[census.barrio[i]] ?? '',
      },
      geometry: { type: 'Point', coordinates: [census.lon[i], census.lat[i]] },
    };
  }
  return { type: 'FeatureCollection', features };
}

function addContextLayers(
  map: MapLibreMap,
  meta: ContextMeta,
  mask: MaskCollection,
  census: CensusCompact,
  species: SpeciesEntry[]
): Trees3DLayer {
  const beforeBase = map.getLayer('tunnel_motorway_link_casing') ? 'tunnel_motorway_link_casing' : undefined;
  const beforeLabels = map.getLayer('waterway_line_label') ? 'waterway_line_label' : undefined;

  const speciesByName = new Map(species.map((entry) => [entry.name, entry]));
  map.addSource('barrio', { type: 'geojson', data: '/context/barrio_abajo.geojson' });
  map.addSource('verde', { type: 'geojson', data: '/context/verde.geojson' });
  map.addSource('agua', { type: 'geojson', data: '/context/agua.geojson' });
  map.addSource('trees', { type: 'geojson', data: buildTreeFeatures(census, speciesByName) });

  const layers: LayerSpecification[] = [
    {
      id: 'pilot-barrio-fill',
      type: 'fill',
      source: 'barrio',
      paint: { 'fill-color': '#2f6b4a', 'fill-opacity': 0.07 },
    },
    {
      id: 'pilot-verde-fill',
      type: 'fill',
      source: 'verde',
      paint: {
        'fill-color': ['match', ['get', 'capa'], 'Corredor verde', '#7fb069', '#5f9a66'],
        'fill-opacity': 0.55,
        'fill-outline-color': 'rgba(47, 107, 74, 0.45)',
      },
    },
    {
      id: 'pilot-agua-fill',
      type: 'fill',
      source: 'agua',
      paint: { 'fill-color': '#7fb6bb', 'fill-opacity': 0.75, 'fill-outline-color': 'rgba(56, 120, 128, 0.5)' },
    },
  ];
  for (const layer of layers) map.addLayer(layer, beforeBase);

  // Gray-out mask: territory outside the enclosure of areas with tree records.
  // One constant-opacity fill layer per concentric band keeps the soft edge on the
  // plain fill path (no data-driven fill-opacity or disabled antialiasing), so it
  // renders consistently in Chromium and Firefox/Zen.
  map.addSource('mask-fuera', { type: 'geojson', data: mask });
  const bands = mask.features
    .map((feature) => ({
      banda: Number(feature.properties?.banda),
      op: Number(feature.properties?.op),
    }))
    .filter((band) => Number.isFinite(band.banda) && Number.isFinite(band.op))
    .sort((a, b) => a.banda - b.banda);
  for (const band of bands) {
    map.addLayer(
      {
        id: `pilot-mask-fuera-${band.banda}`,
        type: 'fill',
        source: 'mask-fuera',
        filter: ['==', ['get', 'banda'], band.banda],
        paint: { 'fill-color': '#767c78', 'fill-opacity': band.op },
      },
      beforeLabels
    );
  }

  map.addLayer(
    {
      id: 'pilot-barrio-outline',
      type: 'line',
      source: 'barrio',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#1f5138',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.4, 15, 3, 18, 5],
        'line-opacity': 0.95,
      },
    },
    beforeLabels
  );

  // 3D trees first, census dots on top so every tree stays visible and clickable.
  const trees3d = new Trees3DLayer();
  map.addLayer(trees3d, beforeLabels);

  map.addLayer(
    {
      id: 'trees-census',
      type: 'circle',
      source: 'trees',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 13, 1.4, 15, 2.5, 17, 4.6, 19, 7.2],
        'circle-color': [
          'match',
          ['get', 'form'],
          'Palm',
          '#1f7a6e',
          'Shrub',
          '#c08a34',
          'Grass',
          '#8a9a4c',
          '#2f6b4a',
        ],
        'circle-stroke-color': '#fbf7ee',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 13, 0.5, 17, 1.2],
        'circle-opacity': 0.92,
      },
    },
    beforeLabels
  );

  bindLayerPopups(map);
  void meta;
  return trees3d;
}

function bindLayerPopups(map: MapLibreMap) {
  const interactive = ['pilot-verde-fill', 'pilot-agua-fill', 'trees-census'];
  const popup = new Popup({ closeButton: false, offset: 12, maxWidth: '300px' });

  for (const id of interactive) {
    map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', id, () => {
      map.getCanvas().style.cursor = '';
      popup.remove();
    });
    map.on('click', id, (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = f.properties as Record<string, string | number | null>;
      let html = '';
      if (id === 'pilot-verde-fill') {
        html = `<strong>${escapeHtml(String(p.nombre || 'Zona verde'))}</strong><br /><span>${escapeHtml(
          String(p.capa || '')
        )}${p.tipo ? `, ${escapeHtml(String(p.tipo))}` : ''}</span>`;
      } else if (id === 'pilot-agua-fill') {
        html = `<strong>${escapeHtml(String(p.nombre || 'Cuerpo de agua'))}</strong>`;
      } else if (id === 'trees-census') {
        const lines: string[] = [`<strong><em>${escapeHtml(String(p.sp || 'Sin especie'))}</em></strong>`];
        if (p.cn && p.cn !== p.sp) lines.push(`<span>${escapeHtml(String(p.cn))}</span>`);
        const metaBits: string[] = [];
        if (p.form) metaBits.push(FORM_ES[String(p.form)] || String(p.form));
        if (p.origin && p.origin !== 'Unknown') metaBits.push(ORIGIN_ES[String(p.origin)] || String(p.origin));
        if (p.family) metaBits.push(escapeHtml(String(p.family)));
        if (metaBits.length) lines.push(`<span>${metaBits.join(', ')}</span>`);
        const sizeBits: string[] = [];
        if (p.h != null) sizeBits.push(`Altura ~${p.h} m`);
        if (p.dbh != null) sizeBits.push(`DAP ${p.dbh} cm`);
        if (sizeBits.length) lines.push(`<span>${sizeBits.join(', ')}</span>`);
        const healthBits: string[] = [];
        if (p.estado) healthBits.push(`Estado: ${escapeHtml(String(p.estado))}`);
        if (p.riesgo && p.riesgo !== 'sin_dato') {
          healthBits.push(`Riesgo: ${escapeHtml(RISK_ES[String(p.riesgo)] || String(p.riesgo))}`);
        }
        if (healthBits.length) lines.push(`<span>${healthBits.join(', ')}</span>`);
        const placeBits: string[] = [];
        if (p.barrio) placeBits.push(displayBarrio(String(p.barrio)));
        if (p.empl) placeBits.push(displayEmpl(String(p.empl)));
        if (placeBits.length) lines.push(`<span>${escapeHtml(placeBits.join(', '))}</span>`);
        html = lines.join('<br />');
      }
      popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
    });
  }
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function displayBarrio(value: string) {
  const minor = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e']);
  return value
    .toLowerCase()
    .split(/\s+/)
    .map((word, i) =>
      i > 0 && minor.has(word) ? word : word.replace(/^[a-záéíóúüñ]/, (ch) => ch.toUpperCase())
    )
    .join(' ');
}

function displayEmpl(value: string) {
  return value.replace(/^[A-Za-z]+ - /, '');
}

async function boot() {
  const [meta, censusMeta, speciesFile, mask, census] = await Promise.all([
    fetch('/context/meta.json').then((r) => r.json()) as Promise<ContextMeta>,
    fetch('/censo/meta.json').then((r) => r.json()) as Promise<CensusMeta>,
    fetch('/censo/species.json').then((r) => r.json()) as Promise<{ species?: SpeciesEntry[] }>,
    fetch('/context/mask_fuera_cobertura.geojson').then((r) => r.json()) as Promise<MaskCollection>,
    fetch('/censo/trees.json').then((r) => r.json()) as Promise<CensusCompact>,
  ]);
  const species = speciesFile.species ?? [];
  const layerInputs = getLayerInputs();
  const validLayerKeys = layerInputs.map((input) => input.dataset.layer!).filter(Boolean);
  const validServiceTags = SERVICE_TAGS.map((entry) => entry.tag);
  let currentServices: string[] = [];
  const savedFilters =
    readFiltersFromUrl(validLayerKeys, validServiceTags) ??
    readFiltersFromStorage(validLayerKeys, validServiceTags);
  if (savedFilters) {
    for (const input of layerInputs) {
      const key = input.dataset.layer;
      if (key && key in savedFilters.layers) input.checked = savedFilters.layers[key];
    }
    currentServices = savedFilters.services;
  }
  $('count-trees').textContent = numberFmt.format(census.count);
  const areaHa = Math.round(censusMeta.cobertura?.areaHa ?? 0);
  $('panel-coverage').textContent =
    `${numberFmt.format(census.count)} árboles y ${species.length} especies en cerca de ${numberFmt.format(areaHa)} ha ` +
    'con datos de fuentes confiables para la clasificación taxonómica y el registro georreferenciado.';
  $('count-verde').textContent = String(meta.verde);
  $('count-agua').textContent = String(meta.agua);
  setupCatalog(species);
  setupPanelToggle();

  setLoading('Cargando el estilo del mapa…');
  const baseStyle = await loadStyle();
  const style = baseStyle ? applyDarkToStyle(structuredClone(baseStyle), currentTheme()) : STYLE_URL;

  const map = new MapLibreMap({
    container: 'map',
    style,
    center: HOME.center,
    zoom: HOME.zoom,
    pitch: HOME.pitch,
    bearing: HOME.bearing,
    maxPitch: 75,
    minZoom: 11,
    maxZoom: 19,
    attributionControl: { compact: true },
  });

  map.on('error', (e) => console.warn('Mapa:', e?.error?.message ?? String(e)));

  let trees3d: Trees3DLayer | null = null;
  let mapReady = false;
  const trees3dInput = document.querySelector<HTMLInputElement>('input[data-layer="arboles3d"]');

  onThemeChange((theme) => {
    if (!mapReady) return;
    if (baseStyle) applyBaseTheme(map, baseStyle, theme);
    applyPilotTheme(map, theme);
    trees3d?.setTheme(theme);
  });

  const setLayerVisibility = (layer: string, visible: boolean) => {
    const vis = visible ? 'visible' : 'none';
    if (layer === 'arboles') safeSet(map, 'trees-census', 'visibility', vis);
    if (layer === 'arboles3d') trees3d?.setVisible(visible);
    if (layer === 'verde') safeSet(map, 'pilot-verde-fill', 'visibility', vis);
    if (layer === 'agua') safeSet(map, 'pilot-agua-fill', 'visibility', vis);
    if (layer === 'barrio') {
      safeSet(map, 'pilot-barrio-fill', 'visibility', vis);
      safeSet(map, 'pilot-barrio-outline', 'visibility', vis);
    }
    if (layer === 'edificios') {
      safeSet(map, 'building', 'visibility', vis);
      safeSet(map, 'building-3d', 'visibility', vis);
    }
  };

  const persistCurrentFilters = () => {
    saveFilters(collectLayerState(), currentServices);
  };

  map.on('load', () => {
    mapReady = true;
    const theme = currentTheme();
    if (baseStyle) applyBaseTheme(map, baseStyle, theme);
    trees3d = addContextLayers(map, meta, mask, census, species);
    applyPilotTheme(map, theme);
    trees3d.setTheme(theme);
    for (const input of layerInputs) {
      setLayerVisibility(input.dataset.layer!, input.checked);
    }
    trees3d.setVisible(trees3dInput?.checked ?? true);
    trees3d.onReady = ({ withModel }) => {
      const el = document.getElementById('count-3d');
      if (el) el.textContent = numberFmt.format(withModel);
    };
    setupServiceFilters(species, census.count, map, () => trees3d, currentServices, (tags) => {
      currentServices = tags;
      persistCurrentFilters();
    });
    const loading = $('loading');
    loading.classList.add('loading--done');
    window.setTimeout(() => loading.remove(), 800);
  });

  map.on('style.load', () => {
    // no-op: se usa para depuración visual del estilo
  });

  // capas conmutables
  layerInputs.forEach((input) => {
    input.addEventListener('change', () => {
      setLayerVisibility(input.dataset.layer!, input.checked);
      persistCurrentFilters();
    });
  });

  $('btn-3d').addEventListener('click', () => {
    map.easeTo({ pitch: HOME.pitch, bearing: HOME.bearing, duration: 900 });
  });
  $('btn-top').addEventListener('click', () => {
    map.easeTo({ pitch: 0, bearing: 0, duration: 900 });
  });
  $('btn-reset').addEventListener('click', () => {
    map.flyTo({
      center: HOME.center,
      zoom: HOME.zoom,
      pitch: HOME.pitch,
      bearing: HOME.bearing,
      duration: 1400,
      essential: true,
    });
  });

  // Pausa el render cuando la pestaña queda oculta (ahorro de batería)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) map.stop();
  });
}

function setupPanelToggle() {
  const panel = $('panel');
  const toggle = $<HTMLButtonElement>('panel-toggle');
  const mq = window.matchMedia('(max-width: 760px)');
  let collapsed = mq.matches;

  const apply = () => {
    const isCollapsed = mq.matches && collapsed;
    panel.classList.toggle('panel--collapsed', isCollapsed);
    toggle.setAttribute('aria-expanded', String(!isCollapsed));
  };

  toggle.addEventListener('click', () => {
    if (!mq.matches) return;
    collapsed = !collapsed;
    apply();
  });

  mq.addEventListener('change', () => {
    if (mq.matches) {
      collapsed = true;
      apply();
    } else {
      panel.classList.remove('panel--collapsed');
      toggle.setAttribute('aria-expanded', 'true');
    }
  });

  apply();
}

interface ServiceTagOption {
  tag: string;
  cls: string;
}

const SERVICE_TAGS: ServiceTagOption[] = [
  { tag: 'Frutal', cls: 'food' },
  { tag: 'Sombra alta', cls: 'shade' },
  { tag: 'Sombra media', cls: 'shade' },
  { tag: 'Perenne', cls: 'foliage' },
  { tag: 'Caducifolio', cls: 'foliage' },
  { tag: 'Semicaducifolio', cls: 'foliage' },
  { tag: 'Nativa', cls: 'native' },
  { tag: 'Exótica', cls: 'exotic' },
  { tag: 'Medicinal', cls: 'medicinal' },
  { tag: 'Ornamental', cls: 'ornamental' },
  { tag: 'Maderable', cls: 'neutral' },
  { tag: 'Invasora', cls: 'warning' },
];

function setupServiceFilters(
  species: SpeciesEntry[],
  totalCount: number,
  map: MapLibreMap,
  getTrees3d: () => Trees3DLayer | null,
  initialServices: string[],
  onChange: (tags: string[]) => void
) {
  const container = $('service-chips');
  const statusEl = $('filter-status');
  const summaryEl = $('filter-summary');
  const clearBtn = $<HTMLButtonElement>('filter-clear');
  const badge = $('panel-active-count');
  const countTrees = $('count-trees');
  const active = new Set<string>(initialServices);

  const tagsWithData = SERVICE_TAGS.filter(({ tag }) => species.some((s) => (s.services?.tags ?? []).includes(tag)));
  for (const tag of [...active]) {
    if (!tagsWithData.some((entry) => entry.tag === tag)) active.delete(tag);
  }
  container.innerHTML = tagsWithData
    .map(({ tag, cls }) => {
      const matches = species.filter((s) => (s.services?.tags ?? []).includes(tag));
      const individuals = matches.reduce((sum, s) => sum + (s.abundance || 0), 0);
      const title = `${matches.length} especies, ${numberFmt.format(individuals)} individuos`;
      return `<button type="button" class="chip chip--${cls}" data-tag="${tag}" aria-pressed="false" title="${title}">${tag}</button>`;
    })
    .join('');
  container.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => {
    chip.setAttribute('aria-pressed', String(active.has(chip.dataset.tag!)));
  });

  const syncBadge = () => {
    badge.hidden = active.size === 0;
    badge.textContent = String(active.size);
  };

  const apply = () => {
    const isFiltered = active.size > 0;
    const matched = isFiltered
      ? species.filter((s) => [...active].every((tag) => (s.services?.tags ?? []).includes(tag)))
      : species;
    const names = matched.map((s) => s.name);
    const total = isFiltered
      ? matched.reduce((sum, s) => sum + (s.abundance || 0), 0)
      : totalCount;

    const expression =
      isFiltered && names.length
        ? (['in', ['get', 'sp'], ['literal', names]] as unknown as ExpressionSpecification)
        : (['==', ['get', 'sp'], ''] as unknown as ExpressionSpecification);
    if (map.getLayer('trees-census')) {
      map.setFilter('trees-census', isFiltered ? expression : null);
    }
    getTrees3d()?.setSpeciesFilter(isFiltered ? names : null);

    countTrees.textContent = numberFmt.format(total);
    statusEl.hidden = !isFiltered;
    summaryEl.textContent = `${numberFmt.format(total)} árboles, ${matched.length} especies`;
    syncBadge();
  };

  container.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const tag = chip.dataset.tag!;
      const pressed = chip.getAttribute('aria-pressed') === 'true';
      if (pressed) {
        active.delete(tag);
        chip.setAttribute('aria-pressed', 'false');
      } else {
        active.add(tag);
        chip.setAttribute('aria-pressed', 'true');
      }
      onChange([...active]);
      apply();
    });
  });

  clearBtn.addEventListener('click', () => {
    active.clear();
    container.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => chip.setAttribute('aria-pressed', 'false'));
    onChange([]);
    apply();
  });

  apply();
}

function setupCatalog(species: SpeciesEntry[]) {
  const drawer = $('catalog-drawer');
  const backdrop = $('drawer-backdrop');
  const toggleBtn = $<HTMLButtonElement>('catalog-toggle');
  const closeBtn = $<HTMLButtonElement>('catalog-close');
  const filterInput = $<HTMLInputElement>('catalog-filter');
  const list = $('catalog-list');
  const moreBtn = $<HTMLButtonElement>('catalog-more');
  const countEl = $('catalog-count');
  const summaryEl = $('catalog-summary');
  const PAGE_SIZE = 20;
  let shown = PAGE_SIZE;

  const total = species.reduce((sum, s) => sum + (s.abundance || 0), 0);
  countEl.textContent = String(species.length);

  const updateSummary = (filtered: SpeciesEntry[] | null) => {
    const count = filtered ? filtered.length : species.length;
    const individuals = filtered ? filtered.reduce((sum, s) => sum + (s.abundance || 0), 0) : total;
    summaryEl.innerHTML = `<span>${count} especies</span> <span>${numberFmt.format(individuals)} individuos${filtered ? '' : ' identificados'}</span>`;
  };
  updateSummary(null);

  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const tagClass = (tag: string) => {
    if (tag === 'Frutal' || tag === 'Alimenticia') return 'food';
    if (tag.startsWith('Sombra')) return 'shade';
    if (tag === 'Perenne' || tag === 'Caducifolio' || tag === 'Semicaducifolio') return 'foliage';
    if (tag === 'Nativa') return 'native';
    if (tag === 'Exótica') return 'exotic';
    if (tag === 'Medicinal') return 'medicinal';
    if (tag === 'Ornamental') return 'ornamental';
    if (tag === 'Invasora') return 'warning';
    return 'neutral';
  };

  const render = () => {
    const q = norm(filterInput.value.trim());
    const visible = q
      ? species.filter((s) =>
          norm(`${s.name} ${s.common ?? ''} ${s.family ?? ''} ${(s.services?.tags ?? []).join(' ')}`).includes(q)
        )
      : species;
    updateSummary(q ? visible : null);

    if (!visible.length) {
      list.innerHTML = `<p class="catalog-empty">Sin resultados para «${esc(filterInput.value.trim())}».</p>`;
      moreBtn.hidden = true;
      return;
    }
    list.innerHTML = visible
      .slice(0, shown)
      .map((s) => {
        const hasModel = MODELS_WITH_ISO_PREVIEW.has(s.model);
        const preview = hasModel ? s.model : FALLBACK_PREVIEW;
        const form = FORM_ES[s.form ?? ''] ?? s.form ?? '';
        const metaParts = [`<span>${esc(form)}</span>`];
        if (typeof s.matHeightM === 'number') {
          metaParts.push(`<span>${String(s.matHeightM).replace('.', ',')} m</span>`);
        }
        if (!hasModel) metaParts.push('<span>copa genérica</span>');
        const tags = (s.services?.tags ?? []).slice(0, 6);
        const tagsHtml = tags.length
          ? `<div class="species-card__services">${tags
              .map((t) => `<span class="svc-tag svc-tag--${tagClass(t)}">${esc(t)}</span>`)
              .join('')}</div>`
          : '';
        return `<article class="species-card">
          <div class="species-card__thumb">
            <img src="/previews/${esc(preview)}.png" alt="Vista isométrica de ${esc(s.name)}" loading="lazy" />
          </div>
          <div class="species-card__body">
            <h3 class="species-card__name"><em>${esc(s.name)}</em></h3>
            <p class="species-card__common">${esc(s.common || s.family || 'Sin nombre común')}</p>
            <p class="species-card__meta">${metaParts.join(' ')}</p>
            ${tagsHtml}
          </div>
          <div class="species-card__count">
            <strong>${numberFmt.format(s.abundance || 0)}</strong>
            <span>individuos</span>
          </div>
        </article>`;
      })
      .join('');
    moreBtn.hidden = visible.length <= shown;
  };

  let isOpen = false;
  const setOpen = (open: boolean) => {
    isOpen = open;
    drawer.classList.toggle('drawer--open', open);
    drawer.setAttribute('aria-hidden', String(!open));
    toggleBtn.setAttribute('aria-expanded', String(open));
    backdrop.hidden = !open;
    if (open) {
      filterInput.value = '';
      shown = PAGE_SIZE;
      render();
      filterInput.focus();
    }
  };

  toggleBtn.addEventListener('click', () => setOpen(!isOpen));
  closeBtn.addEventListener('click', () => setOpen(false));
  backdrop.addEventListener('click', () => setOpen(false));
  moreBtn.addEventListener('click', () => {
    shown += PAGE_SIZE;
    render();
    if (moreBtn.hidden) list.focus();
  });
  filterInput.addEventListener('input', () => {
    shown = PAGE_SIZE;
    render();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      setOpen(false);
      toggleBtn.focus();
    }
  });

  render();
}

function safeSet(map: MapLibreMap, layerId: string, prop: string, value: unknown) {
  if (!map.getLayer(layerId)) return;
  if (prop === 'visibility') {
    map.setLayoutProperty(layerId, 'visibility', value as 'visible' | 'none');
  }
}

boot().catch((err) => {
  console.error(err);
  setLoading(`No se pudo cargar el mapa: ${(err as Error).message}`);
});
