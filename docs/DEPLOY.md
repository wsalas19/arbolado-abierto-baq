# Despliegue en Cloudflare

Sitio publicado en <https://arboladoabiertobq.wsalas.com>.

## Decisiones de cómputo y almacenamiento

| Decisión | Elección | Por qué |
| :--- | :--- | :--- |
| Hosting | **Workers + Static Assets + Durable Object SQLite** | Los assets los sirve el edge sin invocar el Worker; el Worker y el DO `CensusStore` se reservan para `/api/v1/health`, `additions`, aportes, moderación, exportación y claves. |
| Construcción | **Local** con `@cloudflare/vite-plugin`: `pnpm build` (o `cf build`) escribe el Build Output en `.cloudflare/output/v1/` | El artefacto verificado se sube tal cual; sin Workers Builds. |
| Dominio | `arboladoabiertobq.wsalas.com` (zona `wsalas.com`) | DNS y TLS en Cloudflare; `workers.dev` desactivado para una sola URL canónica. |
| Caché y headers | `public/_headers` | Assets con hash inmutables por 1 año; HTML siempre revalida; HSTS y hardening en `/*`; `/censo/*` con `max-age=3600, stale-while-revalidate=86400` y CORS `*`; lecturas estáticas de `/api/v1/*` y `/api/openapi.json` con reglas explícitas `max-age=300, stale-while-revalidate=3600` + CORS `*` (sin comodín `/api/v1/*`). `/aportar/` lleva CSP estricta. |
| API de lectura | `scripts/generate_static_api.py` → `public/api/v1/` + `public/api/openapi.json` | `pnpm data:api` regenera índice, 341 teselas, 178 especies y 39 barrios desde `public/censo/` (562 archivos); `pnpm data:api:check` (en `verify`) falla si hay deriva. El Worker no parsea teselas. |
| Almacenamiento | **Sin D1 ni R2** en la v1 | El delta de aportes cabe en un DO SQLite; el snapshot base vive en git/assets. R2/PMTiles solo si crece el censo. |
| Dependencias externas | OpenFreeMap se consume desde el navegador | Sin costo ni cómputo en la cuenta; el estilo y los tiles no pasan por el Worker. |

## Archivos de despliegue

- `cloudflare.config.ts`: Worker `arbolado-abierto-baq`, `compatibilityDate`, entrypoint
  `worker/index.ts`, export `CensusStore` (DO SQLite), bindings `ASSETS`, secretos y
  `CORS_ALLOWED_ORIGINS`, dominio y `workersDev: false`.
- `vite.config.ts`: plugin `cloudflare()` + inputs MPA en `environments.client` y emisión del
  worker de MapLibre.
- `public/_headers`: Vite lo copia a los assets; Cloudflare lo interpreta al desplegar.
- `public/api/v1/` y `public/api/openapi.json`: artefactos generados y versionados. Se regeneran
  con `pnpm data:api` tras cambiar `public/censo/`; el script escribe en staging y lo intercambia
  con rollback ante error.
- `.dev.vars.example`: plantilla de secretos para desarrollo; `.dev.vars` es local e ignorado.

## Desarrollo local

```bash
cp .dev.vars.example .dev.vars   # completar secretos solo para desarrollo
pnpm dev                         # cf dev → Vite en http://127.0.0.1:5173
```

- `cf dev` delega a Vite con el plugin de Cloudflare: sirve las páginas, ejecuta el Worker y el DO
  en workerd local y carga `.dev.vars`.
- `pnpm typegen` (`cf workers types`) genera `.cloudflare/types/index.d.ts` a partir de
  `cloudflare.config.ts`; también lo regeneran `dev`, `build` y `typecheck:worker`.
