# Despliegue en Cloudflare

Sitio publicado en <https://arboladoabiertobq.wsalas.com>. Worker de desarrollo en
<https://arbolado-abierto-baq-dev.wsalas.workers.dev>.

## Decisiones de cómputo y almacenamiento

| Decisión | Elección | Por qué |
| :--- | :--- | :--- |
| Hosting | **Workers + Static Assets + Durable Object SQLite** | Los assets los sirve el edge sin invocar el Worker; el Worker y el DO `CensusStore` se reservan para `/api/v1/health`, `additions`, aportes, sesión, invitaciones, moderación, exportación y claves. |
| Construcción | **Local** con `@cloudflare/vite-plugin`: `pnpm build` (o `cf build`) escribe el Build Output en `.cloudflare/output/v1/` | El artefacto verificado se sube tal cual; sin Workers Builds. |
| Dominio | Producción: `arboladoabiertobq.wsalas.com` (zona `wsalas.com`); desarrollo: `arbolado-abierto-baq-dev.wsalas.workers.dev` | Producción usa dominio propio y `workersDev: false`; el Worker dev usa solo `workers.dev` y un nombre propio para aislar su Durable Object. |
| Caché y headers | `public/_headers` | Assets con hash inmutables por 1 año; HTML siempre revalida; HSTS y hardening en `/*`; `/censo/*` con `max-age=3600, stale-while-revalidate=86400` y CORS `*`; lecturas estáticas de `/api/v1/*` y `/api/openapi.json` con reglas explícitas `max-age=300, stale-while-revalidate=3600` + CORS `*` (sin comodín `/api/v1/*`). `/aportar/`, `/login/`, `/review/` y `/admin/` llevan CSP estricta. |
| API de lectura | `scripts/generate_static_api.py` → `public/api/v1/` + `public/api/openapi.json` | `pnpm data:api` regenera índice, 341 teselas, 178 especies y 39 barrios desde `public/censo/` (562 archivos); `pnpm data:api:check` (en `verify`) falla si hay deriva. El Worker no parsea teselas. |
| Almacenamiento | **Sin D1 ni R2** en la v1 | El delta de aportes cabe en un DO SQLite; el snapshot base vive en git/assets. R2/PMTiles solo si crece el censo. |
| Dependencias externas | OpenFreeMap se consume desde el navegador | Sin costo ni cómputo en la cuenta; el estilo y los tiles no pasan por el Worker. |

## Archivos de despliegue

- `cloudflare.config.ts`: configuración por modo (`production` → Worker `arbolado-abierto-baq`,
  dominio `arboladoabiertobq.wsalas.com`; otros modos → Worker `arbolado-abierto-baq-dev`,
  `workersDev: true` sin dominio propio). Define `compatibilityDate`, entrypoint
  `worker/index.ts`, export `CensusStore` (DO SQLite), bindings `ASSETS`, secretos,
  `CORS_ALLOWED_ORIGINS` y `CENSUS_INSTANCE` (`prod`/`dev`).
- `vite.config.ts`: plugin `cloudflare()` + inputs MPA en `environments.client` y emisión del
  worker de MapLibre.
- `public/_headers`: Vite lo copia a los assets; Cloudflare lo interpreta al desplegar.
- `public/api/v1/` y `public/api/openapi.json`: artefactos generados y versionados. Se regeneran
  con `pnpm data:api` tras cambiar `public/censo/`; el script escribe en staging y lo intercambia
  con rollback ante error.
- `.dev.vars.example`: plantilla y documentación de los tres archivos ignorados: `.dev.vars`
  (local), `.dev.vars.dev` (Worker dev) y `.dev.vars.prod` (Worker prod).

## Desarrollo local

```bash
cp .dev.vars.example .dev.vars   # completar secretos solo para desarrollo local
pnpm dev                         # cf dev (modo development, no-prod) → Vite en http://127.0.0.1:5173
```

- `cf dev` delega a Vite con el plugin de Cloudflare: sirve las páginas, ejecuta el Worker y el DO
  en workerd local y carga `.dev.vars`. Sin `--mode`, el modo es `development` (config no-prod).
- `cf dev --mode dev` usa la config dev y, si existe, lee `.dev.vars.dev` en lugar de `.dev.vars`;
  no lo uses en local si no quieres cargar los secretos del Worker dev.
- `pnpm typegen` (`cf workers types`) genera `.cloudflare/types/index.d.ts` desde
  `cloudflare.config.ts` (incluye `CENSUS_INSTANCE`); también lo regeneran `dev`, `build` y
  `typecheck:worker`. Para un modo concreto: `cf workers types --mode dev`.
