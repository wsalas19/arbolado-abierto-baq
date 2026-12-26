# Arbolado Abierto BAQ

Catálogo y visualización 3D de los árboles de Barranquilla. **Piloto: Barrio Abajo**
(localidad Norte - Centro Histórico, ~85,9 ha).

Incluye el **contexto urbano 3D** (edificios, vías, agua y zonas verdes) y el censo de árboles
de Barrio Abajo (1.256 registros, 2023) renderizado en 3D sobre el mapa. Proyecto inspirado en
los hallazgos de [`genbiodiv/BarrioAbajoTrees_v4`](https://github.com/genbiodiv/BarrioAbajoTrees_v4);
los datos precisos del arbolado provienen de iNaturalist.org.

## Stack

- **MapLibre GL JS** con teselas vectoriales de **OpenFreeMap** (estilo Liberty recoloreado a
  la paleta del proyecto). Sin API keys.
- **Vite + TypeScript**, sin framework de UI.
- Capas propias de contexto en `public/context/` (GeoJSON): límite de Barrio Abajo, zonas
  verdes, cuerpos de agua y máscara gris con borde degradado fuera de Barrio Abajo, generadas por
  `scripts/prepare_context.py`.
- **Censo de árboles de Barrio Abajo** (1.256 individuos, 81 especies, 2023) georreferenciado en
  `public/trees/barrio_abajo_trees.geojson` + catálogo `species.json` + capa de puntos en el mapa.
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
index.html              UI del piloto (panel de capas, controles de cámara)
src/main.ts             MapLibre, estilo recoloreado, capas de contexto, popups, toggles
src/trees3d.ts          capa Three.js de árboles 3D instanciados por especie
src/styles.css          estilos del panel, capas y popups
public/context/         barrio, verde, agua, máscara degradada, meta.json (datos del piloto)
public/trees/           censo procesado (GeoJSON, species.json, stats.json)
public/previews/        previews isométricos PNG transparente (13 modelos: 12 especies + genérico)
models/                 genérico de copa redonda + carpeta para modelos por especie (Sculta)
scripts/prepare_context.py
scripts/prepare_trees.py
data/raw/               capas crudas (ignoradas por git)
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
- [x] Máscara gris con transición gradual fuera de Barrio Abajo (la data sensada solo está disponible en el piloto)
- [x] Filtro por servicios ecosistémicos (frutal, sombra, perenne/caducifolio, nativa, medicinal…) que filtra puntos y árboles 3D
- [x] Panel de filtros colapsable en móvil (hoja inferior) y atribución del mapa reubicada
- [x] Capa urbana Barranquilla Verde 2026 (37.263 árboles fuera de Barrio Abajo) y nuevo enclosure de cobertura con máscara gris degradada
- [x] Investigación de servicios ecosistémicos por especie (frutal, sombra, perenne/caducifolio, nativa, polinizadores, dispersión) en [`docs/ECOSYSTEM_SERVICES.md`](docs/ECOSYSTEM_SERVICES.md)
- [ ] Modelos de las 69 especies menores
- [ ] Nube de 78.819 árboles sin clasificar renderizada con el modelo genérico
- [x] Desplegar en Cloudflare: <https://arboladoabiertobq.wsalas.com> (Workers + Static Assets, ver [`docs/DEPLOY.md`](docs/DEPLOY.md))
- [ ] Escalar tiles/datos (R2 + PMTiles o Worker de caché) cuando crezca la nube de árboles
- [x] Repo público en GitHub: <https://github.com/wsalas19/arbolado-abierto-baq>

Ver [`docs/PILOT.md`](docs/PILOT.md) y [`docs/MODELS.md`](docs/MODELS.md).

## Licencia del censo

El censo viene de `genbiodiv/BarrioAbajoTrees_v4` (censo 2023, Barrio Abajo). Se usa con
autorización de uno de los investigadores del estudio y el mismo inventario está publicado en
iNaturalist. `public/trees/` se versiona con atribución al estudio original. La capa de contexto
urbano usa datos de MiCiudad / Alcaldía de Barranquilla y `green-bq`.
