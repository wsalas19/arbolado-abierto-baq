# Especificación — Arbolado BQ 3D
**Mapa interactivo 3D del arbolado urbano de Barranquilla**

Versión: 0.2 (alcance v1 acordado) · Idioma del sitio: español · Nombre: *Arbolado BQ 3D*

---

## 1. Visión

Sitio estático, sin backend, **en español**, que convierte el inventario de árboles
de Barranquilla en una **maqueta 3D viva y bella**: carga rápida, 60 fps, y permite
entender *dónde* y *cuánto* arbolado hay por barrio y localidad.

**Objetivos**

- Explorar los **78.819 árboles** del inventario 2017 en 3D.
- Señalizar localidad/barrio y contextualizar con la trama urbana.
- Modelar los árboles con **siluetas ilustrativas creadas con Sculta** y, si aporta,
  un pequeño kit de contexto también con Sculta.
- Ser rápido, accesible, responsive y visualmente distintivo.

**No-objetivos (v1):** especies reales (no hay registro público), panel de capas
conmutables, parques/agua/estrato/NDVI como capas, backend, cuentas, edición de
datos, AR, mediciones dendrométricas.

---

## 2. Datos

### 2.1 Inventario de árboles (`green-bq/data/raw/arboles.geojson`)

| Hecho | Valor |
| :--- | :--- |
| Puntos | 78.819 (todos `Point`) |
| Campos | `objectid`, `fecha_inventario`, `nombre_barrio`, `localidad` |
| Especie / familia / altura / DAP | **No existen en el inventario** |
| Fecha | 2017-03-31 (único valor) |
| Sin barrio / sin localidad | 5.588 / 5.842 → se conservan como «Sin dato» |
| Barrios con nombre | 183 |
| Por localidad | 01: 9.851 · 02: 19.117 · 03: 21.902 · 04: 12.339 · 05: 9.768 · sin dato: 5.842 |
| BBox | lon −74.9195…−74.7587 · lat 10.9183…11.0759 |
| Teselas 0,01° | 124 · mediana 566 · máx. 1.906 árboles |

### 2.2 Localidades (mapeo confirmado oficialmente)

Capa `ordenamiento/unidadesadministrativas` layer 1 (Barrios) y layer 3 (Localidades):

`01` Riomar · `02` Norte - centro histórico · `03` Suroccidente · `04` Suroriente · `05` Metropolitana.

### 2.3 Contexto y señalización (ver `docs/DATA.md`)

- **Localidades oficiales** (5 polígonos) y **barrios oficiales** (191) desde MiCiudad.
- **Nomenclatura vial** (18.837 líneas) y **manzanas** (8.292) como contexto urbano.
- **Construcción** (296.694 huellas vigentes con `altura_total_construccion`) —
  deseable para volúmenes de contexto; pesada, se baja por partes.
- Respaldos locales en `green-bq/data/raw/`: `barrios.geojson`, `lotes_ciudad.geojson`,
  `estrato_manzanas_ciudad.geojson`, `walk_graph.graphml`, `barranquilla_boundary.geojson`.

### 2.4 Política de datos

- La capa de árboles y los archivos de MiCiudad se copian a `data/raw/` de este
  proyecto; el sitio solo publica binarios derivados y simplificados en `public/data/`.
- **Nunca** copiar `gee-service-account.json`, `mapillary_token.txt` ni `data/raw` de
  `green-bq` completo.
- Aviso visible: inventario de 2017; las siluetas son ilustrativas.

---

## 3. Alcance funcional v1

| # | Capacidad | Detalle |
| :--- | :--- | :--- |
| F1 | Escena 3D de Barranquilla | suelo/maqueta, límites de localidad, trazado vial sutil, contexto urbano opcional |
| F2 | Capa de arbolado | 78.819 árboles con LOD de 3 niveles (puntos → silueta → modelo Sculta) |
| F3 | Señalización | etiquetas flotantes de las 5 localidades, resaltado de localidad activa, nombre de barrio/localidad en hover y ficha |
| F4 | Ficha del árbol | clic → ID, barrio, localidad, fecha, silueta ilustrativa, coordenadas (lat/lon) |
| F5 | Búsqueda y filtros | buscar barrio; chips de localidad; «Sin dato»; el resumen se recalcula |
| F6 | Panel de resumen | totales + ranking por localidad/barrio; recalculado con filtros |
| F7 | Cámara | órbita/paneo/zoom amortiguado; vista general; «Vista cenital»; «Restablecer» |
| F8 | Portada y créditos | intro con cifras; modal «Acerca de los datos» |
| F9 | Responsive | escritorio y móvil (hoja inferior); teclado y táctil |

**Sin panel de capas conmutables en v1.**

---

## 4. Arquitectura técnica

**Vite + TypeScript (strict) + Three.js puro**, sin framework de UI ni map library.
Estilo «maqueta cartográfica» con vectores propios; sin tiles externos, sin API keys,
sin rastreo. Build estático en `dist/`.