- Secretos por entorno: ver [`API_OPERATIONS.md`](API_OPERATIONS.md#secretos-por-entorno-prod-y-dev).

## Environments (dev y producción)

| Entorno | Worker | URL | `CENSUS_INSTANCE` | Namespace DO |
| :--- | :--- | :--- | :--- | :--- |
| Producción | `arbolado-abierto-baq` | `https://arboladoabiertobq.wsalas.com` | `prod` | `arbolado-abierto-baq_CensusStore` |
| Desarrollo | `arbolado-abierto-baq-dev` | `https://arbolado-abierto-baq-dev.wsalas.workers.dev` | `dev` | `arbolado-abierto-baq-dev_CensusStore` |
| Tests Vitest | Worker de pruebas | local | `global` (binding de `vitest.config.ts`) | local |

`cloudflare.config.ts` usa `defineConfig(({ mode }) => …)`: `mode === 'production'` devuelve el
Worker de producción (dominio propio, `workersDev: false`); cualquier otro modo (`dev`,
`development`, `test`) devuelve `arbolado-abierto-baq-dev` con `workersDev: true`. El export
`CensusStore` es el mismo en ambos; al cambiar el nombre del Worker, Cloudflare crea un namespace
DO independiente y `worker/index.ts` usa `CENSUS_INSTANCE` (`prod`/`dev`, fallback `global`) como
nombre del objeto dentro de ese namespace. Cada entorno tiene secretos y clave admin propios.

`cf build`/`cf deploy` sin `--mode` usan `production`; para dev se pasa `--mode dev`. Build Output
guarda el modo en `.cloudflare/output/v1/config.json` (`buildContext.mode`), y `--prebuilt` reusa
ese modo (si se pasa `--mode`, debe coincidir). `.cloudflare/output/v1/` es un único directorio:
un build dev sobrescribe el output de prod.

```bash
# Desarrollo: build + deploy en un paso (sube secretos dev con la versión)
cf deploy --mode dev --secrets-file .dev.vars.dev
# o build y deploy prebuilt (mismo modo en ambos comandos)
cf build --mode dev
cf deploy --prebuilt --mode dev --secrets-file .dev.vars.dev

# Producción: por defecto el modo es production (no pasar --mode dev)
cf deploy --secrets-file .dev.vars.prod
# o con Build Output de producción ya construido
cf build
cf deploy --prebuilt --secrets-file .dev.vars.prod
```

Flujo recomendado: validar cambios en dev primero (`pnpm verify` + deploy dev) y después desplegar
el mismo commit/build verificado a producción. Las claves admin se crean por entorno con
`node scripts/create_admin_key.mjs --env dev` (guarda `.secrets/admin-key-dev.env`) o
`node scripts/create_admin_key.mjs --env prod` (guarda `.secrets/admin-key.env`); las invitaciones
usan `node scripts/create_invitation.mjs --env dev|prod ...`. En un entorno nuevo, `create_admin_key`
requiere volver a declarar `ADMIN_BOOTSTRAP_KEY: bindings.secret()` y añadir el secreto; en prod y
dev actuales el binding está retirado y el bootstrap responde `401`.

## Construir y publicar

```bash
pnpm verify                  # typecheck + vitest + tests Python + data:api:check + vite build
pnpm build                   # typecheck + vite build → .cloudflare/output/v1/
cf deploy --prebuilt         # sube el Build Output existente (modo registrado)
# o, en un solo paso (recompila y despliega):
cf deploy
```

Build Output (`.cloudflare/output/v1/`): `config.json`, `workers/default/worker.config.json`,
`workers/default/bundle/index.js` y `workers/default/assets/` (8 HTML: `/`, `/visor/`,
`/privacidad/`, `/terminos/`, `/aportar/`, y paneles privados `/login/`, `/review/`, `/admin/`;
`assets/`, `_headers`, `robots.txt`, `sitemap.xml`, `censo/`, `api/`, etc.). Los tres paneles son
`noindex, nofollow` y no están en el sitemap. `cf build` produce el mismo Build Output.

La primera vez requiere sesión de `cf` (`cf auth login`) o `CLOUDFLARE_API_TOKEN` en CI. Ambos
Workers tienen tres secretos activos (`API_KEY_PEPPER`, `PII_KEY_V1`, `IP_HASH_SECRET`);
`ADMIN_BOOTSTRAP_KEY` se retiró del binding y de los Workers tras crear la primera clave admin.
El flujo de un entorno nuevo y los detalles están en
[`API_OPERATIONS.md`](API_OPERATIONS.md); nunca se guardan secretos en el repo.

## Enrutamiento Worker vs assets

`assets.runWorkerFirst` es una lista exacta: `/api/v1/health`, `/api/v1/additions`,
`/api/v1/submissions`, `/api/v1/submissions/*`, `/api/v1/invitations/exchange`,
`/api/v1/session`, `/api/v1/admin/*` y las rutas de panel/login (`/login`, `/login/*`,
`/review`, `/review/*`, `/admin`, `/admin/*`). Todas las rutas de lectura estática
(`/api/v1/index.json`, teselas, especies, barrios, `/censo/*`) y las páginas HTML públicas se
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

Para dev, usar la misma verificación contra `https://arbolado-abierto-baq-dev.wsalas.workers.dev`.

## SEO y metadatos

- `public/robots.txt` permite el rastreo y declara el sitemap; `public/sitemap.xml` lista las
  cinco URLs públicas (`/`, `/visor/`, `/privacidad/`, `/terminos/`, `/aportar/`) con `lastmod`.
- `public/landing/og-image.jpg` es la imagen social 1200×630 (captura del visor, logo y cifras).
- Cada HTML público incluye `description`, `canonical`, Open Graph, Twitter Card y JSON-LD
  (`WebSite`, `Dataset`, `WebApplication` o `WebPage` según la página; `/aportar/` no lleva
  JSON-LD inline por su CSP). Los paneles `/login/`, `/review/` y `/admin/` son privados:
  `noindex, nofollow`, sin canonical/OG/Twitter.
- Al cambiar cifras, fuentes o fechas: actualizar `lastmod` en `public/sitemap.xml`, los
  `dateModified`/`datePublished` de los JSON-LD, la fecha de «Última actualización» de las páginas
  legales si cambia su texto y regenerar `og-image.jpg` si cambian las cifras de la tarjeta.
- Validación rápida:

```bash
curl -s https://arboladoabiertobq.wsalas.com/robots.txt
curl -s https://arboladoabiertobq.wsalas.com/sitemap.xml
curl -s https://arboladoabiertobq.wsalas.com/ | grep -c 'application/ld+json'
```
