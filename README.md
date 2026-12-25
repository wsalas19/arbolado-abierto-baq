# Arbolado BQ 3D

Mapa interactivo 3D del arbolado urbano de Barranquilla (78.819 árboles, inventario 2017).
Sitio estático en español: Vite + TypeScript + Three.js, siluetas de árboles hechas con
[Sculta](https://github.com/wrong-nebula/sculta).

## Cómo correr

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # tsc --noEmit && vite build → dist/
npm run preview
```

Datos: `scripts/prepare_map_data.py` (Python 3.12 con geopandas; se puede usar el `.venv`
de `../green-bq`) lee `data/raw/` y escribe los binarios compactos en `public/data/`.

```bash
../green-bq/.venv/Scripts/python.exe scripts/prepare_map_data.py
```

Modelos: `models/trees/*.sculta` → GLBs en `models/out/` (copiados a `public/models/`).

```bash
npx -y sculta-3d eval --strict --scene --out models/out/globosa.glb \
  --render models/previews/globosa.png --size 640 models/trees/globosa.sculta
```

## Qué incluye

- **Portada** con cifras del inventario y acceso al mapa.
- **Escena 3D** con los 78.819 árboles (LOD de 3 niveles: puntos GPU → siluetas low-poly →
  modelos detallados Sculta), 5 localidades con etiquetas y resaltado, calles como cintas
  extruidas en tono taupe (ancho por tipo de vía, más bajas que las construcciones) y
  masas construidas en crema: por cada manzana se toma la huella principal de las
  construcciones del catastro (buffer + unión + envolvente convexa) y se extruye con su
  altura media. Los lotes vacíos y baldíos quedan como suelo.
- **6 siluetas ilustrativas** hechas con Sculta: globosa, paraguas, columnar, abierta,
  xerófita y palma. Asignación determinista por `objectid`.
- **Buscador de barrios propio** (desplegable con estilos de la app, teclado ↑↓/Enter/Esc),
  filtros de localidad, ficha del árbol (clic), resumen por localidad, vista cenital,
  restablecer, zoom, controles de ratón/teclado/táctil.
- **Accesible y responsive** (panel plegable en móvil), `lang="es-CO"`, sin backend ni API keys.

## Documentos

- [`docs/SPEC.md`](docs/SPEC.md) — especificación v0.2 (alcance, arquitectura, UX, rendimiento, fases).
- [`docs/DATA.md`](docs/DATA.md) — capas de MiCiudad, links de consulta y script de descarga paginada.

## Estado

- [x] Especificación v0.2 aprobada
- [x] Descarga de capas de contexto (MiCiudad → `data/raw/`): localidades, vial y construcción
- [x] M0 · Pipeline de datos → `public/data/` (trees.bin 487 KB gz, vial 222 KB gz, contexto 199 KB gz, barrios 23 KB gz, localidades 5 KB gz, meta 2 KB gz)
- [x] M1 · Modelos Sculta (6 siluetas + previews 640 px)
- [x] M2 · Escena 3D (Three.js propio, LOD, señalización de localidad, vías con volumen, contexto con alturas, picking, near dinámico anti z-fighting)
- [x] M3 · Interfaz en español (portada, buscador propio, filtros, ficha, resumen, responsive)
- [x] M4 · QA local y build estático (pendiente desplegar)
- [ ] Despliegue

## Contexto de construcciones

La capa 310 de MiCiudad (construcciones vigentes) se descargó corregida en 6 partes
(`miciudad_construccion_parte01(1).geojson` … `parte06(1)`): 291.695 huellas válidas.
El pipeline agrupa las huellas por manzana (291.695 asignadas a 7.810 manzanas), une las
huellas contiguas con un buffer de 2,4 m, se queda con el grupo principal de cada manzana
(envolvente convexa simplificada) y lo extruye con la altura media ponderada por área:
7.695 masas construidas. Sin esa capa cae a un fallback de manzanas con altura uniforme.

## Datos base

Capas crudas en `data/raw/` (ignorada por git). Las originales de árboles/barrios/manzanas
están también en `../green-bq/data/raw/`.
