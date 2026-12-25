import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface SilhouetteDef {
  id: string;
  name: string;
  dot: number;
  leaf: number;
}

export const SILHOUETTES: SilhouetteDef[] = [
  { id: 'globosa', name: 'Copa globosa densa', dot: 0x2f6e4a, leaf: 0x3f8557 },
  { id: 'paraguas', name: 'Copa paraguas extendida', dot: 0x3d7c50, leaf: 0x4a8f5e },
  { id: 'columnar', name: 'Copa columnar', dot: 0x1f5a3f, leaf: 0x2c6d4b },
  { id: 'abierta', name: 'Copa abierta irregular', dot: 0x579058, leaf: 0x6aa05f },
  { id: 'xerofita', name: 'Copa xerófita baja', dot: 0x8a9a4c, leaf: 0x9fa955 },
  { id: 'palma', name: 'Palma', dot: 0x2e7b62, leaf: 0x3b8f6d },
];

export const BARK_COLOR = 0x6e5138;

type Blob = [x: number, y: number, z: number, sx: number, sy: number, sz: number, rotY?: number, rotZ?: number];

const LOW_SHAPES: Record<string, { trunk: [number, number]; blobs: Blob[] }> = {
  globosa: {
    trunk: [0.34, 4.6],
    blobs: [
      [0, 6.3, 0, 3.4, 2.9, 3.1],
      [1.8, 5.6, 0.3, 2.2, 2.0, 2.1],
      [-1.7, 5.7, -0.4, 2.1, 1.9, 2.0],
    ],
  },
  paraguas: {
    trunk: [0.38, 5.6],
    blobs: [
      [0, 6.8, 0, 5.2, 1.5, 4.4],
      [2.6, 6.2, 0.6, 3.0, 1.2, 2.6],
      [-2.5, 6.2, -0.6, 2.8, 1.2, 2.5],
    ],
  },
  columnar: {
    trunk: [0.24, 4.2],
    blobs: [
      [0, 5.7, 0, 1.5, 2.7, 1.5],
      [0, 8.1, 0, 1.4, 2.6, 1.4],
      [0, 10.1, 0, 1.1, 2.0, 1.1],
    ],
  },
  abierta: {
    trunk: [0.26, 4.8],
    blobs: [
      [0.9, 6.6, 0.4, 2.1, 1.9, 1.8],
      [-1.7, 5.6, -0.5, 1.8, 1.6, 1.6],
      [0.4, 5.25, -1.6, 1.6, 1.5, 1.5],
      [-0.6, 7.0, 1.5, 1.5, 1.4, 1.4],
    ],
  },
  xerofita: {
    trunk: [0.3, 2.3],
    blobs: [
      [0.3, 3.5, 0.1, 2.8, 1.5, 2.2],
      [-2.0, 3.05, -0.4, 2.1, 1.3, 1.9],
      [2.1, 3.0, 0.7, 2.0, 1.2, 1.8],
    ],
  },
  palma: {
    trunk: [0.16, 5.5],
    blobs: [],
  },
};

interface Accum {
  pos: number[];
  col: number[];
}

function addGeo(acc: Accum, geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, color: THREE.Color) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  g.applyMatrix4(matrix);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    acc.pos.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    acc.col.push(color.r, color.g, color.b);
  }
  g.dispose();
  geometry.dispose();
}

function mat(px: number, py: number, pz: number, sx = 1, sy = 1, sz = 1, rotY = 0, rotZ = 0) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rotY, rotZ, 'YXZ'));
  m.compose(new THREE.Vector3(px, py, pz), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

/** Low-detail vertex-coloured geometry used for the mid-distance LOD. */
export function lowPolyGeometry(id: string): THREE.BufferGeometry {
  const shape = LOW_SHAPES[id] ?? LOW_SHAPES.globosa;
  const def = SILHOUETTES.find((s) => s.id === id) ?? SILHOUETTES[0];
  const acc: Accum = { pos: [], col: [] };
  const bark = new THREE.Color(BARK_COLOR);
  const leaf = new THREE.Color(def.leaf).multiplyScalar(1.05);

  const [tr, th] = shape.trunk;
  const trunk = new THREE.CylinderGeometry(tr * 0.55, tr, th, 5, 1, false);
  addGeo(acc, trunk, mat(0, th / 2, 0), bark);

  if (id === 'palma') {
    const ico = new THREE.IcosahedronGeometry(1, 0);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      addGeo(acc, ico.clone(), mat(0.8 * Math.cos(a), 5.65, 0.8 * Math.sin(a), 2.1, 0.22, 0.30, -a, -0.25), leaf);
    }
    addGeo(acc, ico, mat(0, 5.7, 0, 0.6, 0.75, 0.6), leaf);
  } else {
    const ico = new THREE.IcosahedronGeometry(1, 0);
    for (const b of shape.blobs) {
      addGeo(acc, ico.clone(), mat(b[0], b[1], b[2], b[3], b[4], b[5], b[6] ?? 0, b[7] ?? 0), leaf);
    }
    ico.dispose();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.col, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

export interface MergedModel {
  parts: { name: string; geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }[];
  height: number;
}

function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let total = 0;
  for (const g of geos) total += g.getAttribute('position').count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  let o = 0;
  for (const g of geos) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    pos.set(p.array as Float32Array, o * 3);
    if (n) nor.set(n.array as Float32Array, o * 3);
    o += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.computeBoundingSphere();
  return out;
}

/** Load a Sculta GLB and merge its nodes into one geometry per material. */
export async function loadMergedModel(id: string): Promise<MergedModel> {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(`/models/${id}.glb`);
  gltf.scene.updateMatrixWorld(true);
  const byMat = new Map<string, { geos: THREE.BufferGeometry[]; color: THREE.Color }>();
  let height = 0;
  gltf.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const srcMat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    const key = srcMat.name || 'leaf';
    let g = mesh.geometry.clone();
    if (g.index) g = g.toNonIndexed();
    g.applyMatrix4(mesh.matrixWorld);
    g.computeBoundingBox();
    height = Math.max(height, g.boundingBox?.max.y ?? 0);
    const entry = byMat.get(key) ?? { geos: [], color: srcMat.color?.clone() ?? new THREE.Color(0x3f8557) };
    entry.geos.push(g);
    byMat.set(key, entry);
  });
  const parts: MergedModel['parts'] = [];
  byMat.forEach((entry, name) => {
    const geometry = mergeGeometries(entry.geos);
    const material = new THREE.MeshStandardMaterial({
      color: entry.color,
      roughness: name === 'bark' ? 0.92 : 0.85,
      metalness: 0,
      flatShading: true,
    });
    parts.push({ name, geometry, material });
    entry.geos.forEach((g) => g.dispose());
  });
  return { parts, height };
}
