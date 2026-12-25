import '@fontsource-variable/fraunces';
import '@fontsource-variable/inter';
import './styles.css';
import {
  loadMeta,
  loadJson,
  loadTrees,
  fmtInt,
  type Meta,
  type TreeData,
  type TreeHit,
  type LocalidadGeo,
  type BarrioGeo,
  type Contexto,
  type VialLine,
} from './data';
import { MapScene } from './scene';
import { SILHOUETTES } from './silhouettes';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const LOC_DOT: Record<string, string> = {
  '01': '#4f8a5a',
  '02': '#c2923c',
  '03': '#7d8b4e',
  '04': '#b9774f',
  '05': '#8f8269',
  none: '#a9a397',
};

type LocFilter = string | 'all';
type LocCode = string | 'none';

interface State {
  loc: LocFilter;
  barrio: string | null;
}

const state: State = { loc: 'all', barrio: null };
let scene: MapScene;
let META: Meta;
let TREES: TreeData;

function setLoading(text: string) {
  const el = document.getElementById('loading-text');
  if (el) el.textContent = text;
}

async function boot() {
  const meta: Meta = await loadMeta();
  setLoading('Cargando árboles y mapa…');

  const [trees, locData, barriosData, vial, contexto] = await Promise.all([
    loadTrees(meta),
    loadJson<{ localidades: LocalidadGeo[] }>('localidades.json'),
    loadJson<{ barrios: BarrioGeo[] }>('barrios.json'),
    loadJson<{ lines: VialLine[] }>('vial.json'),
    loadJson<Contexto>('contexto.json'),
  ]);

  META = meta;
  TREES = trees;
  buildStaticUI(meta);

  scene = new MapScene({
    container: $('stage'),
    labelsEl: $('labels'),
    meta,
    trees,
    localidades: locData.localidades,
    barrios: barriosData.barrios,
    vial,
    contexto,
    onHover: (hit, x, y) => showTooltip(meta, hit, x, y),
    onSelect: (hit) => {
      showDetail(meta, hit);
      if (hit && scene.distance > 1600) scene.flyToTree(hit.index);
    },
    onLocalidadClick: (code) => pickLocalidad(code),
  });

  bindUI(meta, trees, barriosData.barrios);
  applyFilters();

  requestAnimationFrame(() => {
    const loading = document.getElementById('loading');
    loading?.classList.add('loading--done');
    setTimeout(() => loading?.remove(), 900);
  });
}

// ------------------------------------------------------------------ static UI
function buildStaticUI(meta: Meta) {
  $('intro-total').textContent = fmtInt(meta.totalTrees);
  $('intro-barrios').textContent = fmtInt(meta.barrios.length - 1);
  $('intro-locs').textContent = fmtInt(meta.localidades.filter((l) => l.code).length);
  $('intro-year').textContent = String(meta.year);
  $('count-main').textContent = fmtInt(meta.totalTrees);

  const legend = $('legend-items');
  const shortNames = ['Globosa', 'Paraguas', 'Columnar', 'Abierta', 'Xerófita', 'Palma'];
  legend.innerHTML = meta.siluetas
    .map((s, i) => {
      const c = '#' + SILHOUETTES[i].dot.toString(16).padStart(6, '0');
      return `<span class="legend__item" title="${s.name}"><i class="legend__dot" style="background:${c}"></i>${shortNames[i] ?? s.name}</span>`;
    })
    .join('');
}

function buildChips(meta: Meta) {
  const wrap = $('loc-chips');
  const chips: { code: LocCode | 'all'; name: string; count: number; dot: string }[] = [
    { code: 'all', name: 'Todas', count: meta.totalTrees, dot: 'transparent' },
    ...meta.localidades
      .filter((l) => l.code)
      .map((l) => ({ code: l.code as LocCode, name: l.name, count: l.count, dot: LOC_DOT[l.code as string] })),
  ];
  const sin = meta.localidades.find((l) => l.code === null);
  if (sin) chips.push({ code: 'none', name: 'Sin localidad', count: sin.count, dot: LOC_DOT.none });

  wrap.innerHTML = chips
    .map(
      (c) =>
        `<button type="button" class="chip" data-code="${c.code}" title="${fmtInt(c.count)} árboles">${
          c.code !== 'all' ? `<i class="chip__dot" style="background:${c.dot}"></i>` : ''
        }<span>${c.name}</span></button>`
    )
    .join('');

  wrap.querySelectorAll<HTMLButtonElement>('.chip').forEach((btn) => {
    btn.addEventListener('click', () => pickLocalidad(btn.dataset.code as LocCode | 'all'));
  });
}

