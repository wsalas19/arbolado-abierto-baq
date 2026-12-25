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
const TREES_URL = '/trees/barrio_abajo_trees.geojson';
const SPECIES_URL = '/trees/species.json';

// Scale relative to the model's own height (see docs/PLAN_MODELOS_12.md §1).
const MIN_SCALE = 0.45;
const MAX_SCALE = 1.25;
const MIN_TREE_HEIGHT_M = 0.6;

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

interface PlantedTree {
  slug: string;
  x: number;
  y: number;
  height: number;
  metersToMercator: number;
  scale: number;
  quaternion: THREE.Quaternion;
  dist2: number;
}

interface ModelTemplate {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
  height: number;
}

interface SpeciesBatch {
  slug: string;
  mesh: THREE.InstancedMesh;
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
  let vertexCount = 0;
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
    vertexCount += pos.count;
    geometry.dispose();
  }

  const positionArray = new Float32Array(vertexCount * 3);
  const normalArray = new Float32Array(vertexCount * 3);
  const merged = new THREE.BufferGeometry();
  const materials: THREE.Material[] = [];
  let cursor = 0;
  for (const [material, bucket] of buckets) {
    const start = cursor;
    for (let i = 0; i < bucket.positions.length; i++) {
      positionArray.set(bucket.positions[i], cursor * 3);
      normalArray.set(bucket.normals[i], cursor * 3);
      cursor += bucket.positions[i].length / 3;
    }
    merged.addGroup(start, cursor - start, materials.length);
    materials.push(material);
  }
  merged.setAttribute('position', new THREE.BufferAttribute(positionArray, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normalArray, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  return { geometry: merged, materials, height };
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
  private visible: boolean;
  private disposed = false;
  private viewport = { width: 0, height: 0 };
  private readonly matrix = new THREE.Matrix4();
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

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext) {
    this.map = map;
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
        this.scene.remove(batch.mesh);
        batch.mesh.geometry.dispose();
        const mats = Array.isArray(batch.mesh.material) ? batch.mesh.material : [batch.mesh.material];
        for (const mat of mats) mat.dispose();
      }
    }
    this.batches = [];
    this.planted = [];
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

    this.camera.projectionMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
    this.updateInstances();

    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }

  private async loadTrees() {
    try {
      const [treesRes, speciesRes] = await Promise.all([fetch(TREES_URL), fetch(SPECIES_URL)]);
      if (!treesRes.ok || !speciesRes.ok) {
        throw new Error(`HTTP ${treesRes.status} / ${speciesRes.status}`);
      }
      const treesJson = (await treesRes.json()) as TreeCollection;
      const speciesJson = (await speciesRes.json()) as { species?: SpeciesInfo[] };
      if (this.disposed || !this.map || !this.scene) return;

      const speciesByName = new Map<string, SpeciesInfo>();
      for (const entry of speciesJson.species ?? []) {
        if (entry.name) speciesByName.set(entry.name.trim().toLowerCase(), entry);
      }

      let withModel = 0;
      let fallback = 0;
      const planted: PlantedTree[] = [];

      for (const feature of treesJson.features ?? []) {
        const coords = feature.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const props = feature.properties ?? {};
        const species = props.sp ? speciesByName.get(props.sp.trim().toLowerCase()) : undefined;
        const specific = Boolean(species?.model && MODEL_URLS.has(species.model));
        const slug = specific ? species!.model! : FALLBACK_SLUG;
        if (!MODEL_URLS.has(slug)) continue;

        const recordedH = typeof props.h === 'number' && Number.isFinite(props.h) && props.h > 0 ? props.h : null;
        const speciesH = typeof species?.matHeightM === 'number' && species.matHeightM > 0 ? species.matHeightM : 9;
        const height = Math.max(recordedH ?? speciesH, MIN_TREE_HEIGHT_M);

        const mc = MercatorCoordinate.fromLngLat([coords[0], coords[1]], 0);
        const angle = hashAngle(props.id ?? `${coords[0]},${coords[1]}`);
        const quaternion = new THREE.Quaternion().setFromAxisAngle(UP, angle).multiply(UPRIGHT);

        planted.push({
          slug,
          x: mc.x,
          y: mc.y,
          height,
          metersToMercator: mc.meterInMercatorCoordinateUnits(),
          scale: 0,
          quaternion,
          dist2: 0,
        });
        if (specific) withModel++;
        else fallback++;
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
        tree.scale =
          Math.min(MAX_SCALE, Math.max(MIN_SCALE, tree.height / template.height)) * tree.metersToMercator;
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
        const material = template.materials.length === 1 ? template.materials[0] : template.materials;
        const mesh = new THREE.InstancedMesh(template.geometry, material, trees.length);
        mesh.name = `trees-${slug}`;
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.scene.add(mesh);
        this.batches.push({ slug, mesh });
      }

      this.onReady?.({ withModel, fallback });
      this.map.triggerRepaint();
    } catch (err) {
      console.warn('No se pudo cargar la capa de árboles 3D.', err);
    }
  }

  private updateInstances() {
    const map = this.map!;
    const center = map.getCenter();
    const centerMc = MercatorCoordinate.fromLngLat(center, 0);
    const uCenter = centerMc.meterInMercatorCoordinateUnits();
    const canvas = map.getCanvas();
    const cssWidth = canvas.clientWidth || 1200;
    const cssHeight = canvas.clientHeight || 800;
    const metersPerPixel = (156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / Math.pow(2, map.getZoom());
    const halfDiagonal = Math.hypot(cssWidth, cssHeight) * 0.5 * metersPerPixel * 1.1;
    const radius = Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, halfDiagonal)) * uCenter;
    const radiusSq = radius * radius;

    const candidates: PlantedTree[] = [];
    for (const tree of this.planted) {
      const dx = tree.x - centerMc.x;
      const dy = tree.y - centerMc.y;
      tree.dist2 = dx * dx + dy * dy;
      if (tree.dist2 <= radiusSq) candidates.push(tree);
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
      if (!list?.length) {
        batch.mesh.count = 0;
        continue;
      }
      for (let i = 0; i < list.length; i++) {
        const tree = list[i];
        this.position.set(tree.x, tree.y, 0);
        this.scaleVec.setScalar(tree.scale);
        this.matrix.compose(this.position, tree.quaternion, this.scaleVec);
        batch.mesh.setMatrixAt(i, this.matrix);
      }
      batch.mesh.count = list.length;
      batch.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