- Secretos de desarrollo y producción: ver [`API_OPERATIONS.md`](API_OPERATIONS.md#secretos-de-producción).

## Construir y publicar

```bash
pnpm verify                  # typecheck + vitest + tests Python + data:api:check + vite build
pnpm build                   # typecheck + vite build → .cloudflare/output/v1/
cf deploy --prebuilt         # sube el Build Output existente
# o, en un solo paso (recompila y despliega):
cf deploy
```

Build Output (`.cloudflare/output/v1/`): `config.json`, `workers/default/worker.config.json`,
`workers/default/bundle/index.js` y `workers/default/assets/` (5 HTML: `/`, `/visor/`,
`/privacidad/`, `/terminos/`, `/aportar/`; `assets/`, `_headers`, `robots.txt`, `sitemap.xml`,
`censo/`, `api/`, etc.). `cf build` produce el mismo Build Output.

La primera vez requiere sesión de `cf` (`cf auth login`) o `CLOUDFLARE_API_TOKEN` en CI. Los
secretos de producción y el bootstrap de la primera clave admin están en
[`API_OPERATIONS.md`](API_OPERATIONS.md); nunca se guardan en el repo.

## Enrutamiento Worker vs assets

`assets.runWorkerFirst` es una lista exacta: `/api/v1/health`, `/api/v1/additions`,
`/api/v1/submissions`, `/api/v1/submissions/*`, `/api/v1/admin/*`. Todas las rutas de lectura
estática (`/api/v1/index.json`, teselas, especies, barrios, `/censo/*`) y las páginas HTML se
sirven desde assets sin gastar cupo del Worker; si el archivo no existe, la petición cae al Worker
(que responde `404` problem+json en `/api/*`). No usar `/api/*` como comodín ni reglas negativas
(`!`): mandaría las lecturas base por el Worker.

En `public/_headers` las rutas estáticas de lectura tienen reglas explícitas
(`/api/v1/index.json`, `/api/v1/meta.json`, `/api/v1/stats.json`, `/api/v1/species/*`,
`/api/v1/barrios/*`, `/api/v1/tiles/*`, `/api/openapi.json`) para no aplicar caché pública a
respuestas dinámicas del Worker. `vite preview` ejecuta el Worker y el DO en workerd local, pero
no replica el edge real; la verificación final se hace con `curl` tras el deploy.

## Verificación tras desplegar

```bash
curl -sI https://arboladoabiertobq.wsalas.com/ | grep -iE "HTTP/|cache-control|x-content-type|strict-transport"
curl -sI https://arboladoabiertobq.wsalas.com/assets/<archivo-con-hash>.js | grep -iE "HTTP/|cache-control"
curl -s https://arboladoabiertobq.wsalas.com/api/v1/health
# Lecturas estáticas: 200 JSON servido por assets, sin cabecera x-request-id
curl -sI https://arboladoabiertobq.wsalas.com/api/v1/index.json | grep -iE "HTTP/|cache-control|access-control-allow-origin|x-request-id"
curl -s https://arboladoabiertobq.wsalas.com/api/v1/tiles/4395_-29913.json | head -c 200
curl -s https://arboladoabiertobq.wsalas.com/api/openapi.json | head -c 200
```

## SEO y metadatos

- `public/robots.txt` permite el rastreo y declara el sitemap; `public/sitemap.xml` lista las
  cinco URLs públicas (`/`, `/visor/`, `/privacidad/`, `/terminos/`, `/aportar/`) con `lastmod`.
- `public/landing/og-image.jpg` es la imagen social 1200×630 (captura del visor, logo y cifras).
- Cada HTML incluye `description`, `canonical`, Open Graph, Twitter Card y JSON-LD (`WebSite`,
  `Dataset`, `WebApplication` o `WebPage` según la página; `/aportar/` no lleva JSON-LD inline
  por su CSP).
- Al cambiar cifras, fuentes o fechas: actualizar `lastmod` en `public/sitemap.xml`, los
  `dateModified`/`datePublished` de los JSON-LD, la fecha de «Última actualización» de las páginas
  legales si cambia su texto y regenerar `og-image.jpg` si cambian las cifras de la tarjeta.
- Validación rápida:

```bash
curl -s https://arboladoabiertobq.wsalas.com/robots.txt
curl -s https://arboladoabiertobq.wsalas.com/sitemap.xml
curl -s https://arboladoabiertobq.wsalas.com/ | grep -c 'application/ld+json'
```
