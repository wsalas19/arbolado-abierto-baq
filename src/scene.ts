import * as THREE from 'three';
import type { BarrioGeo, Contexto, LocalidadGeo, Meta, TreeData, TreeHit, VialLine } from './data';
import { SILHOUETTES, lowPolyGeometry, loadMergedModel, type MergedModel } from './silhouettes';

export interface SceneOptions {
  container: HTMLElement;
  labelsEl: HTMLElement;
  meta: Meta;
  trees: TreeData;
  localidades: LocalidadGeo[];
  barrios: BarrioGeo[];
  vial: { lines: VialLine[] };
  contexto: Contexto;
  onHover: (hit: TreeHit | null, cx: number, cy: number) => void;
  onSelect: (hit: TreeHit | null) => void;
  onLocalidadClick: (code: string) => void;
}

interface CamState {
  tx: number;
  ty: number;
  tz: number;
  dist: number;
  yaw: number;
  elev: number;
}

const LOCALIDAD_COLORS: Record<string, number> = {
  '01': 0xa9c7a2,
  '02': 0xe2c68c,
  '03': 0xc8cfa9,
  '04': 0xd9bfa1,
  '05': 0xd2c7b0,
};
const LOCALIDAD_DOTS: Record<string, string> = {
  '01': '#4f8a5a',
  '02': '#c2923c',
  '03': '#7d8b4e',
  '04': '#b9774f',
  '05': '#8f8269',
};

const D2 = 620;
const D1 = 5200;
const D2_SQ = D2 * D2;
const D1_SQ = D1 * D1;
const L2_CAP = 1800;
const L1_CAP = 14000;
const L2_CAPACITY = 1200;
const L1_CAPACITY = 2600;

const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const hash01 = (id: number, seed: number) => {
  let x = Math.imul(id ^ seed, 0x9e3779b1);
  x ^= x >>> 15;
  x = Math.imul(x, 0x85ebca2b);
  x ^= x >>> 13;
  return (x >>> 0) / 4294967296;
};

export class MapScene {
  private opts: SceneOptions;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private canvas: HTMLCanvasElement;
  private resizeObs: ResizeObserver;

  private desired: CamState;
  private current: CamState;

  private raf = 0;
  private lastT = 0;
  private lastLodT = 0;
  private lodDirty = true;
  private lastLodDist = 0;
  private lastLodTx = 0;
  private lastLodTz = 0;

  // trees
  private mask: Uint8Array | null = null;
  private visible: Int32Array;
  private points!: THREE.Points;
  private pointsPos!: Float32Array;
  private pointsCol!: Float32Array;
  private pointsMat!: THREE.ShaderMaterial;
  private l1Meshes: THREE.InstancedMesh[] = [];
  private l2Models: (MergedModel & { meshes: THREE.InstancedMesh[] })[] | null = null;
  private loadingModels = false;
  private l2Counts = new Int32Array(6);
  private l1Counts = new Int32Array(6);

  // selection / picking
  private selected = -1;
  private ring: THREE.Mesh;
  private ringMat: THREE.MeshBasicMaterial;
  private hoverHit = -1;
  private pointers = new Map<number, { x: number; y: number }>();
  private dragMode: 'none' | 'pan' | 'orbit' = 'none';
  private dragMoved = 0;
  private pinchStart = 0;
  private pinchDistStart = 0;
  private lastHoverT = 0;

  // localidades
  private locMeshes = new Map<string, { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }>();
  private locLabels = new Map<string, { el: HTMLButtonElement; pos: [number, number] }>();
  private contextMats = new Map<string, THREE.MeshLambertMaterial>();
  private activeLoc: string | null = null;

  private v3 = new THREE.Vector3();
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler();
  private tmpP = new THREE.Vector3();
  private tmpS = new THREE.Vector3();

  constructor(opts: SceneOptions) {
    this.opts = opts;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'scene-canvas';
    this.canvas.setAttribute('aria-label', 'Mapa 3D del arbolado de Barranquilla');
    opts.container.appendChild(this.canvas);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0xede6d6, 1);

