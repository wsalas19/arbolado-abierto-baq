# Despliegue en Cloudflare

Piloto publicado en <https://arboladoabiertobq.wsalas.com>.

## Decisiones de cómputo

| Decisión | Elección | Por qué |
| :--- | :--- | :--- |
| Producto de hosting | **Workers + Static Assets + Durable Object SQLite** | Los assets los sirve el edge sin invocar el Worker; el Worker y el DO `CensusStore` se reservan para `/api/v1/health`, altas, moderación, export y contadores (fases 0–3). |
| Construcción | **Local** con `@cloudflare/vite-plugin` v2: `npm run build` (o `cf build`) escribe el Build Output en `.cloudflare/output/v1/` | El artefacto verificado se sube tal cual; sin Workers Builds por ahora. `dist/` ya no es el destino del despliegue. |
| Dominio | `arboladoabiertobq.wsalas.com` (zona `wsalas.com`) | DNS y TLS administrados por Cloudflare; `workers.dev` desactivado para tener una sola URL canónica. |
| Caché y headers | `public/_headers` | Assets con hash inmutables por 1 año; HTML siempre revalida; HSTS y hardening básico en `/*`; `/censo/*` usa `Cache-Control: public, max-age=3600, stale-while-revalidate=86400` + `Access-Control-Allow-Origin: *`; las lecturas estáticas (`/api/v1/index.json`, `/api/v1/meta.json`, `/api/v1/stats.json`, `/api/v1/species/*`, `/api/v1/barrios/*`, `/api/v1/tiles/*`, `/api/openapi.json`) tienen reglas explícitas con `Cache-Control: public, max-age=300, stale-while-revalidate=3600` + `Access-Control-Allow-Origin: *`, sin regla comodín `/api/v1/*`. |
| API de lectura estática | `scripts/generate_static_api.py` → `public/api/v1/` (+ `public/api/openapi.json`) | `npm run data:api` regenera índice, 341 teselas, 178 especies y 39 barrios desde `public/censo/` (562 archivos, 36,3 MB raw; `index.json` 20,1 KB; tesela máxima 186,6 KB raw / 12,1 KB gzip). Lecturas solo estáticas: el Worker no parsea teselas. `npm run data:api:check` (incluido en `verify`) falla si hay deriva. |
| Dependencias externas | OpenFreeMap se consume desde el navegador | Sin costo ni cómputo en la cuenta; el estilo y los tiles no pasan por el Worker. |

## Archivos de despliegue

- `cloudflare.config.ts`: nombre del Worker (`arbolado-abierto-baq`), `compatibilityDate`, `entrypoint` (`worker/index.ts`), export `CensusStore` (DO SQLite), bindings (`ASSETS`, 4 secretos y `CORS_ALLOWED_ORIGINS`), dominio y `workersDev: false`.
- `vite.config.ts`: plugin `cloudflare()` + inputs MPA en `environments.client` y emisión del worker de MapLibre.
- `public/_headers`: Vite lo copia a los assets; Cloudflare lo interpreta al desplegar y no lo sirve como archivo.
- `.dev.vars.example`: plantilla de secretos para desarrollo local; `.dev.vars` es local y está en `.gitignore`.
- `public/api/v1/` y `public/api/openapi.json`: artefactos generados (versionados en git). Se regeneran con `npm run data:api` tras cambiar `public/censo/`; `scripts/generate_static_api.py` escribe en un directorio de staging y lo intercambia con rollback ante error para no dejar teselas viejas, y admite `--check`.

## Desarrollo local

```bash
cp .dev.vars.example .dev.vars   # completar secretos solo para desarrollo
npm run dev                      # cf dev → Vite en http://127.0.0.1:5173
```

- `cf dev` delega a Vite con el plugin de Cloudflare: sirve las páginas, ejecuta el Worker y el DO en workerd local y carga `.dev.vars`.
- `npm run typegen` (`cf workers types`) genera `.cloudflare/types/index.d.ts` a partir de `cloudflare.config.ts`; también lo regeneran `dev`, `build` y `typecheck:worker`.
- `PII_KEY_V1` debe ser base64url de exactamente 32 bytes:
  `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.

## Verificación

```bash
npm run verify
```

Ejecuta `typecheck` (app, worker y config), `vitest run` (Worker/DO en workerd), `test:data` (unittest de Python, incluida la reconstrucción exacta de la API estática), `data:api:check` (deriva de `public/api/v1/` y `public/api/openapi.json`) y `vite build`.

## Construir y publicar

```bash
npm run build              # typecheck + vite build → .cloudflare/output/v1/
cf deploy --prebuilt       # sube el Build Output existente
# o, en un solo paso (recompila y despliega):
cf deploy
```

Build Output (`.cloudflare/output/v1/`): `config.json`, `workers/default/worker.config.json`, `workers/default/bundle/index.js` y `workers/default/assets/` (5 HTML: `/`, `/visor/`, `/privacidad/`, `/terminos/`, `/aportar/`; `assets/`, `_headers`, `robots.txt`, `sitemap.xml`, `censo/`, `api/`, etc.). `cf build` produce el mismo Build Output. `/aportar/` lleva CSP estricta en `public/_headers` (sin scripts ni estilos inline).

Secretos de producción (nunca en el repo):

```bash
# opción A: subirlos junto con el deploy (solo se suben las claves declaradas)
cf deploy --secrets-file <archivo-con-los-4-secretos>
# opción B: instalarlos en el Worker
cf workers secrets update API_KEY_PEPPER --text "<valor>" --worker arbolado-abierto-baq
# repetir para PII_KEY_V1, IP_HASH_SECRET y ADMIN_BOOTSTRAP_KEY
```

La primera vez requiere sesión de `cf` (`cf auth login`) o `CLOUDFLARE_API_TOKEN` en CI.

## Enrutamiento Worker vs assets

`assets.runWorkerFirst` es una lista exacta: `/api/v1/health`, `/api/v1/additions`, `/api/v1/submissions`, `/api/v1/submissions/*`, `/api/v1/admin/*`. Todas las rutas de lectura estática (`/api/v1/index.json`, teselas, especies, barrios, `/censo/*`) y las páginas HTML se sirven desde assets sin gastar cupo del Worker; cuando el archivo no existe, la petición cae al Worker (que responde `404` problem+json en `/api/*`). No usar `/api/*` como comodín ni reglas negativas (`!`): mandaría las lecturas base por el Worker.

En `public/_headers` las rutas estáticas de lectura tienen reglas explícitas (`/api/v1/index.json`, `/api/v1/meta.json`, `/api/v1/stats.json`, `/api/v1/species/*`, `/api/v1/barrios/*`, `/api/v1/tiles/*`, `/api/openapi.json`) en lugar de una regla amplia `/api/v1/*`, para no aplicar cabeceras de caché pública a respuestas dinámicas del Worker por error. Las teselas y especies viven en `public/api/v1/` y se sirven como assets.

`vite preview` también ejecuta el Worker y el DO en workerd local (útil para probar el Build Output antes de desplegar), pero no replica el edge real de Cloudflare; la verificación final se hace con `curl` tras el deploy.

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
