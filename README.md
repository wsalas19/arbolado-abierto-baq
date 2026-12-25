# Arbolado Abierto BAQ

Catálogo y visualización 3D de los árboles de Barranquilla. **Piloto: Barrio Abajo**
(localidad Norte - Centro Histórico, ~85,9 ha).

Esta etapa se enfoca en el **contexto urbano 3D**: edificios, vías, agua, arroyos y zonas
verdes. El censo de árboles de Barrio Abajo (1.256 registros, 2023,
[`genbiodiv/BarrioAbajoTrees_v4`](https://github.com/genbiodiv/BarrioAbajoTrees_v4)) se
incorporará en la siguiente fase.

## Stack

- **MapLibre GL JS** con teselas vectoriales de **OpenFreeMap** (estilo Liberty recoloreado a
  la paleta del proyecto). Sin API keys.
- **Vite + TypeScript**, sin framework de UI.
- Capas propias de contexto en `public/context/` (GeoJSON): límite de Barrio Abajo, zonas
  verdes, cuerpos de agua y arroyos, generadas por `scripts/prepare_context.py`.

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
src/styles.css          estilos del panel, capas y popups
public/context/         barrio, verde, agua, arroyos, meta.json (datos del piloto)
scripts/prepare_context.py
data/raw/               capas crudas (ignoradas por git)
docs/PILOT.md           decisiones y próximos pasos
archive/threejs-v0/     prototipo Three.js anterior (contexto/árboles ciudad)
```

## Estado

- [x] Confirmar Barrio Abajo en Norte - Centro Histórico
- [x] Evaluar MapLibre + OpenFreeMap como base 3D (elegido sobre Three.js propio para contexto)
- [x] Capas propias: zonas verdes, agua, arroyos, límite del barrio; popups y toggles
- [x] Build estático de producción verificado (~1,6 MB; JS 268 KB gz)
- [x] Prototipo Three.js archivado en `archive/threejs-v0/`
- [x] Subido a GitHub: <https://github.com/wsalas19/arbolado-abierto-baq> (privado)
- [ ] Desplegar en Cloudflare (Pages/Workers o R2 + PMTiles)
- [ ] Integrar censo de árboles de Barrio Abajo (puntos 3D, fichas, filtros)

Ver [`docs/PILOT.md`](docs/PILOT.md) para decisiones y contexto de datos.