    const startW = opts.container.clientWidth || window.innerWidth;
    const startH = opts.container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(36, startW / startH, 8, 90000);
    this.desired = this.homeView();
    this.current = { ...this.desired };
    this.visible = new Int32Array(opts.trees.count);
    for (let i = 0; i < this.visible.length; i++) this.visible[i] = i;

    this.setupLights();
    this.buildGround();
    this.buildLocalidades();
    this.buildVial();
    this.buildContexto();
    this.buildTrees();
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xd35f3a,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(2.0, 2.9, 40), this.ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.4;
    this.ring.visible = false;
    this.ring.renderOrder = 30;
    this.scene.add(this.ring);

    this.resize();
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(opts.container);
    this.bindControls();
    this.updateCamera(1);

    const cam = this.opts.meta.origin;
    void cam;

    this.lastT = performance.now();
    this.tick();
    // Warm the high-detail models once the first frame is on screen.
    window.setTimeout(() => void this.loadModels(), 900);
  }

  private setupLights() {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb3a892, 1.2));
    const sun = new THREE.DirectionalLight(0xfff2df, 1.75);
    sun.position.set(-5000, 9000, 4200);
    this.scene.add(sun);
  }

  private resize() {
    const w = this.opts.container.clientWidth || window.innerWidth;
    const h = this.opts.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.pointsMat && (this.pointsMat.uniforms.uPixel.value = this.renderer.getPixelRatio());
  }

  // ----------------------------------------------------------- static layers
  private buildGround() {
    const size = 200;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.06, size / 2, size / 2, size * 0.62);
    g.addColorStop(0, '#f4efe3');
    g.addColorStop(0.45, '#efe8d9');
    g.addColorStop(1, '#e2d9c5');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(90000, 90000),
      new THREE.MeshBasicMaterial({ map: tex })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -2.5;
    this.scene.add(ground);
  }

  private shapeFromPoly(poly: { outer: [number, number][]; holes: [number, number][][] }) {
    const shape = new THREE.Shape();
    poly.outer.forEach(([x, z], i) => (i === 0 ? shape.moveTo(x, -z) : shape.lineTo(x, -z)));
    shape.closePath();
    for (const hole of poly.holes) {
      const path = new THREE.Path();
      hole.forEach(([x, z], i) => (i === 0 ? path.moveTo(x, -z) : path.lineTo(x, -z)));
      path.closePath();
      shape.holes.push(path);
    }
    return shape;
  }

  private buildLocalidades() {
    const outlinePos: number[] = [];
    for (const loc of this.opts.localidades) {
      const base = new THREE.Color(LOCALIDAD_COLORS[loc.code] ?? 0xd9d1be);
      const mat = new THREE.MeshBasicMaterial({
        color: base,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const geos: THREE.BufferGeometry[] = [];
      for (const poly of loc.polygons) {
        const shape = this.shapeFromPoly(poly);
        geos.push(new THREE.ShapeGeometry(shape));
        const pts = poly.outer.map(([x, z]) => new THREE.Vector3(x, 0.36, z));
        for (let i = 0; i < pts.length - 1; i++) {
          outlinePos.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
        }
      }
      const merged = this.mergeSimple(geos);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.05;
      mesh.renderOrder = 2;
      this.scene.add(mesh);
      this.locMeshes.set(loc.code, { mesh, mat });

      const info = this.opts.meta.localidades.find((l) => l.code === loc.code);
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'loc-label';
      el.dataset.code = loc.code;
      el.innerHTML = `<span class="loc-label__dot" style="background:${LOCALIDAD_DOTS[loc.code] ?? '#4f8a5a'}"></span><span>${loc.name}</span><small>${new Intl.NumberFormat('es-CO').format(info?.count ?? 0)}</small>`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.opts.onLocalidadClick(loc.code);
      });
      this.opts.labelsEl.appendChild(el);
      this.locLabels.set(loc.code, { el, pos: loc.label });
    }
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.Float32BufferAttribute(outlinePos, 3));
    const lineMat = new THREE.LineBasicMaterial({ color: 0x6d735f, transparent: true, opacity: 0.5 });
    const outline = new THREE.LineSegments(lines, lineMat);
    outline.renderOrder = 3;
    this.scene.add(outline);
  }

  private mergeSimple(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
    let total = 0;
    for (const g of geos) total += g.getAttribute('position').count;
    const pos = new Float32Array(total * 3);
    let o = 0;
    for (const g of geos) {
      const p = g.getAttribute('position');
      pos.set(p.array as Float32Array, o * 3);
      o += p.count;
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    return out;
  }

  private buildVial() {
    // Each street is an extruded ribbon (top + two sides), slightly lower than the blocks.
    const pos: number[] = [];
    const col: number[] = [];
    const topC = new THREE.Color(0xc4bcaa);
    const sideC = new THREE.Color(0xaea592);
    const tri = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      cx: number, cy: number, cz: number,
      c: THREE.Color
    ) => {
      pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b, c.r, c.g, c.b);
    };
    let idx = 0;
    for (const line of this.opts.vial.lines) {
      const pts = line.p;
      const half = Math.max(2.2, line.w / 2);
      const yTop = 0.52 + (idx % 11) * 0.02;
      const yBot = 0.1;
      idx++;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const x1 = pts[i], z1 = pts[i + 1];
        const x2 = pts[i + 2], z2 = pts[i + 3];
        let dx = x2 - x1, dz = z2 - z1;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        dx /= len;
        dz /= len;
        const nx = -dz * half, nz = dx * half;
        const ex = dx * half * 0.3, ez = dz * half * 0.3;
        const l1x = x1 - nx - ex, l1z = z1 - nz - ez;
        const r1x = x1 + nx - ex, r1z = z1 + nz - ez;
        const l2x = x2 - nx + ex, l2z = z2 - nz + ez;
        const r2x = x2 + nx + ex, r2z = z2 + nz + ez;
        // top
        tri(l1x, yTop, l1z, r1x, yTop, r1z, r2x, yTop, r2z, topC);
        tri(l1x, yTop, l1z, r2x, yTop, r2z, l2x, yTop, l2z, topC);
        // left side
        tri(l1x, yBot, l1z, l2x, yBot, l2z, l2x, yTop, l2z, sideC);
        tri(l1x, yBot, l1z, l2x, yTop, l2z, l1x, yTop, l1z, sideC);
        // right side
        tri(r1x, yBot, r1z, r2x, yBot, r2z, r2x, yTop, r2z, sideC);
        tri(r1x, yBot, r1z, r2x, yTop, r2z, r1x, yTop, r1z, sideC);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 1;
    this.scene.add(mesh);
  }

  private buildContexto() {
    const top = new THREE.Color(0xece5d6);
    const side = new THREE.Color(0xd9cfbd);
    const groups = new Map<string, { pos: number[]; col: number[] }>();
    const addTri = (
      grp: { pos: number[]; col: number[] },
      ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number,
      c: THREE.Color
    ) => {
      grp.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      grp.col.push(c.r, c.g, c.b, c.r, c.g, c.b, c.r, c.g, c.b);
    };
    const contour: THREE.Vector2[] = [];
    const holes: THREE.Vector2[][] = [];
    for (const m of this.opts.contexto.manzanas) {
      // Block massing from mean building height, kept below the trees' canopy.
      const h = Math.min(12, 1.2 + m.h * 0.8);
      const key = m.localidad ?? 'none';
      let grp = groups.get(key);
      if (!grp) {
        grp = { pos: [], col: [] };
        groups.set(key, grp);
      }
      for (const poly of m.polygons) {
        contour.length = 0;
        for (const [x, z] of poly.outer) contour.push(new THREE.Vector2(x, z));
        if (contour.length > 1) {
          const a = contour[0];
          const b = contour[contour.length - 1];
          if (a.x === b.x && a.y === b.y) contour.pop();
        }
        if (contour.length < 3) continue;
        holes.length = 0;
        for (const hh of poly.holes) {
          if (hh.length < 4) continue;
          const hv: THREE.Vector2[] = [];
          for (let i = 0; i < hh.length - 1; i++) hv.push(new THREE.Vector2(hh[i][0], hh[i][1]));
          holes.push(hv);
        }
        const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
        const all = holes.length ? contour.concat(...holes) : contour;
        for (const f of faces) {
          const a = all[f[0]];
          const b = all[f[1]];
          const c = all[f[2]];
          addTri(grp, a.x, h, a.y, b.x, h, b.y, c.x, h, c.y, top);
        }
        const n = contour.length;
        for (let i = 0; i < n; i++) {
          const p = contour[i];
          const q = contour[(i + 1) % n];
          addTri(grp, p.x, 0, p.y, q.x, 0, q.y, q.x, h, q.y, side);
          addTri(grp, p.x, 0, p.y, q.x, h, q.y, p.x, h, p.y, side);
        }
      }
    }
    for (const [key, grp] of groups) {
      if (!grp.pos.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(grp.pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(grp.col, 3));
      geo.computeVertexNormals();
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 1;
      this.scene.add(mesh);
      this.contextMats.set(key, mat);
    }
  }

  // ----------------------------------------------------------------- trees
  private buildTrees() {
    const { meta, trees } = this.opts;
    const geo = new THREE.BufferGeometry();
    this.pointsPos = new Float32Array(trees.count * 3);
    this.pointsCol = new Float32Array(trees.count * 3);
    const colors = SILHOUETTES.map((s) => new THREE.Color(s.dot));
    for (let i = 0; i < trees.count; i++) {
      const c = colors[trees.sil[i] % colors.length];
      this.pointsCol[i * 3] = c.r;
      this.pointsCol[i * 3 + 1] = c.g;
      this.pointsCol[i * 3 + 2] = c.b;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(this.pointsPos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.pointsCol, 3));
    geo.setDrawRange(0, trees.count);
    this.pointsMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uPixel: { value: this.renderer.getPixelRatio() } },
      vertexShader: `
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uPixel;
        void main() {
          vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float s = 9000.0 / max(-mv.z, 1.0);
          gl_PointSize = clamp(s, 2.9, 7.5) * uPixel;
        }`,
      fragmentShader: `
        varying vec3 vColor;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = dot(c, c);
          if (d > 0.25) discard;
          float a = smoothstep(0.25, 0.05, d);
          gl_FragColor = vec4(vColor, a * 0.96);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(geo, this.pointsMat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.scene.add(this.points);

    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    for (let s = 0; s < SILHOUETTES.length; s++) {
      const g = lowPolyGeometry(SILHOUETTES[s].id);
      const im = new THREE.InstancedMesh(g, mat, L1_CAPACITY);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.count = 0;
      im.frustumCulled = false;
      im.renderOrder = 7;
      this.scene.add(im);
      this.l1Meshes.push(im);
    }
    void meta;
    this.lodDirty = true;
  }

  private async loadModels() {
    if (this.l2Models || this.loadingModels) return;
    this.loadingModels = true;
    try {
      const models = await Promise.all(SILHOUETTES.map((s) => loadMergedModel(s.id)));
      this.l2Models = models.map((mod) => {
        const meshes: THREE.InstancedMesh[] = [];
        for (const part of mod.parts) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, L2_CAPACITY);
          im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          im.count = 0;
          im.frustumCulled = false;
          im.renderOrder = 8;
          this.scene.add(im);
          meshes.push(im);
        }
        return { ...mod, meshes };
      });
      this.lodDirty = true;
      this.lastLodT = 0;
    } catch (err) {
      console.warn('No se pudieron cargar los modelos detallados', err);
    } finally {
      this.loadingModels = false;
    }
  }

  setMask(mask: Uint8Array | null) {
    this.mask = mask;
    if (!mask) {
      this.visible = new Int32Array(this.opts.trees.count);
      for (let i = 0; i < this.visible.length; i++) this.visible[i] = i;
    } else {
      const list: number[] = [];
      for (let i = 0; i < mask.length; i++) if (mask[i]) list.push(i);
      this.visible = Int32Array.from(list);
    }
    if (this.selected >= 0 && this.mask && !this.mask[this.selected]) this.select(null);
    this.lodDirty = true;
    this.lastLodT = 0;
  }

  setActiveLocalidad(code: string | null) {
    this.activeLoc = code;
    for (const [id, { mat }] of this.locMeshes) {
      mat.opacity = code ? (id === code ? 0.72 : 0.14) : 0.45;
    }
    for (const [id, mat] of this.contextMats) {
      mat.color.setHex(!code || id === code ? 0xffffff : 0xbcb6a9);
    }
    for (const [id, { el }] of this.locLabels) {
      el.classList.toggle('loc-label--active', !!code && id === code);
    }
  }

  // -------------------------------------------------------------- camera/input
  flyToLocalidad(code: string) {
    const loc = this.opts.localidades.find((l) => l.code === code);
    if (!loc) return;
    this.desired.tx = loc.label[0];
    this.desired.tz = loc.label[1];
    this.desired.dist = Math.min(this.desired.dist, 9500);
    this.desired.dist = Math.max(this.desired.dist, 6500);
    this.desired.elev = clamp(this.desired.elev, 0.62, 1.05);
  }

  flyToBarrio(name: string) {
    const b = this.opts.barrios.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!b) return;
    this.desired.tx = b.label[0];
    this.desired.tz = b.label[1];
    this.desired.dist = Math.min(this.desired.dist, 2600);
    this.desired.elev = clamp(this.desired.elev, 0.6, 0.95);
  }

  flyToTree(index: number) {
    const t = this.opts.trees;
    this.desired.tx = t.xs[index];
    this.desired.tz = t.zs[index];
    this.desired.dist = Math.min(this.desired.dist, 520);
    this.desired.elev = clamp(this.desired.elev, 0.55, 0.8);
  }

  topView() {
    this.desired.elev = 1.5;
  }

  private homeView(): CamState {
    const { minX, maxX, minZ, maxZ } = this.opts.meta.bounds;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    if (this.camera.aspect < 0.85) {
      return { tx: cx, ty: 0, tz: cz, dist: 30500, yaw: 1.22, elev: 0.74 };
    }
    return { tx: cx - 1700, ty: 0, tz: cz, dist: 25500, yaw: 0.16, elev: 0.72 };
  }

  resetView() {
    this.desired = this.homeView();
  }

  zoomBy(factor: number) {
    this.desired.dist = clamp(this.desired.dist * factor, 140, 42000);
  }

  private bindControls() {
    const el = this.canvas;
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.dragMoved = 0;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinchDistStart = Math.hypot(a.x - b.x, a.y - b.y);
        this.pinchStart = this.desired.dist;
        this.dragMode = 'none';
      } else if (e.button === 2 || e.shiftKey || e.ctrlKey || e.metaKey) {
        this.dragMode = 'orbit';
      } else if (e.button === 0) {
        this.dragMode = 'pan';
      }
      el.classList.add('is-dragging');
    });

    el.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (prev) {
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pointers.size === 2) {
          const [a, b] = [...this.pointers.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (this.pinchDistStart > 0) {
            this.desired.dist = clamp(this.pinchStart * (this.pinchDistStart / Math.max(d, 1)), 140, 42000);
          }
          this.panBy(dx * 0.5, dy * 0.5);
          this.dragMoved += Math.abs(dx) + Math.abs(dy);
          return;
        }
        this.dragMoved += Math.abs(dx) + Math.abs(dy);
        if (this.dragMode === 'pan') {
          this.panBy(dx, dy);
        } else if (this.dragMode === 'orbit') {
          this.desired.yaw -= dx * 0.005;
          this.desired.elev = clamp(this.desired.elev + dy * 0.004, 0.18, 1.52);
        }
        return;
      }
      // hover
      const now = performance.now();
      if (now - this.lastHoverT < 70) return;
      this.lastHoverT = now;
      const idx = this.pickAt(e.clientX, e.clientY, 12);
      if (idx !== this.hoverHit) {
        this.hoverHit = idx;
        el.classList.toggle('is-hovering', idx >= 0);
      }
      this.opts.onHover(idx >= 0 ? this.hitFor(idx) : null, e.clientX, e.clientY);
    });

    const endPointer = (e: PointerEvent) => {
      const wasDragging = this.pointers.has(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchDistStart = 0;
      if (this.pointers.size === 0) {
        el.classList.remove('is-dragging');
        if (wasDragging && this.dragMoved < 6 && e.button === 0) {
          const idx = this.pickAt(e.clientX, e.clientY, 16);
          this.select(idx >= 0 ? idx : null);
        }
        this.dragMode = 'none';
      }
    };
    el.addEventListener('pointerup', endPointer);
    el.addEventListener('pointercancel', endPointer);
    el.addEventListener('pointerleave', () => {
      if (this.pointers.size === 0) {
        this.hoverHit = -1;
        el.classList.remove('is-hovering');
        this.opts.onHover(null, 0, 0);
      }
    });

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(e.deltaY * 0.0012);
        this.desired.dist = clamp(this.desired.dist * factor, 140, 42000);
      },
      { passive: false }
    );
  }

  private panBy(dx: number, dy: number) {
    const h = this.canvas.clientHeight || window.innerHeight;
    const wpp = (2 * this.current.dist * Math.tan((this.camera.fov * Math.PI) / 360)) / h;
    const y = this.desired.yaw;
    const rx = Math.cos(y), rz = -Math.sin(y);
    const fx = -Math.sin(y), fz = -Math.cos(y);
    this.desired.tx += -rx * dx * wpp + fx * dy * wpp;
    this.desired.tz += -rz * dx * wpp + fz * dy * wpp;
    const { minX, maxX, minZ, maxZ } = this.opts.meta.bounds;
    const pad = 4000;
    this.desired.tx = clamp(this.desired.tx, minX - pad, maxX + pad);
    this.desired.tz = clamp(this.desired.tz, minZ - pad, maxZ + pad);
  }

  private hitFor(index: number): TreeHit {
    const t = this.opts.trees;
    const o = this.opts.meta.origin;
    const x = t.xs[index];
    const z = t.zs[index];
    return {
      index,
      id: t.id[index],
      barrioIdx: t.barrio[index],
      locIdx: t.loc[index],
      silIdx: t.sil[index],
      x,
      z,
      lat: o.lat - z / o.mPerDegLat,
      lon: o.lon + x / o.mPerDegLon,
    };
  }

  private pickAt(cx: number, cy: number, radius: number): number {
    const rect = this.canvas.getBoundingClientRect();
    const px = cx - rect.left;
    const py = cy - rect.top;
    const r2 = radius * radius;
    const t = this.opts.trees;
    let best = -1;
    let bestD = r2;
    const v = this.v3;
    const cam = this.camera.position;
    for (let k = 0; k < this.visible.length; k++) {
      const i = this.visible[k];
      // tree trunk axis projected on screen: base (y=0) -> top (~9 m)
      v.set(t.xs[i], 0, t.zs[i]).project(this.camera);
      if (v.z < -1 || v.z > 1) continue;
      const ax = (v.x * 0.5 + 0.5) * rect.width;
      const ay = (-v.y * 0.5 + 0.5) * rect.height;
      v.set(t.xs[i], 9, t.zs[i]).project(this.camera);
      const bx = (v.x * 0.5 + 0.5) * rect.width;
      const by = (-v.y * 0.5 + 0.5) * rect.height;
      const abx = bx - ax;
      const aby = by - ay;
      const len2 = abx * abx + aby * aby;
      let u = len2 > 0.0001 ? ((px - ax) * abx + (py - ay) * aby) / len2 : 0;
      u = clamp(u, 0, 1);
      const sx = ax + abx * u;
      const sy = ay + aby * u;
      const dx = sx - px;
      const dy = sy - py;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        // prefer the tree closest to the camera when two overlap
        if (best >= 0 && d > bestD * 0.45) {
          const cur = (t.xs[i] - cam.x) ** 2 + (t.zs[i] - cam.z) ** 2;
          const old = (t.xs[best] - cam.x) ** 2 + (t.zs[best] - cam.z) ** 2;
          if (cur > old) continue;
        }
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  select(index: number | null) {
    this.selected = index ?? -1;
    if (this.selected >= 0) {
      const t = this.opts.trees;
      this.ring.position.set(t.xs[this.selected], 0.4, t.zs[this.selected]);
      this.ring.visible = true;
      this.opts.onSelect(this.hitFor(this.selected));
    } else {
      this.ring.visible = false;
      this.opts.onSelect(null);
    }
    this.lodDirty = true;
    this.lastLodT = 0;
  }

  // ------------------------------------------------------------------- LOD
  private updateLOD() {
    const t = this.opts.trees;
    const cam = this.camera.position;
    const camX = cam.x, camY = cam.y, camZ = cam.z;
    const l2i: number[] = [];
    const l2d: number[] = [];
    const l1i: number[] = [];
    const l1d: number[] = [];
    const modelsReady = !!this.l2Models;

    for (let k = 0; k < this.visible.length; k++) {
      const i = this.visible[k];
      const dx = t.xs[i] - camX;
      const dz = t.zs[i] - camZ;
      const d2 = dx * dx + camY * camY + dz * dz;
      if (modelsReady && d2 < D2_SQ) {
        l2i.push(i);
        l2d.push(d2);
      } else if (d2 < D1_SQ) {
        l1i.push(i);
        l1d.push(d2);
      }
    }

    if (l2i.length > L2_CAP) {
      const order = l2i.map((_, j) => j).sort((a, b) => l2d[a] - l2d[b]);
      const keep = order.slice(0, L2_CAP);
      const keepSet = new Set(keep);
      for (let j = 0; j < l2i.length; j++) {
        if (!keepSet.has(j)) {
          l1i.push(l2i[j]);
          l1d.push(l2d[j]);
        }
      }
      const kept = keep.map((j) => l2i[j]);
      l2i.length = 0;
      l2d.length = 0;
      l2i.push(...kept);
    }

    if (l1i.length > L1_CAP) {
      const order = l1i.map((_, j) => j).sort((a, b) => l1d[a] - l1d[b]);
      const keep = order.slice(0, L1_CAP);
      const kept = keep.map((j) => l1i[j]);
      l1i.length = 0;
      l1d.length = 0;
      l1i.push(...kept);
    }

    // --- L1 instanced blobs
    this.l1Counts.fill(0);
    const placed = new Set<number>();
    for (let j = 0; j < l1i.length; j++) {
      const i = l1i[j];
      const s = t.sil[i] % 6;
      const c = this.l1Counts[s];
      if (c >= L1_CAPACITY) continue;
      this.composeTreeMatrix(i, 1.8);
      this.l1Meshes[s].setMatrixAt(c, this.tmpM);
      this.l1Counts[s] = c + 1;
      placed.add(i);
    }
    for (let s = 0; s < this.l1Meshes.length; s++) {
      const im = this.l1Meshes[s];
      im.count = this.l1Counts[s];
      im.instanceMatrix.needsUpdate = true;
      im.visible = im.count > 0;
    }

    // --- L2 detailed models
    if (this.l2Models) {
      this.l2Counts.fill(0);
      for (let j = 0; j < l2i.length; j++) {
        const i = l2i[j];
        const s = t.sil[i] % 6;
        const c = this.l2Counts[s];
        if (c >= L2_CAPACITY) continue;
        this.composeTreeMatrix(i, 0);
        const entry = this.l2Models[s];
        for (const mesh of entry.meshes) mesh.setMatrixAt(c, this.tmpM);
        this.l2Counts[s] = c + 1;
        placed.add(i);
      }
      for (let s = 0; s < this.l2Models.length; s++) {
        const cnt = this.l2Counts[s];
        for (const mesh of this.l2Models[s].meshes) {
          mesh.count = cnt;
          mesh.instanceMatrix.needsUpdate = true;
          mesh.visible = cnt > 0;
        }
      }
    }

    // --- far points: everything visible that is not drawn as L1/L2
    let p = 0;
    const pos = this.pointsPos;
    const cols = this.pointsCol;
    const pal = SILHOUETTES.map((s) => new THREE.Color(s.dot));
    for (let k = 0; k < this.visible.length; k++) {
      const i = this.visible[k];
      if (placed.has(i)) continue;
      pos[p * 3] = t.xs[i];
      pos[p * 3 + 1] = 2.25;
      pos[p * 3 + 2] = t.zs[i];
      const c = pal[t.sil[i] % 6];
      cols[p * 3] = c.r;
      cols[p * 3 + 1] = c.g;
      cols[p * 3 + 2] = c.b;
      p++;
    }
    const geo = this.points.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    geo.setDrawRange(0, p);
  }

  private composeTreeMatrix(i: number, yBase: number) {
    const t = this.opts.trees;
    const id = t.id[i];
    const rot = hash01(id, 11) * TAU;
    const s = 0.82 + hash01(id, 23) * 0.5;
    const sy = s * (0.88 + hash01(id, 37) * 0.3);
    this.tmpQ.setFromEuler(this.tmpE.set(0, rot, 0));
    this.tmpP.set(t.xs[i], yBase, t.zs[i]);
    this.tmpS.set(s, sy, s);
    this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
  }

  // ------------------------------------------------------------------- frame
  private updateCamera(k: number) {
    const d = this.desired;
    const c = this.current;
    c.tx += (d.tx - c.tx) * k;
    c.ty += (d.ty - c.ty) * k;
    c.tz += (d.tz - c.tz) * k;
    c.dist += (d.dist - c.dist) * k;
    c.yaw += (d.yaw - c.yaw) * k;
    c.elev += (d.elev - c.elev) * k;
    const ce = Math.cos(c.elev);
    this.camera.position.set(
      c.tx + c.dist * ce * Math.sin(c.yaw),
      c.ty + c.dist * Math.sin(c.elev),
      c.tz + c.dist * ce * Math.cos(c.yaw)
    );
    this.camera.lookAt(c.tx, c.ty, c.tz);

    // Dynamic near plane keeps depth precision high at far views (no z-fighting
    // between the ground, localidad fills, street ribbons and block plinths).
    const near = clamp(c.dist * 0.02, 5, 600);
    if (Math.abs(near - this.camera.near) > 0.5) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
  }

  private updateLabels() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const v = this.v3;
    for (const [code, { el, pos }] of this.locLabels) {
      v.set(pos[0], 0.5, pos[1]).project(this.camera);
      const activeOk = !this.activeLoc || this.activeLoc === code;
      const visible = activeOk && v.z > -1 && v.z < 1 && this.current.dist > 1100;
      if (!visible) {
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        continue;
      }
      const rawX = (v.x * 0.5 + 0.5) * w;
      const rawY = (-v.y * 0.5 + 0.5) * h;
      const x = clamp(rawX, 78, w - 78);
      const y = clamp(rawY, 30, h - 30);
      const off = rawX < -60 || rawX > w + 60 || rawY < -40 || rawY > h + 40;
      el.style.opacity = off ? '0' : '1';
      el.style.pointerEvents = off ? 'none' : 'auto';
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      void code;
    }
  }

  private tick = () => {
    this.raf = requestAnimationFrame(this.tick);
    const now = performance.now();
    const dt = Math.min((now - this.lastT) / 1000, 0.05);
    this.lastT = now;

    const k = 1 - Math.exp(-dt * 9);
    this.updateCamera(k);

    const c = this.current;
    const moved =
      Math.abs(c.dist - this.lastLodDist) / Math.max(this.lastLodDist, 1) > 0.06 ||
      Math.hypot(c.tx - this.lastLodTx, c.tz - this.lastLodTz) > 140;
    if ((this.lodDirty || moved) && now - this.lastLodT > 90) {
      this.updateLOD();
      this.lodDirty = false;
      this.lastLodT = now;
      this.lastLodDist = c.dist;
      this.lastLodTx = c.tx;
      this.lastLodTz = c.tz;
    }

    if (this.ring.visible) {
      const s = 1 + Math.sin(now * 0.004) * 0.12;
      this.ring.scale.set(s, s, 1);
      this.ringMat.opacity = 0.75 + Math.sin(now * 0.004) * 0.2;
    }

    this.updateLabels();
    this.renderer.render(this.scene, this.camera);
  };

  get distance() {
    return this.current.dist;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.renderer.dispose();
  }
}
