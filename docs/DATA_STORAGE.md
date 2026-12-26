# Almacenamiento y entrega de datos: JSON estático vs D1 vs SQLite/WASM

Evaluación con el censo total unificado (39.412 árboles, 180 especies identificadas + 36 sin
identificar), 2026-12-26.

## Tamaños reales medidos

| Formato | Tamaño sin comprimir | gzip |
| :--- | --: | --: |
| `public/censo/trees.json` (columnar compacto, servido a la app) | 1,70 MB | **262 KB** |
| `public/censo/species.json` (catálogo unificado) | 75 KB | 8,8 KB |
| `public/censo/stats.json` + `meta.json` | 3 KB | 1,5 KB |
| `public/context/mask_fuera_cobertura.geojson` | 185 KB | 49 KB |
| Registro normalizado completo JSONL (`data/processed/censo/`) | 17,1 MB | 748 KB |
| SQLite local equivalente (19 columnas + 3 índices) | 12,05 MB | 1,78 MB |

La app hoy solo descarga el JSON compacto + catálogo (~271 KB gzip); Cloudflare sirve los assets
con compresión automática y caché de borde.

## Opciones

### 1. JSON estático (actual) — recomendada

- **Ventajas:** cero cómputo en el edge (Workers solo de assets), CDN cachea todo, sin cold
  starts ni límites de consultas, carga inicial ~270 KB gzip, funciona offline tras cargar,
  sencillo de versionar y de revisar. El navegador construye las features de MapLibre desde
  columnas (sin repetir strings por árbol) y la capa 3D usa el mismo archivo con índice espacial.
- **Límites:** si se necesita edición multiusuario, histórico de cambios, consultas SQL
  arbitrarias del cliente o el censo crece a millones de puntos, conviene pasar a una base o a
  streaming geoespacial (PMTiles/FlatGeobuf).
- **Escalabilidad razonable:** 39.412 puntos es ~270 KB gzip; incluso sumar los ~78.819 árboles
  sin clasificar de la nube de la ciudad sigue siendo un archivo de pocos MB, manejable con
  carga diferida o PMTiles si crece mucho.

### 2. Cloudflare D1 + Worker

- **Ventajas:** SQL real (filtros por especie, barrio, riesgo, uniones con otras capas, paginación,
  edición, API JSON por viewport), respaldo/consultas desde servidor, bueno si el proyecto pasa a
  aportes ciudadanos, validación o panel administrativo.
- **Costos/complejidad:** hoy el Worker es solo de assets; D1 obliga a añadir un Worker con
  cómputo y rutas API, y posiblemente un paso de build/deploy de DB. El plan Free de D1 incluye
  5 M filas leídas/día, 100 k escritas/día y 5 GB (suficiente de sobra para 39 k filas); un
  `SELECT *` por carga de mapa consumiría ~39 k filas por visitante (se agota el cupo diario con
  ~128 cargas de mapa si no se sirve por viewport o caché). Plan Paid: 25.000 M filas/mes
  incluidas y $0,001 por millón adicional, más costo del Worker.
- **Cuándo sí:** cuando el dato deje de ser de solo lectura, se necesiten búsquedas/consultas
  dinámicas del lado servidor o se integren varias fuentes con reglas de negocio.

### 3. SQLite embebido vía WASM

- **Ventajas:** SQL completo en el navegador sin backend, portable, útil para análisis offline o
  si la app se empaqueta como PWA de consulta.
- **Costos:** el runtime WASM añade ~1–2,5 MB (`@sqlite.org/sqlite-wasm` ~2,5 MB desempaquetado,
  `wa-sqlite` ~2,2 MB) y además hay que descargar y abrir la base SQLite (~12 MB sin comprimir,
  ~1,8 MB gzip). Es ~10× más peso que el JSON actual y más tiempo de arranque; las consultas y
  renderizado siguen necesitando el mismo trabajo de features. No vale la pena para un mapa de
  solo lectura con 39 k filas.

## Recomendación

Mantener **JSON columnar estático** para la app pública y reservar el SQLite local como base de
trabajo/ETL (`data/processed/censo/arbolado_abierto.sqlite`, ignorado por git). Si más adelante
se necesita edición, API o el dataset crece a escala metropolitana, migrar a **D1 + Worker**
solo para consultas dinámicas (con caché por viewport) o a **PMTiles/FlatGeobuf en R2** para
streaming geoespacial, sin meter WASM en el cliente.
