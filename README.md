# Arbolado Abierto BAQ

Censo abierto y visualización 3D del arbolado urbano de Barranquilla: **38.519 árboles** y
**178 especies identificadas** que unifican el censo de Barrio Abajo 2023 y el censo arbóreo
Barranquilla Verde 2026 (Fases 1 y 2). Proyecto inspirado en
[`genbiodiv/BarrioAbajoTrees_v4`](https://github.com/genbiodiv/BarrioAbajoTrees_v4).

Sitio en vivo: <https://arboladoabiertobq.wsalas.com> · Repositorio:
<https://github.com/wsalas19/arbolado-abierto-baq>

## Arquitectura

- **Vite MPA + TypeScript** sin framework de UI: ocho entradas HTML (`/`, `/visor/`,
  `/privacidad/`, `/terminos/`, `/aportar/`, y los paneles privados `/login/`, `/review/`,
  `/admin/`).
- **MapLibre GL JS** con teselas vectoriales de **OpenFreeMap** (estilo Liberty recoloreado a la
  paleta del proyecto; sin API keys) y **Three.js** para los árboles 3D instanciados por especie.
- **Cloudflare Workers + Static Assets**: páginas, `/censo/*` y las lecturas estáticas de
  `/api/v1/*` se sirven como assets sin invocar el Worker. El Worker solo atiende
  `/api/v1/health`, `/api/v1/additions`, altas, sesión, invitaciones, moderación, exportación,
  claves y páginas de panel/login.
- **Durable Object SQLite `CensusStore`** (un objeto por entorno: `prod` en producción y `dev`
  en desarrollo vía `CENSUS_INSTANCE`; `global` en tests): aportes, claves (solo hashes),
  auditoría, lotes de exportación y contadores. Sin D1, sin R2 y sin servicios de pago.
- **API estática** generada en `public/api/v1/` (índice, 341 teselas, 178 especies, 39 barrios) y
  `public/api/openapi.json`, a partir del snapshot columnar de `public/censo/`.
- **Formulario `/aportar/`**: alta con clave de invitación o canje de invitación de un solo uso
  (`#invitacion=<token>` o código), aviso de posible duplicado, recibo con token de un solo uso y
  consulta de estado.
- **Paneles `/review/` y `/admin/`**: sesión con cookie `HttpOnly` (12 h) y roles `admin`/
  `reviewer`; el canje de invitaciones de revisor ocurre en `/login/#invitacion=<token>` o por
  código.
- **Sin Python en runtime**: `scripts/` es herramienta local de datos y operación.

## Estructura

```
index.html / visor/ / privacidad/ / terminos/ / aportar/   páginas MPA
src/                 landing, visor (MapLibre + Three), formulario, tema y estilos
worker/              Worker, Durable Object CensusStore, validación y catálogo generado
public/              censo, API estática, contexto, imágenes, _headers, robots y sitemap
scripts/             herramientas locales (API estática, catálogo, OpenAPI, merge, admin key)
archive/scripts/     ETL histórico de ingesta (requiere datos crudos externos)
archive/threejs-v0/  prototipo Three.js anterior
tests/               Vitest (Worker/DO y lógica) y unittest de Python (datos y estáticos)
models/              fuentes .sculta, GLB y previews de los árboles 3D
data/                insumos crudos/procesados locales (ignorados por git)
docs/                referencias de API, operación, despliegue, modelos y legal
```

## Inicio rápido

Requiere Node 18+ (probado con Node 24), pnpm (versión fijada en `packageManager`) y Python 3
para los tests de datos.

```bash
pnpm install
pnpm dev          # cf dev: Vite + Worker/DO local en http://127.0.0.1:5173
pnpm build        # typecheck + vite build -> .cloudflare/output/v1/
pnpm preview      # sirve el Build Output en workerd local
pnpm verify       # typecheck + vitest + tests Python + data:api:check + build
pnpm test         # vitest
pnpm test:data    # unittest de Python
pnpm data:api     # regenera public/api/v1, OpenAPI y catálogo del Worker
```

`pnpm dev` y `pnpm preview` leen `.dev.vars` (copia `.dev.vars.example`; está ignorado por git).
El Worker dev se despliega con `cf deploy --mode dev --secrets-file .dev.vars.dev` y producción
con `cf deploy --secrets-file .dev.vars.prod`; las claves admin por entorno se crean con
`node scripts/create_admin_key.mjs --env dev|prod`. Los Workers desplegados usan tres secretos
(`API_KEY_PEPPER`, `PII_KEY_V1`, `IP_HASH_SECRET`); `ADMIN_BOOTSTRAP_KEY` está retirado tras la
primera clave admin (un entorno nuevo debe volver a declararlo). Detalles en
[`docs/DEPLOY.md`](docs/DEPLOY.md) y [`docs/API_OPERATIONS.md`](docs/API_OPERATIONS.md).

## Datos

- El ETL histórico que construyó `public/censo/` vive en `archive/scripts/` y depende de datos
  crudos no versionados de Barrio Abajo 2023 y de la API de Barranquilla Verde 2026.
- `pnpm data:api` regenera la API estática, el catálogo del Worker y OpenAPI desde
  `public/censo/`; `pnpm data:api:check` (incluido en `pnpm verify`) falla si hay deriva.
- Los aportes aprobados salen del Durable Object como NDJSON y se integran al snapshot con
  `scripts/merge_submissions.py`; el flujo completo está en
  [`docs/API_OPERATIONS.md`](docs/API_OPERATIONS.md).

## Atribución y licencia

El censo integra `genbiodiv/BarrioAbajoTrees_v4` (censo 2023 de Barrio Abajo, usado con
autorización de uno de los investigadores y publicado en iNaturalist) y el censo arbóreo 2026 de
la EPA Barranquilla Verde (Observatorio Ambiental, Fases 1 y 2). `public/censo/` se versiona con
atribución a ambas fuentes; los aportes ciudadanos aceptados se publican bajo CC BY 4.0. La capa
de contexto urbano usa datos de MiCiudad / Alcaldía de Barranquilla y `green-bq`. El mapa consume
teselas y estilos de OpenFreeMap / OpenStreetMap (ODbL). Los modelos 3D y sus previews son de
elaboración propia con Sculta. Detalles legales en
[`docs/LEGAL_PRIVACIDAD_TERMINOS.md`](docs/LEGAL_PRIVACIDAD_TERMINOS.md).

## Documentación

- [`DESIGN.md`](DESIGN.md) — sistema visual y principios de interfaz.
- [`docs/API.md`](docs/API.md) — referencia de la API pública y del modelo de aportes.
- [`docs/API_OPERATIONS.md`](docs/API_OPERATIONS.md) — runbook de operación (claves, moderación,
  exportación, compactación, supresión manual, paneles privados `/login/`, `/review/` y
  `/admin/` con sesión y roles).
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — decisiones de cómputo, despliegue y SEO.
- [`docs/MODELS.md`](docs/MODELS.md) — modelos 3D y servicios ecosistémicos del catálogo.
- [`docs/LEGAL_PRIVACIDAD_TERMINOS.md`](docs/LEGAL_PRIVACIDAD_TERMINOS.md) — estado legal y
  pendientes de revisión.
- [`public/api/openapi.json`](public/api/openapi.json) — contrato OpenAPI 3.1 (autoritativo).