function updateChips() {
  document.querySelectorAll<HTMLButtonElement>('#loc-chips .chip').forEach((btn) => {
    const code = btn.dataset.code as string;
    const active = (state.loc === 'all' && code === 'all') || state.loc === code;
    btn.classList.toggle('chip--active', active);
  });
}

function buildSummary(meta: Meta, total: number, locCounts: number[], filtered: boolean) {
  $('count-main').textContent = fmtInt(total);
  $('summary-note').textContent = filtered
    ? `de ${fmtInt(meta.totalTrees)} en el inventario`
    : 'en el inventario · 2017';

  const rows = meta.localidades.map((l, idx) => ({
    code: l.code === null ? 'none' : (l.code as string),
    name: l.code === null ? 'Sin localidad' : l.name,
    count: locCounts[idx],
    dot: l.code === null ? LOC_DOT.none : LOC_DOT[l.code],
  }));
  const max = Math.max(1, ...rows.map((r) => r.count));
  const bars = $('bars');
  bars.innerHTML = rows
    .map(
      (r) => `
      <button type="button" class="bar-row ${
        state.loc === r.code ? 'bar-row--active' : ''
      }" data-code="${r.code}">
        <span class="bar-row__label"><i class="bar-row__dot" style="background:${r.dot}"></i>${r.name}</span>
        <span class="bar-row__val">${fmtInt(r.count)}</span>
        <span class="bar-row__track"><i class="bar-row__fill" style="width:${((r.count / max) * 100).toFixed(1)}%"></i></span>
      </button>`
    )
    .join('');
  bars.querySelectorAll<HTMLButtonElement>('.bar-row').forEach((btn) => {
    btn.addEventListener('click', () => pickLocalidad(btn.dataset.code as LocCode));
  });
}

// -------------------------------------------------------------------- filters
function applyFilters() {
  const meta = META;
  const trees = TREES;
  const locIdx = state.loc === 'all' ? -1 : state.loc === 'none' ? 5 : Number(state.loc) - 1;
  const barrioIdx = state.barrio ? meta.barrios.indexOf(state.barrio) : -1;
  const filtered = locIdx >= 0 || barrioIdx >= 0;

  const locCounts = [0, 0, 0, 0, 0, 0];
  let total = 0;

  if (!filtered) {
    total = trees.count;
    for (let i = 0; i < trees.count; i++) locCounts[trees.loc[i]]++;
    scene.setMask(null);
  } else {
    const mask = new Uint8Array(trees.count);
    for (let i = 0; i < trees.count; i++) {
      if (locIdx >= 0 && trees.loc[i] !== locIdx) continue;
      if (barrioIdx >= 0 && trees.barrio[i] !== barrioIdx) continue;
      mask[i] = 1;
      total++;
      locCounts[trees.loc[i]]++;
    }
    scene.setMask(mask);
  }

  scene.setActiveLocalidad(state.loc !== 'all' && state.loc !== 'none' ? state.loc : null);
  updateChips();
  buildSummary(meta, total, locCounts, filtered);

  const barrioChip = $('barrio-chip');
  if (state.barrio) {
    $('barrio-chip-name').textContent = state.barrio;
    barrioChip.hidden = false;
  } else {
    barrioChip.hidden = true;
  }
}

function pickLocalidad(code: LocCode | 'all') {
  if (code === 'all') {
    state.loc = 'all';
  } else if (state.loc === code) {
    state.loc = 'all';
  } else {
    state.loc = code;
  }
  const meta = META;
  if (state.loc !== 'all' && state.loc !== 'none') {
    const loc = meta.localidades.find((l) => l.code === state.loc);
    if (loc?.label) scene.flyToLocalidad(state.loc);
  }
  applyFilters();
}

