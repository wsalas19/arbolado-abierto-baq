export interface LocalidadMeta {
  code: string | null;
  name: string;
  count: number;
  label?: [number, number];
}

export interface Meta {
  version: number;
  year: number;
  totalTrees: number;
  origin: { lat: number; lon: number; mPerDegLat: number; mPerDegLon: number };
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  localidades: LocalidadMeta[];
  barrios: string[];
  siluetas: { id: string; name: string }[];
  siluetaCounts: number[];
  topBarrios: [string, number][];
  noBarrio: number;
}

export interface TreeData {
  count: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  id: Uint32Array;
  barrio: Uint16Array;
  loc: Uint8Array;
  sil: Uint8Array;
  xs: Float32Array;
  zs: Float32Array;
}

export interface Poly {
  outer: [number, number][];
  holes: [number, number][][];
}

export interface LocalidadGeo {
  code: string;
  name: string;
  label: [number, number];
  polygons: Poly[];
}

export interface BarrioGeo {
  name: string;
  code: string | null;
  label: [number, number];
  polygons: Poly[];
}

export interface ManzanaGeo {
  h: number;
  estrato: string;
  localidad: string | null;
  label: [number, number];
  polygons: Poly[];
}

export interface Contexto {
  mode: string;
  manzanas: ManzanaGeo[];
}

export interface VialLine {
  w: number;
  p: number[];
}

export interface TreeHit {
  index: number;
  id: number;
  barrioIdx: number;
  locIdx: number;
  silIdx: number;
  x: number;
  z: number;
  lat: number;
  lon: number;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo cargar ${url} (${res.status})`);
  return (await res.json()) as T;
}

export async function loadMeta(): Promise<Meta> {
  return getJson<Meta>('/data/meta.json');
}

export async function loadJson<T>(path: string): Promise<T> {
  return getJson<T>(`/data/${path}`);
}

export async function loadTrees(meta: Meta): Promise<TreeData> {
  const res = await fetch('/data/trees.bin');
  if (!res.ok) throw new Error(`No se pudo cargar trees.bin (${res.status})`);
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'ABQ3') throw new Error('trees.bin: cabecera inválida');
  const recordSize = dv.getUint16(6, true);
  const count = dv.getUint32(8, true);
  const minX = dv.getFloat32(12, true);
  const maxX = dv.getFloat32(16, true);
  const minZ = dv.getFloat32(20, true);
  const maxZ = dv.getFloat32(24, true);

  const id = new Uint32Array(count);
  const barrio = new Uint16Array(count);
  const loc = new Uint8Array(count);
  const sil = new Uint8Array(count);
  const xs = new Float32Array(count);
  const zs = new Float32Array(count);
  const sx = (maxX - minX) / 65535;
  const sz = (maxZ - minZ) / 65535;

  for (let i = 0; i < count; i++) {
    const o = 32 + i * recordSize;
    const qx = dv.getUint16(o, true);
    const qz = dv.getUint16(o + 2, true);
    id[i] = dv.getUint32(o + 4, true);
    barrio[i] = dv.getUint16(o + 8, true);
    loc[i] = dv.getUint8(o + 10);
    sil[i] = dv.getUint8(o + 11);
    xs[i] = minX + qx * sx;
    zs[i] = minZ + qz * sz;
  }
  if (count !== meta.totalTrees) {
    console.warn('trees.bin count mismatch', count, meta.totalTrees);
  }
  return { count, minX, maxX, minZ, maxZ, id, barrio, loc, sil, xs, zs };
}

const intFmt = new Intl.NumberFormat('es-CO');
export const fmtInt = (v: number) => intFmt.format(v);
export const fmtCoord = (v: number, digits = 5) => v.toFixed(digits).replace('.', ',');
