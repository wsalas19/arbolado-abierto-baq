import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  MercatorCoordinate,
  type CustomLayerInterface,
  type CustomRenderMethodInput,
  type Map as MapLibreMap,
} from 'maplibre-gl';

// Each `<slug>.glb` in models/out/ is emitted as a hashed asset by Vite.
const MODEL_FILES = import.meta.glob('../models/out/*.glb', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const MODEL_URLS = new Map<string, string>(
  Object.entries(MODEL_FILES).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -'.glb'.length), url])
);

const FALLBACK_SLUG = 'generico_redondo';
// Local metric frame anchored at Barrio Abajo (same as the map HOME centre) to keep float32 precision.
const ANCHOR_LNGLAT: [number, number] = [-74.7828, 10.9905];
const TREES_URL = '/trees/barrio_abajo_trees.geojson';
const SPECIES_URL = '/trees/species.json';
const BV_TREES_URL = '/bv/ciudad_trees.json';
const BV_SPECIES_URL = '/bv/species_total.json';
const GRID_CELL_M = 150;

// Scale relative to the model's own height (see docs/PLAN_MODELOS_12.md §1).
// Keep the lower bound tiny so young/small trees are not inflated to mature model size;
// only very tall records are gently capped to avoid oversized crowns.
const MIN_SCALE = 0.05;
const MAX_SCALE = 1.25;
const MIN_TREE_HEIGHT_M = 0.6;
// Ceiba records use the 45 m mature height; cap its display so it does not dwarf the city blocks.
const MAX_SCALE_BY_SLUG: Record<string, number> = { ceiba_pentandra: 0.75 };

// Only the trees near the camera are instanced each frame.
const MIN_RADIUS_M = 160;
const MAX_RADIUS_M = 460;
const MAX_INSTANCES = 520;

const UP = new THREE.Vector3(0, 0, 1);
const X_AXIS = new THREE.Vector3(1, 0, 0);
const UPRIGHT = new THREE.Quaternion().setFromAxisAngle(X_AXIS, Math.PI / 2);

interface SpeciesInfo {
  name?: string;
  model?: string;
  matHeightM?: number | null;
}

interface TreeProperties {
  id?: string;
  sp?: string | null;
  h?: number | null;
}

interface TreeFeature {
  geometry?: { coordinates?: number[] };
  properties?: TreeProperties;
}

interface TreeCollection {
  features?: TreeFeature[];
}

interface BvCompact {
  count: number;
  dict: { sp: string[] };
  lat: number[];
  lon: number[];
  sp: number[];
  h: (number | null)[];
}

interface PlantedTree {
  slug: string;
  speciesKey: string;
  specific: boolean;
  /** Metres east of the anchor. */
  x: number;
  /** Metres north of the anchor. */
  y: number;
  height: number;
  scale: number;
  quaternion: THREE.Quaternion;
  dist2: number;
}

interface TemplatePart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

interface ModelTemplate {
  parts: TemplatePart[];
  height: number;
}

interface SpeciesBatch {
  slug: string;
  meshes: THREE.InstancedMesh[];
}

export interface Trees3DStats {
  withModel: number;
  fallback: number;
}

function hashAngle(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967296) * Math.PI * 2;
}

