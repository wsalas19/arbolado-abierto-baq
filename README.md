# Arbolado Abierto BAQ

Catálogo y visualización 3D de los árboles de Barranquilla. **Piloto: Barrio Abajo**
(localidad Norte - Centro Histórico, ~85,9 ha).

Incluye el **contexto urbano 3D** (edificios, vías, agua y zonas verdes) y el **censo total de
Arbolado Abierto** (38.519 árboles, 178 especies identificadas) que unifica el censo de Barrio
Abajo 2023 con el censo de Barranquilla Verde 2026 (Fases 1 y 2). Proyecto inspirado en los
hallazgos de [`genbiodiv/BarrioAbajoTrees_v4`](https://github.com/genbiodiv/BarrioAbajoTrees_v4);
los datos precisos del arbolado provienen de iNaturalist.org y de la EPA Barranquilla Verde.

## Stack

- **MapLibre GL JS** con teselas vectoriales de **OpenFreeMap** (estilo Liberty recoloreado a
  la paleta del proyecto). Sin API keys.
- **Vite + TypeScript**, sin framework de UI.
- Capas propias de contexto en `public/context/` (GeoJSON): límite de Barrio Abajo, zonas
  verdes, cuerpos de agua y máscara gris degradada fuera del enclosure de cobertura arbórea.
- **Censo total de Arbolado Abierto** en `public/censo/`: `trees.json` (registro columnar
  compacto de 38.519 árboles, 2,1 MB), `species.json` (catálogo unificado de 178 especies),
  `stats.json` y `meta.json`; capa de puntos única en el mapa.
- **Árboles 3D** (`src/trees3d.ts`): capa personalizada de MapLibre con Three.js (`CustomLayerInterface`)
  que instancia los GLB por especie (`sp → species.json → model → slug`) alrededor de la cámara y
  usa `generico_redondo.glb` como respaldo. Se activa/desactiva con el toggle **“Árboles 3D”**.
  Las **12 especies dominantes** (75,2 % del censo) ya tienen modelo propio aprobado.

## Cómo correr

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # tsc --noEmit && vite build → dist/
npm run preview
```

Regenerar capas de contexto (requiere geopandas; se puede usar el `.venv` de `../green-bq`):

```bash
../green-bq/.venv/Scripts/python.exe scripts/prepare_context.py
```

## Estructura

```
index.html              landing pública (/) en HTML/CSS ligero
visor/index.html        visor del mapa y catálogo (/visor/)
privacidad/index.html   política de privacidad (/privacidad/)
terminos/index.html     términos y condiciones (/terminos/)
src/landing.ts|css      estilos y fuentes de la landing (sin MapLibre)
src/legal.ts|css        estilos de páginas legales
src/main.ts             MapLibre, estilo recoloreado, capas de contexto, popups, toggles
src/trees3d.ts          capa Three.js de árboles 3D instanciados por especie
src/styles.css          estilos del panel, capas y popups del visor
public/landing/         spots ilustrados (PNG transparente) y captura del visor
public/context/         barrio, verde, agua, máscara degradada, meta.json (contexto)
public/censo/           censo total unificado (trees.json, species.json, stats.json, meta.json)
public/previews/        previews isométricos PNG transparente (13 modelos: 12 especies + genérico)
models/                 genérico de copa redonda + carpeta para modelos por especie (Sculta)
scripts/prepare_context.py
scripts/prepare_trees.py              censo Barrio Abajo 2023 -> data/processed/barrio_abajo_2023/
scripts/fetch_bv_arbolado.py          descarga Barranquilla Verde 2026 -> data/raw/barranquilla_verde/
scripts/prepare_bv_trees.py           normalización intermedia -> data/processed/bv_2026/
scripts/prepare_arbolado_abierto.py   ETL del censo total unificado -> public/censo/
data/raw/               capas crudas (ignoradas por git)
data/processed/         insumos intermedios del ETL (ignorados por git)
docs/PILOT.md           decisiones y próximos pasos
docs/MODELS.md          catálogo, referencias y plan de modelos 3D por especie
docs/ECOSYSTEM_SERVICES.md  servicios ecosistémicos por especie y panorama del censo
docs/DEPLOY.md          decisiones de cómputo y pasos de despliegue en Cloudflare
archive/threejs-v0/     prototipo Three.js anterior (contexto/árboles ciudad)
```

## Estado

- [x] Confirmar Barrio Abajo en Norte - Centro Histórico
- [x] Evaluar MapLibre + OpenFreeMap como base 3D (elegido sobre Three.js propio para contexto)
- [x] Capas propias: zonas verdes, agua, límite del barrio; popups y toggles
- [x] Censo 2023 georreferenciado y sobre el mapa (1.256 puntos, popup con especie, 1.255 dentro del perímetro)
- [x] Modelo genérico de copa redonda (Sculta) para la nube sin clasificar fuera de Barrio Abajo
- [x] Catálogo de especies (`species.json` con slug/modelo) y referencias de las 12 dominantes
- [x] Modelos 3D Lote A: Adonidia merrillii, Roystonea regia, Plumeria obtusa, Gliricidia sepium
- [x] Modelos 3D Lote B: Mangifera indica, Azadirachta indica, Plectrocarpa arborea, Guaiacum officinale, Ficus benjamina
- [x] Modelos 3D Lote C: Tabebuia rosea, Terminalia catappa, Ceiba pentandra — **12 especies dominantes completas** (75,2 % del censo)
- [x] Integración 3D en el mapa de Barrio Abajo: capa Three.js instanciada por especie + toggle “Árboles 3D”
- [x] Catálogo lateral de especies (drawer) con preview isométrico transparente, conteo y servicios ecosistémicos
- [x] Filtro por servicios ecosistémicos (frutal, sombra, perenne/caducifolio, nativa, medicinal…) que filtra puntos y árboles 3D
- [x] Panel de filtros colapsable en móvil (hoja inferior) y atribución del mapa reubicada
- [x] Filtros y capas persistentes en la URL (`capas`, `servicios`) con respaldo en `localStorage`; logo integrado en el panel
- [x] MPA en Vite: landing en `/`, visor en `/visor/`, privacidad en `/privacidad/` y términos en `/terminos/` con spots ilustrados propios
- [x] Unificación del censo total (38.519 árboles, 178 especies identificadas): catálogo único, cuentas por especie, capa de puntos única y 3D con índice espacial
- [x] Enclosure de cobertura arbórea (3.353 ha) y máscara gris degradada fuera de él
- [x] Investigación de servicios ecosistémicos por especie (frutal, sombra, perenne/caducifolio, nativa, polinizadores, dispersión) en [`docs/ECOSYSTEM_SERVICES.md`](docs/ECOSYSTEM_SERVICES.md)
- [ ] Modelos de las 69 especies menores
- [ ] Nube de 78.819 árboles sin clasificar renderizada con el modelo genérico
- [x] Desplegar en Cloudflare: <https://arboladoabiertobq.wsalas.com> (Workers + Static Assets, ver [`docs/DEPLOY.md`](docs/DEPLOY.md))
- [ ] Escalar tiles/datos (R2 + PMTiles o Worker de caché) cuando crezca la nube de árboles
- [x] Repo público en GitHub: <https://github.com/wsalas19/arbolado-abierto-baq>

Ver [`docs/PILOT.md`](docs/PILOT.md) y [`docs/MODELS.md`](docs/MODELS.md).

## Licencia del censo

El censo total integra `genbiodiv/BarrioAbajoTrees_v4` (censo 2023, Barrio Abajo; usado con
autorización de uno de los investigadores y publicado en iNaturalist) y el censo arbóreo
2026 de la EPA Barranquilla Verde (Observatorio Ambiental, Fases 1 y 2). `public/censo/` se
versiona con atribución a ambas fuentes. La capa de contexto urbano usa datos de MiCiudad /
Alcaldía de Barranquilla y `green-bq`.