function applyBarrio(name: string) {
  const meta = META;
  const match = meta.barrios.find((b) => b.toLowerCase() === name.trim().toLowerCase());
  if (!match) return false;
  state.barrio = match;
  const input = $<HTMLInputElement>('search-input');
  input.value = match;
  $('search-clear').hidden = false;
  scene.flyToBarrio(match);
  applyFilters();
  return true;
}

function clearBarrio() {
  state.barrio = null;
  $<HTMLInputElement>('search-input').value = '';
  $('search-clear').hidden = true;
  applyFilters();
}

// -------------------------------------------------------------------- tooltip
function showTooltip(meta: Meta, hit: TreeHit | null, x: number, y: number) {
  const el = $('tooltip');
  if (!hit) {
    el.hidden = true;
    return;
  }
  const barrio = meta.barrios[hit.barrioIdx] ?? 'Sin barrio registrado';
  const loc = hit.locIdx < 5 ? meta.localidades[hit.locIdx].name : 'Sin localidad registrada';
  el.textContent = `${barrio} · ${loc}`;
  el.hidden = false;
  const pad = 14;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const left = Math.min(window.innerWidth - w - 8, x + pad);
  const top = Math.min(window.innerHeight - h - 8, y + pad);
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${Math.max(8, top)}px`;
}

// ----------------------------------------------------------------------- UI
function bindUI(meta: Meta, trees: TreeData, _barrios: BarrioGeo[]) {
  buildChips(meta);

  // intro
  const intro = $('intro');
  const hideIntro = () => {
    intro.classList.add('intro--hidden');
    intro.setAttribute('aria-hidden', 'true');
    document.body.classList.add('is-started');
  };
  $('start-btn').addEventListener('click', hideIntro);

  // panel plegable (en móvil arranca plegado para dejar ver el mapa)
  const panel = $('panel');
  const panelToggle = $<HTMLButtonElement>('panel-toggle');
  const setPanelCollapsed = (collapsed: boolean) => {
    panel.classList.toggle('panel--collapsed', collapsed);
    panelToggle.setAttribute('aria-expanded', String(!collapsed));
    panelToggle.textContent = collapsed ? '+' : '−';
    panelToggle.setAttribute('aria-label', collapsed ? 'Mostrar filtros' : 'Ocultar filtros');
  };
  if (window.matchMedia('(max-width: 760px)').matches) setPanelCollapsed(true);
  panelToggle.addEventListener('click', () => setPanelCollapsed(!panel.classList.contains('panel--collapsed')));

  // búsqueda con desplegable propio (sin datalist nativo)
  const input = $<HTMLInputElement>('search-input');
  const searchWrap = $('search');
  const resultsEl = $<HTMLUListElement>('search-results');
  const clearBtn = $('search-clear');

  const barrioCounts = new Uint32Array(meta.barrios.length);
  for (let i = 0; i < trees.count; i++) barrioCounts[trees.barrio[i]]++;
  const barrioList = meta.barrios
    .map((name, idx) => ({ name, idx, count: barrioCounts[idx] }))
    .filter((b) => b.idx > 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));

  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let matches: { name: string; count: number }[] = [];
  let active = -1;

  const closeResults = () => {
    resultsEl.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    active = -1;
  };

  const paintActive = () => {
    resultsEl.querySelectorAll<HTMLElement>('.search__option').forEach((el, i) => {
      el.classList.toggle('search__option--active', i === active);
      el.setAttribute('aria-selected', String(i === active));
      if (i === active) el.scrollIntoView({ block: 'nearest' });
    });
  };

  const chooseBarrio = (name: string) => {
    closeResults();
    if (applyBarrio(name)) {
      clearBtn.hidden = false;
      input.blur();
    }
  };

  const showResults = () => {
    const raw = input.value.trim();
    const q = norm(raw);
    if (!q) {
      closeResults();
      return;
    }
    const starts = barrioList.filter((b) => norm(b.name).startsWith(q));
    const contains = barrioList.filter((b) => !norm(b.name).startsWith(q) && norm(b.name).includes(q));
    matches = [...starts, ...contains].slice(0, 8);
    active = matches.length ? 0 : -1;
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    if (!matches.length) {
      resultsEl.innerHTML = `<li class="search__empty" role="presentation">Sin resultados para «${esc(raw)}»</li>`;
    } else {
      resultsEl.innerHTML = matches
        .map(
          (b, i) =>
            `<li role="presentation"><button type="button" class="search__option${
              i === 0 ? ' search__option--active' : ''
            }" role="option" tabindex="-1" aria-selected="${i === 0}" data-name="${esc(b.name)}"><span>${esc(
              b.name
            )}</span><small>${fmtInt(b.count)}</small></button></li>`
        )
        .join('');
    }
    resultsEl.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    resultsEl.querySelectorAll<HTMLButtonElement>('.search__option').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => chooseBarrio(btn.dataset.name!));
    });
  };

  input.addEventListener('input', () => {
    clearBtn.hidden = input.value.length === 0;
    showResults();
  });
  input.addEventListener('focus', () => {
    if (input.value.trim()) showResults();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      if (resultsEl.hidden) showResults();
      e.preventDefault();
      if (matches.length) {
        active = (active + 1) % matches.length;
        paintActive();
      }
    } else if (e.key === 'ArrowUp') {
      if (!resultsEl.hidden && matches.length) {
        e.preventDefault();
        active = (active - 1 + matches.length) % matches.length;
        paintActive();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!resultsEl.hidden && active >= 0 && matches[active]) {
        chooseBarrio(matches[active].name);
      } else {
        const ok = applyBarrio(input.value);
        const empty = input.value.trim() === '';
        if ((ok || empty) && !empty) {
          closeResults();
          input.blur();
        } else if (empty) {
          clearBarrio();
          closeResults();
          input.blur();
        } else {
          showResults();
        }
      }
    } else if (e.key === 'Escape') {
      if (!resultsEl.hidden) {
        e.stopPropagation();
        closeResults();
      }
    }
  });
  clearBtn.addEventListener('click', () => {
    clearBarrio();
    closeResults();
    input.focus();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!searchWrap.contains(e.target as Node)) closeResults();
  });
  $('barrio-chip-clear').addEventListener('click', () => {
    clearBarrio();
    closeResults();
  });

  // cámara
  $('btn-zoom-in').addEventListener('click', () => scene.zoomBy(0.7));
  $('btn-zoom-out').addEventListener('click', () => scene.zoomBy(1.42));
  $('btn-top').addEventListener('click', () => scene.topView());
  $('btn-reset').addEventListener('click', () => scene.resetView());

  // detalle
  const detail = $('detail');
  $('detail-close').addEventListener('click', () => scene.select(null));

  // reset general desde la marca
  $('home-link').addEventListener('click', () => {
    state.loc = 'all';
    state.barrio = null;
    input.value = '';
    $('search-clear').hidden = true;
    closeResults();
    scene.resetView();
    scene.select(null);
    applyFilters();
  });

  // acerca de
  const dlg = $<HTMLDialogElement>('about-dialog');
  const openAbout = () => dlg.showModal();
  $('about-btn').addEventListener('click', openAbout);
  $('intro-about').addEventListener('click', openAbout);
  $('about-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });

  // teclado
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
    if (e.key === '/' && !typing) {
      e.preventDefault();
      input.focus();
    } else if (e.key === 'Escape' && !typing) {
      if (!dlg.open && !detail.hidden) scene.select(null);
    }
  });
}

function showDetail(meta: Meta, hit: TreeHit | null) {
  const detail = $('detail');
  if (!hit) {
    detail.hidden = true;
    return;
  }
  const barrio = meta.barrios[hit.barrioIdx] ?? 'Sin barrio registrado';
  const loc = hit.locIdx < 5 ? meta.localidades[hit.locIdx].name : 'Sin localidad registrada';
  const silueta = meta.siluetas[hit.silIdx]?.name ?? '—';
  $('detail-title').textContent = `Árbol #${hit.id}`;
  $('detail-barrio').textContent = barrio;
  $('detail-localidad').textContent = loc;
  $('detail-silueta').textContent = silueta;
  $('detail-coords').textContent = `${hit.lat.toFixed(5)}, ${hit.lon.toFixed(5)}`;
  detail.hidden = false;
}

boot().catch((err) => {
  console.error(err);
  setLoading(`No se pudo cargar el mapa: ${(err as Error).message}`);
});

export type { BarrioGeo };