/** Merge a GLB into one geometry grouped by material, grounded at y = 0 (Y-up, meters). */
function buildModelTemplate(root: THREE.Object3D): ModelTemplate | null {
  root.updateMatrixWorld(true);
  const parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[] = [];

  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const source = mesh.geometry;
    const geometry = (source.index ? source.toNonIndexed() : source.clone()).applyMatrix4(mesh.matrixWorld);
    for (const name of Object.keys(geometry.attributes)) {
      if (name !== 'position' && name !== 'normal') geometry.deleteAttribute(name);
    }
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    parts.push({ geometry, material: mesh.material as THREE.Material });
  });
  if (!parts.length) return null;

  let minY = Infinity;
  let maxY = -Infinity;
  for (const part of parts) {
    part.geometry.computeBoundingBox();
    const box = part.geometry.boundingBox!;
    minY = Math.min(minY, box.min.y);
    maxY = Math.max(maxY, box.max.y);
  }
  const height = Math.max(maxY - minY, 0.01);

  const buckets = new Map<THREE.Material, { positions: Float32Array[]; normals: Float32Array[] }>();
  for (const { geometry, material } of parts) {
    const pos = geometry.getAttribute('position');
    const nor = geometry.getAttribute('normal');
    let bucket = buckets.get(material);
    if (!bucket) {
      bucket = { positions: [], normals: [] };
      buckets.set(material, bucket);
    }
    const positions = new Float32Array(pos.count * 3);
    const normals = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      positions[i * 3] = pos.getX(i);
      positions[i * 3 + 1] = pos.getY(i) - minY;
      positions[i * 3 + 2] = pos.getZ(i);
      normals[i * 3] = nor.getX(i);
      normals[i * 3 + 1] = nor.getY(i);
      normals[i * 3 + 2] = nor.getZ(i);
    }
    bucket.positions.push(positions);
    bucket.normals.push(normals);
    geometry.dispose();
  }

  const templateParts: TemplatePart[] = [];
  for (const [material, bucket] of buckets) {
    let count = 0;
    for (const positions of bucket.positions) count += positions.length / 3;
    const positionArray = new Float32Array(count * 3);
    const normalArray = new Float32Array(count * 3);
    let cursor = 0;
    for (let i = 0; i < bucket.positions.length; i++) {
      positionArray.set(bucket.positions[i], cursor * 3);
      normalArray.set(bucket.normals[i], cursor * 3);
      cursor += bucket.positions[i].length / 3;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positionArray, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normalArray, 3));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    templateParts.push({ geometry, material });
  }
  if (!templateParts.length) return null;
  return { parts: templateParts, height };
}

export class Trees3DLayer implements CustomLayerInterface {
  readonly id = 'trees-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  onReady?: (stats: Trees3DStats) => void;

  private map: MapLibreMap | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.Camera | null = null;
  private batches: SpeciesBatch[] = [];
  private planted: PlantedTree[] = [];
  private grid = new Map<number, PlantedTree[]>();
  private allowedSpecies: Set<string> | null = null;
  private visible: boolean;
  private disposed = false;
  private viewport = { width: 0, height: 0 };
  private anchor: { x: number; y: number; unitsPerMeter: number } | null = null;
  private readonly matrix = new THREE.Matrix4();
  private readonly mainMatrix = new THREE.Matrix4();
  private readonly localFrame = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly scaleVec = new THREE.Vector3();

  constructor(initialVisible = true) {
    this.visible = initialVisible;
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    this.map?.triggerRepaint();
  }

  setSpeciesFilter(names: string[] | null) {
    this.allowedSpecies = names ? new Set(names.map((name) => name.trim().toLowerCase())) : null;
    this.emitStats();
    this.map?.triggerRepaint();
  }