```
Navegador
 └─ Three.js
     ├─ scene/   renderer, cámara, controles, luces, suelo, localidades, vial, contexto
     ├─ trees/   LOD (puntos GPU / silueta instanciada / modelo Sculta), culling por tesela, picking
     ├─ models/  carga perezosa de GLB + catálogo de siluetas
     ├─ ui/      HTML semántico + CSS: portada, buscador, filtros, ficha, resumen, leyenda
     └─ data/    loader binario, codec, types, store
```

- **Proyección:** EPSG:9377 → origen local en metros → cuantización `uint16`
  (~0,5 m). Lat/lon solo para la ficha.
- **Pipeline:** Python 3.12 (`.venv` de `green-bq` con geopandas/shapely/pyogrio)
  → `scripts/prepare_map_data.py`.
- **Modelos:** Sculta (CLI/MCP ya instalado).

---

## 5. Estrategia 3D y modelos Sculta

### 5.1 Siluetas ilustrativas (6)

| id | Nombre UI | Rasgos |
| :--- | :--- | :--- |
| `globosa` | Copa globosa densa | copa redondeada, tronco medio |
| `paraguas` | Copa paraguas extendida | copa achatada y ancha, tronco robusto |
| `columnar` | Copa columnar | copa alta y estrecha, cónica |
| `abierta` | Copa abierta irregular | ramas visibles, copa dispersa |
| `xerofita` | Copa xerófita baja | porte bajo, copa irregular |
| `palma` | Palma | estípite y frondas |

- Asignación determinista por `hash(objectid)` (~1/6 cada una; ponderable).
- Etiqueta: *«Silueta ilustrativa»* y aviso: *«El inventario de 2017 no registra
  especie; estas siluetas son ilustrativas.»*
- Pipeline Sculta: `models/trees/<id>.sculta` → `sculta eval --strict --scene` →
  `models/out/<id>.glb` + `models/previews/<id>.png` (4 vistas).

Reglas de malla:

- Multiparte (`--scene`) con partes y materiales nombrados: `tronco`, `follaje`, `flor` (opcional).
- Primitivas: `loft`/`revolve`/`tube` para troncos y palmas; `icosphere`/`sphere`/`cone`
  con `array`/`inst` para masas de follaje; `mat(...)` con paleta botánica.
- 80–350 triángulos por modelo; GLB ≤ 20 KB; ≤ 2 materiales por modelo.
- Sin booleanas entre tronco y follaje (no se requiere watertight).

### 5.2 Kit de contexto con Sculta (a evaluar en M1)

- Props de señalización low-poly (balizas/placas de localidad) y/o arquetipos
  volumétricos (`edificio_bajo`, `edificio_medio`, `manzana_base`) informados por
  `altura_total_construccion` / `total_pisos`.
- Si las huellas reales de `Construcción` se extruyen directamente con mejor
  fidelidad y rendimiento, el contexto usa las huellas y Sculta aporta solo los props.
- Criterio: el contexto no compite con los árboles ni rompe el presupuesto de §8.

### 5.3 LOD de árboles

| Nivel | Cuándo | Render |
| :--- | :--- | :--- |
| L0 | vista general (> ~4 km) | puntos GPU, 1 draw call (78.819) |
| L1 | barrio (~500 m–4 km) | silueta instanciada (~20 tris), tope ~15.000 visibles |
| L2 | cercano (< ~500 m) | GLB Sculta en `InstancedMesh`, tope ~2.500, rotación/escala deterministas por `objectid` |

Transiciones por distancia con histéresis, culling por tesela, sin shadow maps
(usar sombra de contacto suave/direccional barata).

---

## 6. Diseño visual y UX

- **Dirección:** maqueta de arquitectura caribeña — fondo arena cálido, tinta verde
  profunda, acentos coral/amarillo flamboyán, agua turquesa; low-poly con luz suave.
- **Tipografía:** Fraunces (títulos, cifras) + Inter (UI), WOFF2 auto-hospedadas y
  subseteadas. Tema claro; modo noche opcional.
- **Composición:**
  - Portada sobre la escena: *«Árboles de Barranquilla»*; subtítulo *«78.819 árboles
    en 3D»*; 184 barrios · 5 localidades · inventario 2017; CTA *«Explorar el mapa»*
    y *«Acerca de los datos»*.
  - Barra superior: marca · buscador · *Acerca de*.
  - Panel izquierdo plegable: filtros de localidad (chips) y barrio; resumen con
    barras por localidad.
  - Leyenda inferior izquierda: siluetas + señalización de localidad.
  - Ficha lateral derecha (móvil: hoja inferior): `Árbol #<id>`, barrio, localidad,
    fecha, silueta, lat/lon.
  - Controles: arrastrar = pan; rueda/pinza = zoom; clic derecho o Ctrl+arrastrar =
    orbitar/inclinar; botones *Vista cenital* / *Restablecer*.
