# API de arbolado urbano — Observatorio Ambiental de Barranquilla Verde

Investigación realizada el 2026-12-26 sobre
<https://observatorio.barranquillaverde.gov.co/maps>. El visor es una app Astro + Leaflet que
consume una API FastAPI (`BaqVerde API v0.1.0`) en
`https://observatorio.barranquillaverde.gov.co/api`.

Los endpoints están documentados públicamente en
[`/api/docs`](https://observatorio.barranquillaverde.gov.co/api/docs) y
[`/api/openapi.json`](https://observatorio.barranquillaverde.gov.co/api/openapi.json).

## Endpoints públicos de arbolado

| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| GET | `/api/arbolado/capas` | Fases publicadas con versión activa, total, localidades, fecha y bbox |
| GET | `/api/arbolado/capas/{fase}/puntos?v={version}` | Coordenadas de todos los árboles de la fase: `{v, fase, total, fecha_actualizacion, bbox, lat[], lon[]}` |
| GET | `/api/arbolado/cargas/{version}/arboles/{n}` | Detalle del árbol en la posición `n` (0-based) del arreglo `lat[]/lon[]` |

El visor envía `X-Requested-With: bv-dashboard` en sus peticiones; el servidor respondió 200
también sin esa cabecera, pero conviene incluirla. `lat[]/lon[]` vienen redondeados a 6
decimales; `latitud/longitud` del detalle traen 7 decimales (misma coordenada).

### Ejemplos

```bash
BASE="https://observatorio.barranquillaverde.gov.co/api"

# Fases publicadas
curl -s "$BASE/arbolado/capas" -H "X-Requested-With: bv-dashboard"

# Coordenadas de la Fase 1
curl -s "$BASE/arbolado/capas/1/puntos?v=6aff7ec175ccb458542f287d" \
  -H "X-Requested-With: bv-dashboard" -o fase1_puntos.json

# Detalle de un árbol (n = índice en lat[]/lon[])
curl -s "$BASE/arbolado/cargas/6aff7ec175ccb458542f287d/arboles/2700" \
  -H "X-Requested-With: bv-dashboard"
```

## Estado actual de las fases (2026-12-26)

| Fase | Versión | Fecha | Localidades | Total | Cobertura |
| :--- | :--- | :--- | :--- | --: | :--- |
| 1 | `6aff7ec175ccb458542f287d` | 2026-10 | NORTE - CENTRO HISTÓRICO | 7.487 | bbox `[10.984442, -74.818985, 11.01027, -74.776149]` |
| 2 | `6aff7ede75ccb458542f45bd` | 2026-10 | SURORIENTE, RIOMAR | 30.669 | bbox `[10.907705, -74.830205, 11.020733, -74.763911]` |

- **Total publicado: 38.156 árboles.**
- `puntos` de Fase 1: 7.487 puntos (31 pares lat/lon duplicados).
- `puntos` de Fase 2: 30.669 puntos (205 pares duplicados).
- **Dentro del polígono de Barrio Abajo: 893 puntos de la Fase 1** y 0 de la Fase 2.
  El censo 2023 del piloto tiene 1.256 árboles en el mismo polígono; solo 168 de los 893 puntos
  de Barranquilla Verde quedan a ≤5 m de un árbol del censo 2023 (478 a ≤10 m), así que parecen
  inventarios/georreferenciaciones distintas y no una simple actualización uno-a-uno.
- Nota: la prensa de 2026 reporta 20.148 árboles en el informe final de Fase 1; la API publica
  7.487 en Fase 1 y 30.669 en Fase 2. Conviene confirmar con la entidad si las fases de la API
  corresponden a cortes distintos del censo.

## Campos por árbol (`ArbolDetalleOut`)

| Campo | Tipo | Ejemplo |
| :--- | :--- | :--- |
| `localidad` | string | `NORTE - CENTRO HISTÓRICO` |
| `barrio` | string | `BARRIO ABAJO` |
| `emplazamiento` | string | `SCU - Sistema circulación urbana`, `AN - Anden`, `SL - Sistema lúdico`, `RO - Rotonda`, `BO - Boulevar` |
| `codigo` | string | `BQ_NCH_BABJ` (código del barrio) |
| `familia` | string | `ARECACEAE` |
| `genero` | string | `Hyophorbe` |
| `especie` | string | `lagenicaulis` |
| `nombre_cientifico` | string | `Hyophorbe lagenicaulis` |
| `latitud`, `longitud` | number | coordenadas WGS84 |
| `altura_total` | number \| null | metros (en la muestra: 3–14 m) |
| `estado` | string | `Sano`, `Parcialmente seco` |
| `riesgo` | string | `Ng - Ninguno`, `Md - Moderado` (puede haber más niveles) |
| `concepto_tecnico` | string[] | `Con - Conservar`, `PF CA - Poda control alturas`, `PMS - Poda sanitaria`, `PE - Poda estabilidad`, `PME - Poda mejorar estructura`, `TI Tratamiento integral`, etc. |
| `fecha_actualizacion` | string `AAAA-MM` | `2026-10` |

No expone DAP/diámetro, nombre común, forma de copa ni servicios ecosistémicos; sí aporta
estado sanitario, riesgo y recomendación técnica. En una muestra aleatoria de 120 fichas
(60 por fase) aparecieron 25 especies distintas; las más frecuentes: *Mangifera indica* (32),
*Hyophorbe lagenicaulis* (24), *Tabebuia rosea* (21), *Terminalia catappa* (14).

## Restricciones y accesos

- **CORS restringido**: la API solo devuelve `Access-Control-Allow-Origin` cuando el `Origin` es
  `https://observatorio.barranquillaverde.gov.co`. Otras origins (incluida
  `https://arboladoabiertobq.wsalas.com`) reciben los datos pero el navegador los bloquea.
  Por eso no se puede consumir directamente desde la web del proyecto: hay que descargar los
  datos con un script/backend propio y servirlos desde nuestro dominio.
- **No hay endpoint público de descarga masiva**: el OpenAPI solo expone el detalle árbol por
  árbol. Las rutas de administración (`/api/admin/arbolado/...`, incluido el reporte CSV
  `/api/admin/arbolado/cargas/{id}/reporte.csv`) existen pero responden `401` sin sesión.
- **Rendimiento observado**: detalle ~0,33 s por petición secuencial; con 6 peticiones
  concurrentes se midieron ~15 req/s sin errores (24/24 HTTP 200). `Cache-Control` del detalle
  es `public, max-age=86400`; las capas `max-age=60`.
- **Sin licencia explícita visible** en el visor; al ser entidad pública conviene citar
  “EPA Barranquilla Verde — Observatorio Ambiental, censo arbóreo Fase 1 y 2 (2026)” y confirmar
  con la entidad el alcance de uso/atribución.

## Opciones para traer los datos al proyecto

1. **Solicitar el archivo fuente / reporte CSV a Barranquilla Verde** (recomendado a mediano
   plazo): ellos cargan un `.xlsx` por fase en el admin y pueden exportar el CSV; es la vía
   oficial, rápida y con todos los campos.
2. **Extracción desde el endpoint público árbol por árbol** (viable para investigación):
   - Solo Barrio Abajo (Fase 1): **893 peticiones** (~1–2 min con concurrencia moderada).
   - Fase 1 completa: 7.487 peticiones (~10 min a ~12 req/s).
   - Ciudad completa (Fases 1+2): 38.156 peticiones (~40–50 min a ~15 req/s, ~15 MB JSON).
   - Conviene hacerlo con caché local por `fase/version/n`, concurrencia baja (4–6), pausas y
     reanudación; las versiones cambian cuando publican una carga nueva.
3. **Proxy en Worker**: no recomendado como primera opción por costo/complejidad y por depender
   de la disponibilidad/CORS del origen; preferible una copia estática propia (R2 o JSON
   comprimido) con fecha de corte y atribución.

## Siguientes pasos sugeridos

- Descargar primero las **893 fichas de Barrio Abajo** para comparar con el censo 2023
  (especies, alturas, estado sanitario y riesgo) y decidir cómo conviven ambos inventarios.
- Si se confirma el uso, construir `scripts/fetch_bv_arbolado.py` con caché/reanudación y
  publicar un GeoJSON compacto por fase (o un JSON de atributos + puntos).
- Evaluar si la capa de arbolado de Barranquilla Verde reemplaza, complementa o se muestra
  aparte de “Árboles censados” (2023) en el mapa.

## Descarga local completada (2026-12-26)

- Script: `scripts/fetch_bv_arbolado.py` (caché por chunks de 100, reanudable; 6 conexiones
  concurrentes, ~55 req/s sostenidas, sin errores).
- Datos crudos en `data/raw/barranquilla_verde/` (ignorado por git):
  - `fase1_arboles_v6aff7ec175ccb458542f287d.json` — 7.487 fichas (3,3 MB; 0,14 MB gzip).
  - `fase2_arboles_v6aff7ede75ccb458542f45bd.json` — 30.669 fichas (13,2 MB; 0,56 MB gzip).
  - `arbolado.sqlite` — base local de validación (12,5 MB, tabla `arbolado` con índices).
- Integridad: todos los índices `n` son consecutivos y completos; coordenadas coinciden con
  `puntos` (diferencia máxima 5e-7° por redondeo).
- Resumen: 38.156 árboles, 180 nombres científicos (incluye nulos), 57 familias, 39 barrios,
  3 localidades. Alturas 1–21 m (mediana 7 m). Estado: 36.203 sanos, 1.248 parcialmente secos,
  33 secos o muertos, 672 sin dato. Riesgo: 19.733 ninguno, 17.865 moderado, 556 severo, 2 sin
  dato. 147 pares de coordenadas duplicadas agrupan 383 árboles (grupo máximo: 20).
- Calidad a corregir antes de publicar: 38 árboles sin taxonomía, 672 sin estado, nombres con
  erratas en la fuente (`Delonix refia` ×615, `Terminalia buceras`, `PF - Poda de formacion` vs
  `formación`, etc.).

## ETL y capa estática (`public/bv/`)

Script: `scripts/prepare_bv_trees.py` (`uv run --with shapely --no-project python scripts/prepare_bv_trees.py`).

1. Filtra los puntos `lat/lon` de cada fase dentro del polígono de
   `public/context/barrio_abajo.geojson` (Fase 1: **893**; Fase 2: **0**).
2. Normaliza nombres científicos (erratas, autores, sinónimos y combinaciones) a **157 especies
   identificadas + “Sin identificar”** en toda la ciudad; en Barrio Abajo quedan **62 especies**.
3. Asigna nombre común en español a todas las especies (mapa propio `COMMON_NAMES`; para las
   especies que ya existían se reutilizan sus rasgos/servicios del catálogo 2023 cuando están).
4. Salidas (independientes de `public/trees/`, que no se modifica):
   - `public/bv/barrio_abajo_trees.geojson` — 893 árboles con esquema similar al censo 2023
     (`id, sp, cn, family, form, origin, h, dbh, trunk, sector, manzana, abundance`) más
     `estado, riesgo, riesgoTexto, emplazamiento, concepto, fase, n, barrio, codigo, fecha`.
   - `public/bv/species.json` — catálogo normalizado de Barrio Abajo (62 especies, `abundance`
     local + `abundanceTotal` ciudad).
   - `public/bv/species_total.json` — tabla total de la ciudad (158 entradas incluyendo
     “Sin identificar”; `abundance` ciudad + `abundanceBarrioAbajo`).
   - `public/bv/stats.json` y `public/bv/meta.json` — resúmenes y procedencia.
5. Barrio Abajo (BV 2026): 893 árboles · 62 especies · 57 géneros · 27 familias · 719 árboles,
   164 palmas y 10 arbustos; riesgo: 533 ninguno, 350 moderado, 10 severo; estado: 849 sanos,
   30 parcialmente secos, 1 seco o muerto, 13 sin dato.


## Capa ciudadana y máscara de cobertura (wiring UI)

- `public/bv/ciudad_trees.json` — 37.263 árboles de Barranquilla Verde **fuera de Barrio Abajo**
  en formato columnar compacto (~1,25 MB; diccionarios de especies/estado/riesgo/emplazamiento/
  barrio + arrays). Los 893 árboles de BV dentro de Barrio Abajo siguen en
  `public/bv/barrio_abajo_trees.geojson` para no duplicar el censo 2023 en el mapa.
- `public/context/mask_fuera_cobertura.geojson` — nuevo enclosure de cobertura obtenido de la
  nube total (BV + censo 2023): celdas ocupadas de 300 m, buffer redondeado de 150 m,
  simplificado; excluye 1 punto atípico aislado (Fase 2, n=9995, a ~2,8 km de cualquier otro
  árbol). Área ≈ 3.353 ha en 2 polígonos. La máscara gris con degradado se aplica fuera de ese
  enclosure.
- UI: nueva capa “Censo BV 2026” (37.263 puntos fuera de Barrio Abajo) coloreada por riesgo
  (ninguno/moderado/severo), con popup de especie, estado, riesgo, altura y emplazamiento.
  El censo 2023 de Barrio Abajo (1.256 puntos) y su capa 3D se mantienen intactos.
- Los filtros de servicios ecosistémicos aplican a ambas capas de puntos y a la capa 3D; los
  contadores del panel muestran el total filtrado por fuente.
- Renderizado eficiente:
  - puntos ciudadanos en una sola capa `circle` de MapLibre (~37k puntos, test ~100 fps en
    animación de cámara);
  - árboles 3D: la capa Three.js ahora incluye también los árboles BV fuera de Barrio Abajo y
    usa un índice espacial en rejilla de 150 m para consultar solo los candidatos cercanos a la
    cámara (sin recorrer los ~38,5k árboles en cada frame); se mantiene el tope de 520
    instancias cercanas y la carga de modelos por especie.

## Unificación final (2026-12-26)

`scripts/prepare_arbolado_abierto.py` deja un solo registro y catálogo en `public/censo/`:
38.519 árboles (1.256 del censo Barrio Abajo 2023 + 37.263 de Barranquilla Verde 2026 fuera
de Barrio Abajo; los 893 BV interiores se usaron solo para enriquecer 33 árboles 2023),
178 especies identificadas (+36 árboles sin identificar), `trees.json` columnar compacto de
1,70 MB (262 KB gzip), `species.json`, `stats.json`, `meta.json` y la máscara de cobertura.
Los antiguos `public/trees/` y `public/bv/` se retiraron; `scripts/prepare_trees.py` y
`scripts/prepare_bv_trees.py` quedan como etapas intermedias en `data/processed/` (ignorado
por git). Ver `docs/DATA_STORAGE.md` para la comparación JSON estático vs D1 vs WASM.


## Corrección de la unificación (2026-12-26, tras auditoría)

- Se corrigió el doble conteo: los 893 registros de Barranquilla Verde dentro del polígono de
  Barrio Abajo ya **no** se añaden como árboles independientes. El consolidado tiene
  **38.519 árboles** = 1.256 de Barrio Abajo 2023 (georreferencia exclusiva) + 37.263 de
  Barranquilla Verde fuera de Barrio Abajo (se conservan los 132 BV exteriores etiquetados
  `BARRIO ABAJO`).
- Los 893 registros interiores se usaron solo para enriquecer metadatos de **33 árboles 2023**
  con la regla estricta: misma especie normalizada, vecino más cercano mutuo global, uno a uno,
  d ≤ 10 m y margen frente al segundo candidato `d2 ≥ max(d+2, 1.5·d)`. El detalle de parejas
  queda en `data/processed/censo/bv_inside_matches.json`.
- El enriquecimiento adjunta estado, riesgo, emplazamiento, código de barrio, concepto técnico,
  altura BV y trazabilidad (`legacy_id`, `bv_id`, fase, versión, n, distancia, método) sin
  modificar id, coordenadas, especie, DAP ni sector del registro 2023.
- Se unificó una sola familia canónica por especie (50 familias tras corregir erratas como
  `Combrataceae`, `Malvacear`, `Rutacea` y asignaciones erróneas de `Alstonia`, `Conocarpus`,
  `Hura`, `Moquilea`, etc.).
- Nuevos totales: 38.519 árboles, 38.483 identificados, 36 sin identificar, 178 especies.
  Catálogo y estadísticas regenerados; la máscara de cobertura no cambia materialmente.