  private emitStats() {
    if (!this.planted.length) return;
    let withModel = 0;
    let fallback = 0;
    for (const tree of this.planted) {
      if (this.allowedSpecies && !this.allowedSpecies.has(tree.speciesKey)) continue;
      if (tree.specific) withModel++;
      else fallback++;
    }
    this.onReady?.({ withModel, fallback });
  }

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext) {
    this.map = map;
    const anchor = MercatorCoordinate.fromLngLat(ANCHOR_LNGLAT);
    this.anchor = { x: anchor.x, y: anchor.y, unitsPerMeter: anchor.meterInMercatorCoordinateUnits() };
    this.camera = new THREE.Camera();
    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xfff8ea, 0x77836a, 2.4));
    const sun = new THREE.DirectionalLight(0xfff1d8, 2.2);
    sun.position.set(-0.45, 0.55, 1);
    this.scene.add(sun);

    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;

    void this.loadTrees();
  }

  onRemove() {
    this.disposed = true;
    if (this.scene) {
      for (const batch of this.batches) {
        for (const mesh of batch.meshes) {
          this.scene.remove(mesh);
          mesh.geometry.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) mat.dispose();
        }
      }
    }
    this.batches = [];
    this.planted = [];
    this.grid.clear();
    this.renderer?.dispose();
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.map = null;
  }

  render(_gl: WebGL2RenderingContext, args: CustomRenderMethodInput) {
    if (!this.renderer || !this.scene || !this.camera || !this.map) return;
    if (!this.visible || !this.batches.length) return;

    const canvas = this.renderer.domElement;
    if (canvas.width !== this.viewport.width || canvas.height !== this.viewport.height) {
      this.viewport.width = canvas.width;
      this.viewport.height = canvas.height;
      this.renderer.setViewport(0, 0, canvas.width, canvas.height);
    }

    if (!this.anchor) return;
    this.mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
    this.localFrame.makeTranslation(this.anchor.x, this.anchor.y, 0).multiply(
      new THREE.Matrix4().makeScale(this.anchor.unitsPerMeter, this.anchor.unitsPerMeter, this.anchor.unitsPerMeter)
    );
    this.camera.projectionMatrix.copy(this.mainMatrix).multiply(this.localFrame);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.updateInstances();

    this.renderer.resetState();
    // Trees take priority over building extrusions: clear depth so models intersecting
    // a building solid are still drawn on top instead of being clipped.
    this.renderer.clearDepth();
    this.renderer.render(this.scene, this.camera);
  }

  private async loadTrees() {
    try {
      const [treesRes, speciesRes, bvRes, bvSpeciesRes] = await Promise.all([
        fetch(TREES_URL),
        fetch(SPECIES_URL),
        fetch(BV_TREES_URL).catch(() => null),
        fetch(BV_SPECIES_URL).catch(() => null),
      ]);
      if (!treesRes.ok || !speciesRes.ok) {
        throw new Error(`HTTP ${treesRes.status} / ${speciesRes.status}`);
      }
      const treesJson = (await treesRes.json()) as TreeCollection;
      const speciesJson = (await speciesRes.json()) as { species?: SpeciesInfo[] };
      const bvJson = bvRes && bvRes.ok ? ((await bvRes.json()) as BvCompact) : null;
      const bvSpeciesJson = bvSpeciesRes && bvSpeciesRes.ok ? ((await bvSpeciesRes.json()) as { species?: SpeciesInfo[] }) : null;
      if (this.disposed || !this.map || !this.scene) return;

      const speciesByName = new Map<string, SpeciesInfo>();
      for (const entry of speciesJson.species ?? []) {
        if (entry.name) speciesByName.set(entry.name.trim().toLowerCase(), entry);
      }
      for (const entry of bvSpeciesJson?.species ?? []) {
        if (entry.name) {
          const key = entry.name.trim().toLowerCase();
          if (!speciesByName.has(key)) speciesByName.set(key, entry);
        }
      }

      if (!this.anchor) return;
      const unit = this.anchor.unitsPerMeter;
      const planted: PlantedTree[] = [];

      const addTree = (lon: number, lat: number, spRaw: string | null | undefined, hRaw: number | null | undefined, seed: string) => {
        const speciesKey = (spRaw ?? '').trim().toLowerCase();
        const species = speciesKey ? speciesByName.get(speciesKey) : undefined;
        const specific = Boolean(species?.model && MODEL_URLS.has(species.model));
        const slug = specific ? species!.model! : FALLBACK_SLUG;
        if (!MODEL_URLS.has(slug)) return;

        const recordedH = typeof hRaw === 'number' && Number.isFinite(hRaw) && hRaw > 0 ? hRaw : null;
        const speciesH = typeof species?.matHeightM === 'number' && species.matHeightM > 0 ? species.matHeightM : 9;
        const height = Math.max(recordedH ?? speciesH, MIN_TREE_HEIGHT_M);
        const mc = MercatorCoordinate.fromLngLat([lon, lat], 0);
        const angle = hashAngle(seed);
        const quaternion = new THREE.Quaternion().setFromAxisAngle(UP, angle).multiply(UPRIGHT);

        planted.push({
          slug,
          speciesKey,
          specific,
          x: (mc.x - this.anchor!.x) / unit,
          y: (mc.y - this.anchor!.y) / unit,
          height,
          scale: 0,
          quaternion,
          dist2: 0,
        });
      };

      for (const feature of treesJson.features ?? []) {
        const coords = feature.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const props = feature.properties ?? {};
        addTree(coords[0], coords[1], props.sp, props.h, props.id ?? `${coords[0]},${coords[1]}`);
      }

      if (bvJson) {
        for (let i = 0; i < bvJson.count; i++) {
          const sp = bvJson.dict.sp[bvJson.sp[i]] ?? '';
          addTree(bvJson.lon[i], bvJson.lat[i], sp, bvJson.h[i], `bv-${i}`);
        }
      }

      const loader = new GLTFLoader();
      const templates = new Map<string, ModelTemplate>();
      const slugs = [...new Set(planted.map((tree) => tree.slug))];
      await Promise.all(
        slugs.map(async (slug) => {
          const url = MODEL_URLS.get(slug);
          if (!url) return;
          try {
            const gltf = await loader.loadAsync(url);
            const template = buildModelTemplate(gltf.scene);
            if (template) templates.set(slug, template);
          } catch (err) {
            console.warn(`Modelo 3D no disponible: ${slug}`, err);
          }
        })
      );
      if (this.disposed || !this.scene) return;

      const bySlug = new Map<string, PlantedTree[]>();
      for (const tree of planted) {
        const template = templates.get(tree.slug);
        if (!template) continue;
        const maxScale = MAX_SCALE_BY_SLUG[tree.slug] ?? MAX_SCALE;
        tree.scale = Math.min(maxScale, Math.max(MIN_SCALE, tree.height / template.height));
        let list = bySlug.get(tree.slug);
        if (!list) {
          list = [];
          bySlug.set(tree.slug, list);
        }
        list.push(tree);
        this.planted.push(tree);
      }

      for (const [slug, trees] of bySlug) {
        const template = templates.get(slug)!;
        const meshes: THREE.InstancedMesh[] = [];
        for (const part of template.parts) {
          const mesh = new THREE.InstancedMesh(part.geometry, part.material, trees.length);
          mesh.name = `trees-${slug}`;
          mesh.count = 0;
          mesh.frustumCulled = false;
          mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          this.scene.add(mesh);
          meshes.push(mesh);
        }
        this.batches.push({ slug, meshes });
      }

      this.buildGrid();
      this.emitStats();
      this.map.triggerRepaint();
    } catch (err) {
      console.warn('No se pudo cargar la capa de árboles 3D.', err);
    }
  }

  private buildGrid() {
    this.grid.clear();
    for (const tree of this.planted) {
      const key = Math.floor(tree.x / GRID_CELL_M) * 1000000 + Math.floor(tree.y / GRID_CELL_M);
      let bucket = this.grid.get(key);
      if (!bucket) {
        bucket = [];
        this.grid.set(key, bucket);
      }
      bucket.push(tree);
    }
  }

  private updateInstances() {
    const map = this.map!;
    if (!this.anchor) return;
    const center = map.getCenter();
    const centerMc = MercatorCoordinate.fromLngLat(center, 0);
    const cx = (centerMc.x - this.anchor.x) / this.anchor.unitsPerMeter;
    const cy = (centerMc.y - this.anchor.y) / this.anchor.unitsPerMeter;
    const canvas = map.getCanvas();
    const cssWidth = canvas.clientWidth || 1200;
    const cssHeight = canvas.clientHeight || 800;
    const metersPerPixel = (156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / Math.pow(2, map.getZoom());
    const halfDiagonal = Math.hypot(cssWidth, cssHeight) * 0.5 * metersPerPixel * 1.1;
    const radius = Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, halfDiagonal));
    const radiusSq = radius * radius;

    const candidates: PlantedTree[] = [];
    const minGx = Math.floor((cx - radius) / GRID_CELL_M);
    const maxGx = Math.floor((cx + radius) / GRID_CELL_M);
    const minGy = Math.floor((cy - radius) / GRID_CELL_M);
    const maxGy = Math.floor((cy + radius) / GRID_CELL_M);
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gy = minGy; gy <= maxGy; gy++) {
        const bucket = this.grid.get(gx * 1000000 + gy);
        if (!bucket) continue;
        for (const tree of bucket) {
          if (this.allowedSpecies && !this.allowedSpecies.has(tree.speciesKey)) continue;
          const dx = tree.x - cx;
          const dy = tree.y - cy;
          const dist2 = dx * dx + dy * dy;
          if (dist2 <= radiusSq) {
            tree.dist2 = dist2;
            candidates.push(tree);
          }
        }
      }
    }
    if (candidates.length > MAX_INSTANCES) {
      candidates.sort((a, b) => a.dist2 - b.dist2);
      candidates.length = MAX_INSTANCES;
    }

    const visibleBySlug = new Map<string, PlantedTree[]>();
    for (const tree of candidates) {
      let list = visibleBySlug.get(tree.slug);
      if (!list) {
        list = [];
        visibleBySlug.set(tree.slug, list);
      }
      list.push(tree);
    }

    for (const batch of this.batches) {
      const list = visibleBySlug.get(batch.slug);
      for (const mesh of batch.meshes) {
        if (!list?.length) {
          mesh.count = 0;
          continue;
        }
        for (let i = 0; i < list.length; i++) {
          const tree = list[i];
          this.position.set(tree.x, tree.y, 0);
          this.scaleVec.setScalar(tree.scale);
          this.matrix.compose(this.position, tree.quaternion, this.scaleVec);
          mesh.setMatrixAt(i, this.matrix);
        }
        mesh.count = list.length;
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }
}