- **Accesibilidad:** WCAG 2.1 AA, teclado (`/` buscar, `Esc` cerrar), `lang="es-CO"`,
  `prefers-reduced-motion`, fallback HTML con tabla/resumen por localidad, formato
  `es-CO` (`78.819`).
- **Copy:** «Sin barrio registrado», «Sin localidad registrada»; fechas `es-CO`.

---

## 7. Pipeline de datos y contratos

`scripts/prepare_map_data.py`:

| Salida | Contenido | Presupuesto |
| :--- | :--- | :--- |
| `meta.json` | totales, localidades, barrios, teselas, bbox, versión, año | ≤ 15 KB |
| `trees.bin` | posiciones cuantizadas + barrio/localidad/silueta + id, ordenado por tesela | ≤ 1,2 MB crudo (≈ 0,7 MB gz) |
| `localidades.bin` | 5 polígonos oficiales simplificados + etiquetas | ≤ 60 KB gz |
| `barrios.bin` | barrios simplificados para hover/etiquetas (opcional) | ≤ 300 KB gz |
| `vial.bin` | nomenclatura vial simplificada (o respaldo `walk_graph`) | ≤ 900 KB gz |
| `contexto.bin` | volúmenes de construcción/manzanas simplificados (si hay capa) | ≤ 1,2 MB gz |
| `models/*.glb` | siluetas + kit de contexto | ≤ 20 KB por modelo |

Validaciones automáticas: 78.819 árboles; suma por localidad = total; sin NaN;
localidad ∈ {01–05, null}; round-trip de cuantización < 1 m.

---

## 8. Presupuestos de rendimiento

| Métrica | Objetivo |
| :--- | :--- |
| Carga hasta mapa interactivo | ≤ 700 KB gzip; shell+CSS ≤ 40 KB; Three.js ≤ 175 KB |
| LCP / TTI / INP / CLS | ≤ 2,5 s (4G móvil) · ≤ 2,5 s · < 200 ms · < 0,05 |
| FPS | ≥ 55 escritorio, ≥ 30 móvil; pixelRatio ≤ 2 |
| Draw calls / triángulos típicos | ≤ 30 / ≤ 150k |
| Lighthouse | ≥ 95 escritorio · ≥ 90 móvil |

Técnicas: carga progresiva (meta → árboles → modelos), `InstancedMesh`, culling por
teselas, LOD, sin post-procesado, WOFF2 subseteadas, `content-visibility` en paneles,
sin analítica de terceros.

---

## 9. Estructura del proyecto

```
arbolado-bq-3d/
  README.md
  docs/SPEC.md · docs/DATA.md
  index.html · package.json · vite.config.ts · tsconfig.json
  src/
    main.ts · styles/
    scene/     renderer.ts camera.ts controls.ts ground.ts localidades.ts streets.ts contextBuildings.ts
    trees/     treeLayer.ts lods.ts tiles.ts picking.ts
    models/    loader.ts catalog.ts
    ui/        panels.ts search.ts detail.ts legend.ts copy.es.ts
    data/      loader.ts codec.ts types.ts store.ts
  scripts/prepare_map_data.py
  models/      trees/*.sculta  context/*.sculta  out/*.glb  previews/*.png
  data/raw/    (descargas; no se publica)
  public/data/ (binarios derivados)
  tests/
```

---

## 10. Fases

| Fase | Entregable | Criterio de hecho |
| :--- | :--- | :--- |
| M0 · Datos | `prepare_map_data.py` + binarios + `meta.json` | validaciones y tamaños en presupuesto |
| M1 · Modelos | 6 siluetas + kit de contexto/props a evaluar | GLBs ≤ 20 KB/≤ 350 tris; previews revisadas |
| M2 · Escena | renderer 3D, LOD, señalización de localidad, contexto | 78.819 árboles a ≥ 55 fps escritorio; sin errores de consola |
| M3 · Interfaz | UI en español: portada, búsqueda, filtros, ficha, resumen | flujo completo ratón/teclado/táctil |
| M4 · QA y deploy | tests, Lighthouse, build estático | presupuestos §8 cumplidos; build reproducible |

---

## 11. Fuera de alcance / futuro

- **Modo especies:** si aparece un inventario por árbol con `especie`, `familia`,
  `altura_m`, `dap_cm`, se activa el catálogo de especies con modelos fieles y
  estadísticas de composición. El contrato de datos queda preparado.
- Capas conmutables (parques, agua, arroyos, estrato, NDVI).
- PWA/offline, modo historia guiado, compartir vistas por URL.

---

## 12. Fuentes y créditos

- Inventario de arbolado urbano, Alcaldía de Barranquilla / Barranquilla Verde (2017).
- Capas de localidades, barrios, nomenclatura vial, manzanas y construcción:
  MiCiudad — Alcaldía de Barranquilla / Secretaría de Planeación.
- Análisis complementario: `green-bq` (BSGEA).
