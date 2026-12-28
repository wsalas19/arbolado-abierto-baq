# Especificación: API pública y aportes ciudadanos de árboles

**Estado:** especificación v1 con decisiones tomadas (2026-12-27)  
**Alcance:** endpoints `/api/v1/*` en el mismo Worker de `arboladoabiertobq.wsalas.com`, lecturas
del censo actual y alta de árboles mediante API key de invitación.  
**Plan objetivo:** Workers Free + Durable Objects Free (SQLite) + assets estáticos. Sin costo
mensual; todo lo que se pueda servir sin invocar el Worker va por assets.

**Decisiones del dueño (2026-12-27):** lectura base solo estática (índice + teselas);
altas solo con API key/invitación (sin formulario anónimo en v1); contacto opcional cifrado;
licencia CC BY 4.0 para aportes aceptados; fotos en fase 4; cupo global de 2.000 altas/día.

### Nota de implementación (fase 0)

Decisiones tomadas al implementar la fase 0; las correcciones de spec marcadas como pendientes
se aplican en las fases 1–4 sin reescribir todavía el resto del documento.

- **Build y deploy:** `npm run build` (o `cf build`) con `@cloudflare/vite-plugin` v2 escribe el
  Build Output en `.cloudflare/output/v1/` y se publica con `cf deploy --prebuilt` (o `cf deploy`,
  que recompila); el antiguo despliegue subiendo `dist/` queda obsoleto. `npm run verify` corre typecheck + tests +
  build; `npm run dev` (`cf dev`) levanta Vite + Worker/DO local y `vite preview` ejecuta el Build
  Output en workerd.
- **Enrutamiento:** `runWorkerFirst` es una lista exacta (`/api/v1/health`, `/api/v1/additions`,
  `/api/v1/submissions`, `/api/v1/submissions/*`, `/api/v1/admin/*`); las lecturas estáticas se
  sirven por assets y no se usa `/api/*` ni exclusiones `!`.
- **Celda de ejemplo:** la celda que contiene `BAQ-0002-1-1` es `4395_-29913` (sustituye a
  `4396_-29914` en los ejemplos de §5.1).
- **Terminología `source` vs `origin`:** `source` es la procedencia del registro
  (`barrio_abajo_2023`, `barranquilla_verde_2026`, `aporte_ciudadano`) y `origin` es el origen
  ecológico (`Native`, `Exotic`, `Unknown`). En el alta, el método de observación
  (`campo`, `foto`, `vecino`, `otro`) se llama `observation_source`; §4.3 ya usa ese nombre y
  §5.1 queda alineado en las fases siguientes.
- **Migraciones:** el SQLite del Durable Object rechaza `PRAGMA user_version` con `SQLITE_AUTH`;
  la versión aplicada se guarda en la tabla `schema_meta(id, version)` y `migrate(storage)` corre
  cada migración dentro de `transactionSync`.
- **API estática (fase 1):** `scripts/generate_static_api.py` (`npm run data:api`) genera
  `public/api/v1/` desde `public/censo/` con reemplazo por directorio de staging y rollback ante
  error, y modo `--check` (incluido en `verify`); `scripts/build_openapi.py` genera
  `public/api/openapi.json` (OpenAPI 3.1). Salida compacta UTF-8 con salto de línea final, claves
  ordenadas y árboles ordenados por `id`; `species/index.json` y las listas de `index.json` van
  por abundancia descendente y nombre; las celdas de `index.json` van ordenadas por clave.
  `meta.json` y `stats.json` son copias byte a byte. Salida actual: 562 archivos, 36,3 MB raw;
  `index.json` 20,1 KB raw (6,0 KB gzip); tesela máxima 186,6 KB raw (12,1 KB gzip,
  `4380_-29919`); `mangifera_indica.json` 3,5 MB raw (161 KB gzip). Las lecturas son solo
  estáticas: el Worker no parsea teselas ni se usa el supuesto de ≤120 KB por tesela.
  Normalización e invariantes del DTO: `estado` vacío → `Sin dato`, `riesgo` vacío → `sin_dato`
  (coincide con `stats.json`), `empl` vacío → `Sin dato`, `barrio` vacío → `Sin barrio` (slug
  `sin_barrio`, no `sin-barrio`); una especie fuera de `species.json` solo se acepta si es
  exactamente `Sin identificar`; el prefijo del ID debe coincidir con `source` (`BAQ-` →
  `barrio_abajo_2023`, `BV-` → `barranquilla_verde_2026`, `AP-` → `aporte_ciudadano`) y un
  `source` v2 explícito debe coincidir; `submission_id` es obligatorio en aportes ciudadanos y
  prohibido en registros base; IDs duplicados se rechazan; slugs de especie
  `^[a-z0-9]+(?:_[a-z0-9]+)*$` y de barrio `^[a-z0-9]+(?:-[a-z0-9]+)*$` o `sin_barrio`, con
  rechazo de colisiones y rutas inválidas.
- **API dinámica (fase 2):** `scripts/build_worker_catalog.py` genera
  `worker/generated/census-catalog.json` (178 especies + enums canónicos de
  `trees.json.dict`, incluido en `data:api`/`verify`); `POST/GET /admin/keys` y revoke
  funcionan con bootstrap único (primera clave `trusted` con `keys:admin`, luego `403
  bootstrap_disabled`) y tokens `aabq_prod_<16 hex>_<43 base64url>` (el entorno de claves
  creadas es `prod`). `POST /submissions` valida estrictamente contra el catálogo y OpenAPI
  (`validation_error`/`out_of_coverage`/`unknown_species`), cifra contacto con AES-256-GCM
  (`PII_KEY_V1`, AAD `${submissionId}|v1`) solo si hay nombre/email, y hace idempotencia 24 h
  (`Idempotency-Key` = UUID v4 canónico en minúsculas) y cuotas en una sola transacción: hora en
  `token_buckets`; día por clave (`submit:key:<key_id>:<YYYY-MM-DD>`, 200/1000) y cupo global
  (`submissions:global:<YYYY-MM-DD>`, 2000) como contadores duros en `daily_counters`. Para
  `Sin identificar` se rechazan `common_name` y `family`
  (el payload usa `cn: "Sin identificar"`, `family: null`, `origin: "Unknown"`); `barrio:
  "Otro"` se publica como `Sin barrio`. `GET /additions` devuelve `{items, next_cursor}` con
  cursor keyset opaco, `since` ISO-8601 sobre `created_at` y caché de 60 s en el Worker.
  Estado/retiro: credencial inválida/ausente → `401 invalid_api_key` con
  `WWW-Authenticate: Bearer`; recibo malformado → `401`; recibo bien formado o clave que no
  corresponden al alta → `404 not_found`; `auto_approve` exige `trusted` + `moderation:write`.
- **Moderación, exportación y compactación (fase 3):** rutas admin implementadas con scopes
  `moderation:read`/`moderation:write`/`submissions:contact`/`export:read`/`export:write`
  (bucket admin 300/min; acciones de exportación 10/h por clave). `GET /admin/submissions` usa
  cursor keyset opaco `(created_at,id)`, `limit` 1–100 por defecto 50; el detalle omite siempre
  el contacto salvo `include_contact=true` + `submissions:contact` (audita `contact_viewed`).
  `approve` acepta `patch` solo con campos públicos validados por las reglas de alta (si cambia
  `species` se re-derivan `cn`/`family`/`form`/`origin`); `reject`/`duplicate` y `events`
  registran eventos sin PII. Exportación: `POST /admin/exports` reserva un único lote abierto
  (`limit` 1–1000, por defecto 1000) con `checksum` `sha256:<hex>` y `tree_count` desde su
  creación; `GET /admin/export?batch=` regenera byte a byte el NDJSON y admite lotes `open` o
  `completed` (abandonado → `409 invalid_transition`); `complete` exige
  `{checksum, snapshot_version}` (repetir igual es no-op; `409 checksum_mismatch` o
  `invalid_transition`); `abandon` libera las reservas. `scripts/merge_submissions.py --batch`
  valida checksum/cabecera/DTOs, es idempotente si el lote ya se fusionó, rechaza conflictos y
  lotes parciales/mezclados, escribe el snapshot v2 de forma atómica, recalcula
  `species/stats/meta` (la versión es `max(versión existente, generado existente,
  created_at[:10])` sin retroceder), actualiza `meta.aportes` y regenera la API estática,
  catálogo y OpenAPI. La compactación (`export:write`) borra `idempotency` vencidas,
  `token_buckets` >2 días y `daily_counters` >30 días, y anula `payload_json`/`notes` de
  aprobadas exportadas tras `grace_days` (1–365, por defecto 90); nunca borra `contact_enc` de
  aprobadas (`approved_contacts_deleted: 0`).
- **Formulario `/aportar/` (fase 4):** página MPA estática (entrada `aportar/index.html` en
  `vite.config.ts`) con CSP estricta en `public/_headers` (`default-src 'self'; script-src
  'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none';
  base-uri 'self'; frame-ancestors 'self'`, sin scripts/estilos inline). La clave de invitación
  se pega, se guarda solo en `sessionStorage` (`aabq:aportar:api-key`) y se envía únicamente en
  `Authorization: Bearer`; nunca en URL, `localStorage` ni logs. Catálogos cargados desde
  `/api/v1/species/index.json` y `/api/v1/index.json`; enums desde
  `worker/generated/census-catalog.json`. Aviso de posible duplicado (no bloqueante): debounce
  de 350 ms, 3×3 teselas alrededor de la celda con caché en memoria, haversine ≤ 3 m, lista de
  candidatos con `textContent` y mensaje «un moderador lo revisará». `Idempotency-Key` UUID v4
  reutilizada por carga útil canónica idéntica. Consulta de estado con ID + token de recibo en
  cabecera `X-Receipt-Token` (nunca query). Enlaces en el pie de `index.html`,
  `privacidad/index.html`, `terminos/index.html`; `/aportar/` en `sitemap.xml`. Sin fotos/R2,
  sin email, sin Turnstile ni altas anónimas, sin canje de enlace de un solo uso y sin UI de
  administración (pendientes para iteraciones futuras).
- **Esquema v2 y reglas pendientes (fases 2–3):** tablas `api_keys` (scopes en `scopes_json`,
  `tier` `collaborator|trusted`, `created_by`), `submissions` (`cell` en vez de `geohash`,
  `notes`, `created_by_key NOT NULL`, `payload_json` nullable, `license_id`,
  `license_consent_at NOT NULL` — el consentimiento CC BY 4.0 es obligatorio en toda alta —,
  `review_reason`, `duplicate_of`, `compacted_at`), `exports` (estado, `tree_count`, `checksum`),
  `export_items`, `idempotency` (`submission_id NOT NULL`, 24 h), `token_buckets.updated_at_ms`,
  `daily_counters`, `sequences`; cupo global de 2.000/día y compactación/retención según
  §8.4–8.5.

## 1. Objetivo

1. Exponer el censo ya reunido (38.519 árboles, 178 especies) como API JSON pública y estable,
   con consultas filtradas y paginadas, sin poner en riesgo el rendimiento del sitio estático.
2. Permitir que futuras instancias del autor (u otros clientes autorizados) agreguen árboles
   nuevos mediante un formulario conectado a la API.
3. Mantener el dato publicado auditable: toda alta ciudadana pasa por validación y moderación
   antes de aparecer como parte del censo.

No objetivos de esta versión: edición libre del censo base, borrado público, cuentas de usuario,
carga de fotos (fase 4), búsqueda full-text avanzada ni consultas SQL arbitrarias.

## 2. Contexto actual

| Pieza | Estado |
| :--- | :--- |
| Hosting | Worker `arbolado-abierto-baq` con assets estáticos + Worker/DO de estado (`cloudflare.config.ts`, Build Output `.cloudflare/output/v1/`, `cf deploy --prebuilt`) |
| Censo | JSON columnar en `public/censo/`: `trees.json` (2,2 MB, ~346 KB gzip), `species.json` (76 KB), `stats.json` y `meta.json` |
| Visor | Lee `/censo/trees.json` directo desde el CDN; sin cómputo en el edge |
| IDs | `BAQ-0002-1-1` (Barrio Abajo 2023) y `BV-2-30668` (Barranquilla Verde 2026) |
| Esquema del árbol | `id, lat, lon, sp, h, dbh, trunk, estado, riesgo, empl, barrio`; diccionarios en `trees.json.dict` |
| Legal | Privacidad y términos actualizados al 2026-12-28 (incluye formulario `/aportar/` con clave de invitación, API keys y contacto opcional cifrado) |

Dos hechos de plataforma condicionan el diseño:

- **No hay sistema de archivos persistente en el runtime de Workers.** Los JSON de
  `public/censo/` son artefactos de build: no se pueden escribir desde una petición y cualquier
  cambio en memoria desaparece al reciclar el isolate o el deploy. Actualizar los JSON con `fs`
  solo es posible en el ETL/CI local (`scripts/`) seguido de `npm run build` y `cf deploy --prebuilt`.
- **Las lecturas masivas ya las resuelve el CDN.** Meter 38.519 filas a una base para servirlas
  por API encarece cada carga; conviene dejar el censo base como snapshot estático y usar la base
  solo para el delta (aportes) y metadatos.

## 3. Decisiones de arquitectura

| # | Decisión | Razón |
| :--- | :--- | :--- |
| D1 | **Censo base estático + delta en Durable Object SQLite** (`CensusStore`) | El base se sirve por CDN sin cómputo; el DO guarda solo aportes, auditoría, claves y contadores (decenas de KB, no 38k filas) |
| D2 | **Sin `fs` en tiempo de petición**; el merge a JSON se hace en export + deploy | El runtime no tiene disco persistente; el DO es la fuente de verdad de los aportes |
| D3 | **Toda alta ciudadana entra como `pending` y requiere aprobación** | Evita spam, vandalismo y datos falsos en el mapa; deja trazabilidad de quién aprobó qué |
| D4 | **Altas solo con API key/invitación** (`trees:write`); sin formulario anónimo en v1 | Evita spam y bots sin depender de captcha; cada aportante recibe una clave con label, scopes y vencimiento; el formulario `/aportar/` usa una clave de invitación en `sessionStorage` |
| D5 | **Lecturas públicas = assets estáticos sin pasar por el Worker**: índice, metadatos, especies, barrios y teselas geográficas precomputadas en el ETL | En Free toda petición que toca el Worker cuenta contra 100.000/día (aunque sea caché) y el CPU es 10 ms; los assets son gratis e ilimitados |
| D6 | **No D1 en la v1** | El volumen de escritura es bajo; un DO SQLite alcanza y simplifica la transacción. D1 entra si aparecen reportes SQL del lado servidor sobre todo el censo |
| D7 | **El Worker + DO se reservan para lo que cambia de estado**: altas, consulta de estado, moderación, claves, export y `/health` | Presupuesto compartido de 100.000 req/día del Worker y 100.000 req/día del DO; las lecturas estáticas no lo consumen |

```
Navegador / cliente API / formulario
        │
        ▼
Cloudflare edge: TLS, WAF/rate limit
        │  /api/*                                  /  /visor/  /censo/*  /api/v1/tiles/*  (assets)
        │  (solo estado: altas con API key, admin, additions, health)
        ▼                                                    │
Worker arbolado-abierto-baq (router /api/v1)                 ▼
  ├── lee snapshot base (ASSETS + cache en isolate)     Assets estáticos (CDN)
  ├── cachea respuestas de lectura (Workers Cache)
  └── RPC ──► Durable Object CensusStore (SQLite)
                 ├── submissions / submission_events
                 ├── additions (aprobados, delta público)
                 ├── api_keys / idempotency / counters
                 └── exports
        │
        ▼ (manual o cron)
scripts/merge_submissions.py ──► public/censo/*.json ──► build + cf deploy --prebuilt
```

### Configuración Cloudflare (implementada en fase 0)

`cloudflare.config.ts` con `cf` 1.4 y `@cloudflare/vite-plugin` v2 (sin binding propio del DO:
`CensusStore` se accede con `ctx.exports.CensusStore`):

```ts
import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'arbolado-abierto-baq',
    compatibilityDate: '2026-12-25',
    entrypoint,
    domains: ['arboladoabiertobq.wsalas.com'],
    workersDev: false,
    assets: {
      runWorkerFirst: [
        '/api/v1/health',
        '/api/v1/additions',
        '/api/v1/submissions',
        '/api/v1/submissions/*',
        '/api/v1/admin/*',
      ],
    },
    exports: {
      CensusStore: exports.durableObject({ storage: 'sqlite' }),
    },
    env: {
      ASSETS: bindings.assets(),
      API_KEY_PEPPER: bindings.secret(),
      PII_KEY_V1: bindings.secret(),
      IP_HASH_SECRET: bindings.secret(),
      ADMIN_BOOTSTRAP_KEY: bindings.secret(),
      CORS_ALLOWED_ORIGINS: bindings.text('https://arboladoabiertobq.wsalas.com'),
    },
    observability: { enabled: true },
  },
});
```

Vite compila el front (entorno `client`) y el Worker (entorno `ssr`) y escribe el Build Output
en `.cloudflare/output/v1/`; `cloudflare.config.ts` es la única fuente de verdad del Worker.

## 4. Modelo de datos

### 4.1 Snapshot base (sin cambios de formato)

`public/censo/*.json` sigue siendo el censo publicado. Cada export agrega a `meta.json`:

```json
{
  "version": "2026-12-27",
  "generado": "2026-12-27",
  "aportes": { "aprobados": 0, "ultimoExport": null }
}
```

Los aportes aprobados que se exporten al snapshot usan IDs nuevos `AP-<AAAAMMDD>-<6>` (por
ejemplo `AP-20261227-000042`), exclusivos del delta, para no colisionar con `BAQ-*` ni `BV-*`.
Cada árbol exportado conserva su `source: "aporte_ciudadano"` y `submission_id`.

### 4.2 Tablas del Durable Object (SQLite)

```sql
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','duplicate','withdrawn')),
  payload_json TEXT NOT NULL,          -- campos validados del árbol, sin PII
  lat REAL NOT NULL CHECK (lat BETWEEN 10.85 AND 11.10),
  lon REAL NOT NULL CHECK (lon BETWEEN -74.95 AND -74.70),
  geohash TEXT NOT NULL,
  species TEXT NOT NULL,               -- nombre científico normalizado o 'Sin identificar'
  contact_enc TEXT,                    -- AES-256-GCM de {nombre?, email?}; NULL si no se envió
  contact_key_id TEXT,                 -- 'v1'
  created_by_key TEXT,                 -- key_id que creó el alta (auditoría)
  receipt_hash TEXT NOT NULL,          -- SHA-256 del token de recibo
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_at TEXT,
  reviewer TEXT,
  review_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status, created_at);
CREATE INDEX IF NOT EXISTS idx_submissions_geohash ON submissions(geohash);

CREATE TABLE IF NOT EXISTS additions (
  id TEXT PRIMARY KEY,                 -- AP-AAAAMMDD-NNNNNN
  submission_id TEXT NOT NULL UNIQUE REFERENCES submissions(id),
  payload_json TEXT NOT NULL,          -- solo campos públicos
  lat REAL NOT NULL, lon REAL NOT NULL, geohash TEXT NOT NULL,
  species TEXT NOT NULL,
  created_at TEXT NOT NULL,
  export_batch TEXT                    -- NULL hasta que se exporte al snapshot
);

CREATE TABLE IF NOT EXISTS submission_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id TEXT NOT NULL,
  event TEXT NOT NULL,                 -- created | validated | approved | rejected | duplicate | withdrawn | exported | contact_viewed
  actor TEXT NOT NULL,                 -- key_id | 'public' | 'system'
  at TEXT NOT NULL,
  data_json TEXT
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,              -- HMAC-SHA-256(pepper, secreto)
  label TEXT NOT NULL,
  scopes TEXT NOT NULL,                -- JSON array
  tier TEXT NOT NULL DEFAULT 'default',
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  tree_count INTEGER NOT NULL DEFAULT 0,
  checksum TEXT
);

CREATE TABLE IF NOT EXISTS token_buckets (
  bucket_key TEXT PRIMARY KEY,         -- p.ej. 'submit:ip:<hmac>' o 'write:key:<key_id>'
  tokens REAL NOT NULL,
  updated_at TEXT NOT NULL
);
```

Operaciones de escritura usan `ctx.storage.transactionSync()` para guardar en una sola
transacción: validación final, `submissions`, `submission_events`, `idempotency` y contador.
La identificación del DO es fija (`idFromName("global")`) mientras el volumen sea bajo.

### 4.3 Campos del alta (`POST /api/v1/submissions`)

Cuerpo JSON máximo: **16 KB**. Campos desconocidos se rechazan (`additionalProperties: false`).

| Campo | Tipo | Obligatorio | Regla |
| :--- | :--- | :--- | :--- |
| `lat`, `lon` | number | sí | WGS84, 6 decimales; dentro del bbox de Barranquilla (`10.85..11.10`, `-74.95..-74.70`) |
| `species` | string | sí | Nombre exacto de `species.json` (normalizado sin distinción de tildes/mayúsculas) o `Sin identificar`; si no existe → 422 `unknown_species` |
| `form` | enum | sí | `Tree`, `Palm`, `Shrub`, `Grass` |
| `common_name` | string | no | ≤ 80 caracteres; por defecto el del catálogo |
| `family` | string | no | ≤ 80; por defecto la del catálogo |
| `height_m` | number | no | 0,5–60 |
| `dbh_cm` | number | no | 1–500 |
| `trunk_count` | integer | no | 1–20 (se guarda como `trunk`) |
| `estado` | enum | no | `Sano`, `Parcialmente seco`, `Seco o muerto` (vacío si no se conoce) |
| `riesgo` | enum | no | `ninguno`, `moderado`, `severo` (vacío si no se conoce) |
| `empl` | enum | no | Uno de los valores canónicos de `trees.json.dict.empl` (p. ej. `SCU - Sistema circulación urbana`); ver `worker/generated/census-catalog.json` |
| `barrio` | enum | no | Uno de los valores de `trees.json.dict.barrio` o `Otro` (se publica como `Sin barrio`) |
| `observed_at` | string | no | `AAAA-MM` o `AAAA-MM-DD`; no futura; ≥ 2000-01-01 |
| `observation_source` | enum | no | `campo`, `foto`, `vecino`, `otro` (método de observación; no confundir con `source`, que es la procedencia del registro) |
| `notes` | string | no | ≤ 1000, texto plano; se escapa al mostrar; no público hasta aprobar |
| `license_consent` | boolean | sí | Debe ser `true` (const): aceptación de la licencia CC BY 4.0 en toda alta |
| `contributor` | object | no | `{ name?: ≤80, email?: email ≤254, privacy_consent?: true }`; si se envía `name` o `email`, `privacy_consent` es obligatorio y debe ser `true` (const) |

La fecha de servicio (`created_at`) la pone el servidor. El cliente puede enviar
`Idempotency-Key: <uuid v4>` para evitar duplicados por reintento. Todas las altas exigen
`Authorization: Bearer <api_key>` con scope `trees:write`, `Content-Type: application/json` y
cuerpo ≤ 16 KB; no hay altas anónimas en v1. `license_consent` y `privacy_consent` se validan
también en el formulario `/aportar/`.

### 4.4 Artefactos estáticos de lectura (sin cómputo)

`scripts/generate_static_api.py` (`npm run data:api`) emite, a partir de los JSON de
`public/censo/`, un árbol de archivos en `public/api/v1/` que el CDN sirve sin invocar el
Worker. Se regeneran en cada export y se despliegan con el resto del Build Output
(`.cloudflare/output/v1/`):

| Archivo | Contenido | Tamaño medido (2026-12-27) |
| :--- | :--- | :--- |
| `/api/v1/index.json` | Manifiesto: versión, fecha, conteos, rejilla usada, celdas con conteo, especies y barrios | 20,1 KB raw (6,0 KB gzip) |
| `/api/v1/meta.json`, `/api/v1/stats.json` | Copia byte a byte de `/censo/meta.json` y `/censo/stats.json` | 1,6 KB y 2,0 KB |
| `/api/v1/species/index.json` | 178 especies con `name, slug, common, family, form, abundance` | 22,8 KB |
| `/api/v1/species/{slug}.json` | Ficha de la especie + árboles asociados | máximo 3,5 MB raw / 161 KB gzip (Mangifera, 11.665 árboles) |
| `/api/v1/barrios/{slug}.json` | Árboles del barrio (máximo La Victoria: 3.233) | máximo 990,8 KB raw (La Victoria) |
| `/api/v1/tiles/{celda}.json` | Árboles de una celda de 0,0025° (~270 × 550 m) | 341 celdas no vacías; máximo 186,6 KB raw / 12,1 KB gzip (`4380_-29919`, 618 árboles) |
| `/api/openapi.json` | Especificación OpenAPI 3.1 estática | 109,7 KB raw (12,2 KB gzip) |
| `/censo/trees.json` | Snapshot columnar completo (ya existe) | 2,2 MB (~346 KB gzip) |

Salida total: 562 archivos en `public/api/v1/` (341 teselas, 178 especies + índice, 39 barrios,
`index.json`, `meta.json`, `stats.json`), 36,3 MB raw; en el edge se comprime por archivo.
La rejilla de 0,0025° (`lat`/`lon` divididos entre 0,0025, truncados hacia abajo) tiene 341
celdas con árboles en el censo actual; la de 0,005° tiene 106 celdas (media 363, máximo 1.682).
Se elige 0,0025° porque deja las teselas pequeñas para clientes; las lecturas son solo
estáticas (el Worker no parsea teselas) y el total de archivos del sitio queda muy por debajo
del tope de 20.000 archivos por versión del plan Free. Los archivos se sirven con `Cache-Control: public,
max-age=300, stale-while-revalidate=3600` y `Access-Control-Allow-Origin: *` mediante reglas
explícitas en `public/_headers` (`/api/v1/index.json`, `/api/v1/meta.json`,
`/api/v1/stats.json`, `/api/v1/tiles/*`, `/api/v1/species/*`, `/api/v1/barrios/*`,
`/api/openapi.json`; sin comodín `/api/v1/*`); al cambiar el snapshot cambia la versión en
`index.json`.

## 5. API v1

Base: `https://arboladoabiertobq.wsalas.com/api/v1`. Formato JSON UTF-8. Errores con
`application/problem+json` (RFC 9457) y campo `code`.

```json
{
  "type": "https://arboladoabiertobq.wsalas.com/api/v1/errors/out_of_coverage",
  "title": "Solicitud inválida",
  "status": 422,
  "detail": "lat está fuera del área de Barranquilla",
  "instance": "/api/v1/submissions",
  "code": "out_of_coverage",
  "request_id": "8da7cd1d-8ce1-4bc4-8b39-0aedeb640c1f",
  "errors": [{ "field": "lat", "message": "Debe estar entre 10.85 y 11.10" }]
}
```

Códigos de error por estado: `400` `invalid_json` / `invalid_cursor`; `401`
`invalid_api_key`; `403` `insufficient_scope`; `404` `not_found`; `405`
`method_not_allowed`; `409` `invalid_transition` / `idempotency_conflict` / `no_additions` /
`export_open` / `checksum_mismatch`; `413` `payload_too_large`; `415`
`unsupported_media_type`; `422` `validation_error` / `out_of_coverage` / `unknown_species`;
`429` `rate_limited`; `503` `daily_cap_reached`.

### 5.1 Lectura pública (assets estáticos, sin API key ni Worker)

Estas rutas las sirve Workers Static Assets directamente: no gastan peticiones del Worker ni
del DO y no tienen límite diario en el plan Free. CORS abierto (`*`).

| Ruta estática | Uso |
| :--- | :--- |
| `GET /api/v1/index.json` | Punto de entrada para clientes y agentes: versión, endpoints, celdas, especies y conteos |
| `GET /api/v1/meta.json`, `/api/v1/stats.json` | Metadatos y estadísticas base |
| `GET /api/v1/species/index.json`, `/api/v1/species/{slug}.json` | Catálogo y ficha por especie |
| `GET /api/v1/barrios/{slug}.json` | Árboles de un barrio |
| `GET /api/v1/tiles/{celda}.json` | Árboles de una celda geográfica; para un bbox se piden las celdas que lo cruzan y se filtran en el cliente |
| `GET /censo/trees.json`, `/censo/species.json`, `/censo/stats.json`, `/censo/meta.json` | Descarga completa (sin cambio) |

Cada registro público de árbol tiene: `id, lat, lon, sp, cn, family, form, origin, h, dbh,
trunk, estado, riesgo, empl, barrio, source` (`origin`: origen ecológico `Native`, `Exotic` o
`Unknown`; `source`: procedencia `barrio_abajo_2023`, `barranquilla_verde_2026` o
`aporte_ciudadano`).

Los aportes aprobados que aún no se han exportado al snapshot se consultan en el delta vivo:

| Método y ruta (Worker) | Descripción | Costo |
| :--- | :--- | :--- |
| `GET /api/v1/additions?since=&limit=&cursor=` | Aportes `approved` del DO en formato público como `{items, next_cursor}`; `since` = cota inferior ISO-8601 opcional sobre `created_at`; `cursor` = cursor opaco keyset; `limit` 1–500 (por defecto 100); cache 60 s | 1 req Worker + 1 req DO + ~N filas leídas |
| `GET /api/v1/health` | `{ status, version, time }` sin tocar el DO | 1 req Worker |

No hay buscador dinámico por bbox/especie en el Worker en v1: todas las lecturas base son
estáticas (assets) y el Worker no parsea teselas.

Ejemplo con assets:

```bash
# Índice de celdas y especies
curl -s https://arboladoabiertobq.wsalas.com/api/v1/index.json

# Tesela de la celda de Barrio Abajo (sin Worker)
curl -s https://arboladoabiertobq.wsalas.com/api/v1/tiles/4395_-29913.json

# Delta de aportes aprobados aún no exportados
curl -s "https://arboladoabiertobq.wsalas.com/api/v1/additions?limit=100"
```

### 5.2 Altas de árboles

| Método y ruta | Auth | Descripción |
| :--- | :--- | :--- |
| `POST /submissions` | `Bearer` con `trees:write` | Crea un alta en estado `pending` (o `approved` si la clave también tiene `moderation:write` y envía `?auto_approve=true`) |
| `GET /submissions/:id` | `Bearer` con `trees:write` **o** `X-Receipt-Token` (solo cabecera; nunca query string) | Consulta estado: `{ id, status, species, lat, lon, created_at, updated_at, review_reason?, review_note? }`; nunca devuelve contacto; sin credenciales o recibo malformado → `401 invalid_api_key` (con `WWW-Authenticate: Bearer`); si el alta no existe o las credenciales no son del alta → `404 not_found` (no enumerante) |
| `DELETE /submissions/:id` | `Bearer` con `trees:write` **o** `X-Receipt-Token` (solo cabecera; nunca query string) | Retira un alta propia solo si sigue `pending` → `withdrawn`; si no existe o no es propia → `404 not_found`; si ya no está `pending` → `409 invalid_transition`; evento `withdrawn` con actor `public` si se usó recibo |

Respuesta `201 Created`:

```json
{
  "id": "sub_01JGF5Y8X3",
  "status": "pending",
  "receipt_token": "rct_9q2...",
  "created_at": "2026-12-27T18:04:11Z"
}
```

- `receipt_token` es aleatorio de 128 bits, se muestra una sola vez y se guarda como hash.
- Reintento con el mismo `Idempotency-Key` devuelve `200` con el alta existente (misma
  respuesta, sin `receipt_token` de nuevo) durante 24 h.
- La clave debe tener `trees:write`. Por defecto toda alta queda `pending`; solo una clave con
  `moderation:write` puede aprobar en la misma transacción (`?auto_approve=true`).
- `Idempotency-Key`, si se envía, debe ser un UUID v4 canónico en minúsculas
  (`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`); otro valor → `422
  validation_error`. La cuota diaria por clave (200 `collaborator` / 1000 `trusted`) es un
  contador duro por día UTC (`daily_counters`), no un bucket con recarga: al agotarse responde
  `429 rate_limited` con `Retry-After`/`RateLimit-Reset` hasta la próxima medianoche UTC y
  `RateLimit-Limit`/`RateLimit-Remaining`.
- Errores de `POST /submissions`: `400 invalid_json`, `401 invalid_api_key`, `403
  insufficient_scope`, `409 idempotency_conflict`, `413 payload_too_large`, `415
  unsupported_media_type`, `422 validation_error` / `out_of_coverage` / `unknown_species`, `429
  rate_limited`, `503 daily_cap_reached`.
- El formulario `/aportar/` no lleva ninguna clave incrustada: el aportante invitado pega su
  clave (se guarda solo en `sessionStorage` de la pestaña si lo decide y se envía solo en
  `Authorization: Bearer`). El canje de un enlace de invitación de un solo uso queda para una
  iteración futura.

### 5.3 Administración y moderación (Bearer con scope)

| Método y ruta | Scope | Descripción |
| :--- | :--- | :--- |
| `GET /admin/submissions?status=&limit=&cursor=` | `moderation:read` | Cola de moderación (sin PII de contacto); cursor inválido → `400 invalid_cursor` |
| `GET /admin/submissions/:id?include_contact=true` | `moderation:read` (+ `submissions:contact` si `include_contact=true`) | Detalle. Sin `include_contact=true` el contacto se omite; con `include_contact=true` se descifra, se devuelve y se registra `contact_viewed`; si falta `submissions:contact` → `403 insufficient_scope` |
| `POST /admin/submissions/:id/approve` | `moderation:write` | Aprueba; crea `additions` y evento; acepta `patch` opcional de campos |
| `POST /admin/submissions/:id/reject` | `moderation:write` | Rechaza con motivo (`incomplete`, `duplicate`, `off_topic`, `invalid`, `other`) |
| `POST /admin/submissions/:id/duplicate` | `moderation:write` | Marca duplicado de un árbol existente (`duplicate_of`) |
| `GET /admin/export?batch=<id>` | `export:read` | `batch` obligatorio. NDJSON `application/x-ndjson` (checksum `sha256` guardado desde la creación del lote): primera línea `{"type":"export_batch","batch_id":"exp_...","created_at":"...","tree_count":N}` y luego una línea `{"type":"addition","tree":{...}}` por addition del lote, en orden estable y regenerable byte a byte |
| `POST /admin/exports` | `export:write` | Abre un lote `open` con hasta `limit` additions (1–1000, por defecto 1000; body o query). Un solo lote abierto a la vez; `409 no_additions` si no hay aprobadas sin exportar y `409 export_open` si ya hay uno abierto |
| `GET /admin/exports/:id`, `POST /admin/exports/:id/abandon` | `export:read` / `export:write` | Consulta o abandona un lote abierto (libera sus additions); abandonar uno cerrado → `409 invalid_transition` |
| `POST /admin/exports/:id/complete` | `export:write` | Cuerpo `{checksum: "sha256:<64 hex>", snapshot_version}` (sin `tree_count` en el cuerpo); el `checksum` (`ExportBatch.checksum`, obligatorio y no nulo) se calcula y guarda sobre los bytes exactos del NDJSON desde la creación del lote; `complete` verifica que coincida, marca las additions con el lote y guarda `snapshot_version`. Repetirlo con los mismos valores es no-op idempotente (200); checksum distinto → `409 checksum_mismatch`; lote no abierto → `409 invalid_transition` |
| `POST /admin/maintenance/compact` | `export:write` | Compactación: borra solo registros técnicos expirados (`idempotency`, `token_buckets`, `daily_counters`) y `payload_json`/`notes` de submissions aprobadas ya exportadas tras el periodo de gracia (`grace_days`, 90 por defecto). Salvaguarda: nunca borra `contact_enc` de submissions aprobadas ni toca `additions` o eventos |
| `GET/POST /admin/keys`, `POST /admin/keys/:id/revoke` | `keys:admin` | Gestiona API keys; el secreto se entrega una sola vez al crear |
| `GET /admin/events/:submissionId` | `moderation:read` | Auditoría del alta |

Errores admin: `400 invalid_json` / `invalid_cursor`, `401 invalid_api_key`, `403
insufficient_scope`, `404 not_found`, `409 invalid_transition` / `export_open` / `no_additions`
/ `checksum_mismatch`, `422 validation_error`, `429 rate_limited`.

### 5.4 Flujo de exportación al censo publicado

1. `POST /admin/exports` con `limit` 1–1000 reserva un lote `open` (`exp_...`) con las
   additions aprobadas sin exportar (falla con `409 no_additions` si no hay o `409 export_open`
   si ya hay otro lote abierto; se puede abandonar con `POST /admin/exports/:id/abandon`).
2. `GET /admin/export?batch=<id>` devuelve el NDJSON determinista del lote: primera línea
   cabecera `{"type":"export_batch","batch_id":"exp_...","created_at":"...","tree_count":N}` y
   después una línea `{"type":"addition","tree":{...}}` por árbol; regenerarlo produce bytes
   idénticos.
3. El admin ejecuta `python scripts/merge_submissions.py --batch <archivo.ndjson>` (con
   `--check` imprime el resumen sin escribir): valida el archivo y sus DTOs, confirma que los IDs
   `AP-*` vienen del DO sin reasignarlos, escribe `public/censo/{trees,species,stats,meta}.json`
   (snapshot compacto v2 aditivo) con `source: "aporte_ciudadano"` y `submission_id`, recalcula
   especies/estadísticas/conteos/`aportes`, deriva la versión de `created_at` sin retroceder y
   regenera `public/api/v1`, el catálogo del Worker y OpenAPI. Imprime el recibo
   `{batch_id, checksum, tree_count, snapshot_version}`.
4. `npm run verify && npm run build && cf deploy --prebuilt` publica el snapshot nuevo con la
   versión indicada.
5. Tras el deploy, `POST /admin/exports/:id/complete` con
   `{checksum: "sha256:<64 hex del NDJSON exacto>", snapshot_version: "<version publicada>"}`
   marca las `additions` con `export_batch` y cierra el lote. Repetir la misma petición es
   idempotente; un checksum distinto responde `409 checksum_mismatch`.
6. Hasta el siguiente deploy, los aportes aprobados ya aparecen en `GET /api/v1/additions`
   (delta del DO) pero todavía no en el mapa estático ni en las teselas. Se puede mostrar un
   aviso en el visor o, en fase 3, hacer que el visor consulte `/api/v1/additions` (delta
   pequeño) para pintarlos en vivo.

## 6. Seguridad

### 6.1 Modelo de amenazas y controles

| Amenaza | Control |
| :--- | :--- |
| Spam o bots | Sin altas anónimas: cada alta exige API key de invitación con label, vencimiento y cuota; rate limit estricto en DO; moderación previa salvo clave de confianza |
| Vandalismo / datos falsos | Estado `pending`, revisión humana, auditoría de eventos, sin edición destructiva del censo base |
| Scraping o abuso de la API | Lecturas masivas por assets estáticos; límites de `limit`, bbox obligatorio, cursores; rate limiting en edge y en Worker; caché de respuestas |
| Fuerza bruta o fuga de API keys | Claves de 256 bits, hash con pepper, comparación en tiempo constante, expiración, revocación inmediata, rotación doble |
| Inyección SQL | Solo consultas parametrizadas (`sql.exec(sql, ...params)`); sin concatenar entrada; enums con listas blancas |
| XSS en textos de aportes | Validación de longitud, salida escaped en las vistas, `Content-Type` estricto + `nosniff`, CSP sin `unsafe-inline` en páginas nuevas |
| CSRF | Sin autenticación por cookies; Bearer en cabecera `Authorization`; altas desde el navegador solo con `Content-Type: application/json` y `Origin` permitido |
| Fuga de PII | Minimización (solo nombre/email opcionales), cifrado AES-256-GCM por campo, scope separado para descifrar, sin PII en logs ni en respuestas públicas |
| Replay / doble envío | `Idempotency-Key` único en el DO (24 h); alta ligada a `key_id` en auditoría |
| Fuerza bruta de IDs o tokens | IDs no secuenciales para altas nuevas (`sub_` ULID), token de recibo de 128 bits, hash en BD |
| Denegación de servicio / costo | Límites de tamaño (16 KB), límites por clave e IP, cupo global de 2.000 altas/día en el DO, lecturas por assets sin cupo, alertas de consumo diario |
| Dependencias / build | Sin dependencias nuevas si no hacen falta; lockfile; revisión de `npm audit` antes de desplegar |

### 6.2 Cabeceras y transporte

- TLS terminado en Cloudflare; añadir `Strict-Transport-Security: max-age=31536000` (sin
  `includeSubDomains` hasta confirmar que toda la zona lo cumple).
- API: `Cache-Control: no-store` en auth, altas y admin; `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin` (heredadas de `public/_headers`).
- CSP: `/aportar/` ya tiene una CSP estricta en `public/_headers` (`default-src 'self'; script-src
  'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none';
  base-uri 'self'; frame-ancestors 'self'`, sin scripts/estilos inline). El visor aún no tiene
  CSP porque necesita permitir `worker-src 'self' blob:` por MapLibre; revisar antes de activarla.
- CORS: lectura pública `*`; `POST /submissions` y admin sin `Access-Control-Allow-Origin: *`
  (solo mismo origen o lista explícita si se habilita un formulario en otro dominio).

### 6.3 API keys

- **Formato:** `aabq_<entorno>_<key_id>_<secreto>`; `key_id` = 8 bytes hex visibles para
  búsqueda; `secreto` = 32 bytes aleatorios en base64url. Se muestra una sola vez al crearla.
- **Almacenamiento:** solo `HMAC-SHA-256(API_KEY_PEPPER, secreto)` en `api_keys.key_hash`. El
  pepper y la clave de bootstrap viven en Workers Secrets, nunca en el repo ni en el HTML.
- **Uso:** cabecera `Authorization: Bearer ...`; prohibido en query string o cookies (evita
  fuga en logs e historial). Comparación en tiempo constante y rechazo si `revoked_at` o
  `expires_at` vencieron.
- **Scopes:** `trees:write`, `moderation:read`, `moderation:write`, `submissions:contact`,
  `export:read`, `export:write`, `keys:admin`. Cada consumidor (futuras instancias del autor,
  colaboradores invitados, integraciones) recibe su propia clave con label y vencimiento (90
  días por defecto; 1 año para integraciones estables si el dueño lo autoriza).
- **Tiers:** `collaborator` (invitado: `trees:write`, 20 altas/hora y 200/día) y `trusted`
  (dueño o institución: hasta 60/hora y 1.000/día, y opcionalmente `moderation:write` para
  `auto_approve`). Las claves de invitación se crean con `POST /admin/keys` indicando label,
  scopes, tier y `expires_at`; el secreto se entrega una sola vez.
- **Bootstrap:** un secreto `ADMIN_BOOTSTRAP_KEY` permite crear la primera clave `keys:admin`;
  se recomienda rotarlo o eliminarlo tras crear las claves nominales. Las claves se gestionan
  por API; no hay panel público.
- **Rotación y revocación:** crear clave nueva → desplegar cliente → revocar la anterior
  (`revoked_at` inmediato). `last_used_at` se actualiza como máximo una vez por hora para no
  escribir en cada petición.

### 6.4 Cifrado

| Capa | Medida |
| :--- | :--- |
| Tránsito | HTTPS obligatorio (TLS 1.2+), HSTS; sin endpoints HTTP en claro |
| Reposo (plataforma) | Cloudflare cifra el almacenamiento de Durable Objects, R2 y D1 en reposo; los Secrets de Workers se guardan cifrados y no se pueden leer después de subirlos |
| PII a nivel de aplicación | `nombre` y `email` opcionales del contacto se cifran con AES-256-GCM (IV de 96 bits aleatorio, AAD = `submission_id|v1`, clave de 256 bits en `PII_KEY_V1`) antes de guardarse en `contact_enc`; el texto plano nunca toca SQLite ni logs |
| Tokens y claves | Secretos de API y tokens de recibo se guardan solo como hash/HMAC; nunca en claro |
| IPs | No se persisten direcciones IP crudas. Si se necesita rate limit estricto por IP en el DO, se usa `HMAC-SHA-256(IP_HASH_SECRET, ip + día)` truncado, con secreto rotado diariamente |
| Rotación de clave PII | Se agrega `PII_KEY_V2` y `contact_key_id` permite convivencia; un job admin re-cifra por lotes; se retira la clave vieja cuando no quedan filas con `v1` |
| Logs | No se registran cabeceras `Authorization`, cuerpos de alta ni PII; los errores 4xx/5xx guardan código, ruta y request id |

### 6.5 Privacidad y cumplimiento

- Las páginas legales se actualizaron el 2026-12-28 (`privacidad/index.html`,
  `terminos/index.html`): altas por API key, contacto opcional cifrado, retención real,
  moderación (manual o auto-aprobación controlada con claves `trusted` + `moderation:write`),
  licencia **CC BY 4.0** de aportes aceptados y reglas de uso de la API.
- Con altas solo por API key no se usa Turnstile en v1; si en el futuro se abre un formulario
  anónimo, se añade Turnstile (gratis, verificación ilimitada) y se declara en la política.
- Retención real (sin borrado automático): los aportes y su contacto cifrado se conservan
  mientras el proyecto esté activo; rechazadas/retiradas pueden conservarse para auditoría y
  moderación. Ante una solicitud del titular, el responsable aplica un procedimiento manual de
  supresión (localizar el alta por `submission_id`/correo, eliminar o anonimizar
  `contact_enc`/`payload_json`/`notes` en el DO con constancia de auditoría, sin tocar el censo
  base publicado); ver `docs/API_OPERATIONS.md`.
- El detalle público de un árbol nuevo nunca expone `contributor`, `receipt_hash` ni notas
  internas.

## 7. Límites de tasa (rate limits) en plan Free

En Free hay tres realidades que condicionan los límites:

- Las lecturas estáticas (`/api/v1/index.json`, teselas, especies, barrios, `/censo/*`) las
  sirve el CDN sin Worker: no consumen el cupo diario de 100.000 peticiones; se pueden dejar
  abiertas y solo proteger con una regla WAF si hay abuso.
- La regla WAF de rate limiting del plan Free es **una sola regla por zona, con ventana de
  conteo de 10 s** (clave por IP y ruta). Sirve como corte de ráfagas, no como cupo diario.
- El binding `ratelimits` del Worker es aproximado por ubicación (10 o 60 s) y hay reportes
  comunitarios de que en Free acepta la configuración pero no siempre rechaza; no se usa como
  única defensa. El límite confiable es el **token bucket en el DO** (un solo objeto, estricto
  y global) para todas las escrituras y para admin.

| Operación | Actor | Límite propuesto | Capa |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/tiles/*`, `species/*`, `barrios/*`, `index.json`, `/censo/*` | Cualquiera | Sin límite de cupo (assets); regla WAF opcional por IP si hay abuso | Assets / WAF |
| `GET /api/v1/additions` | Anónimo por IP | 60 req/min | Binding aproximado |
| `POST /submissions` | API key `trees:write` (tier `collaborator`) | 20/hora y 200/día por clave | DO estricto |
| `POST /submissions` | API key `trees:write` (tier `trusted`) | 60/hora y 1.000/día por clave | DO estricto |
| `GET /submissions/:id` (estado) | API key o `receipt_token` | 120/hora por clave o token | DO estricto |
| `GET/POST /admin/*` | API key admin | 300 req/min; export 10/hora | DO estricto |
| Creación de API keys | `keys:admin` | 10/hora | DO estricto |
| **Cupo diario global de altas** | Todos | **2.000 altas/día** (circuit breaker en el DO: al llegar, `POST /submissions` responde 503 `daily_cap_reached` sin afectar estado/admin ni las lecturas estáticas) | DO estricto |
| Tamaño de cuerpo | Todos | 16 KB JSON (fase 4: 8 MB por foto) | Worker |
| `limit` en listas | Todos | máx. 500 en `/additions` | Validación |

- Respuesta `429 Too Many Requests` con `Retry-After` (segundos), `RateLimit-Limit`,
  `RateLimit-Remaining`, `RateLimit-Reset` y `problem+json` con `code: "rate_limited"`.
- Clave de bucket por IP: `HMAC-SHA-256(IP_HASH_SECRET, ip + día)` (nunca IP cruda); por clave:
  `key:<key_id>`.
- Los límites exactos se configuran como constantes y se documentan aquí y en OpenAPI.

## 8. Capacidad y presupuesto en Workers Free

Todos los límites de Free se reinician a las 00:00 UTC; el cupo mensual equivale a
`límite diario × días del mes` (2,8–3,1 M para 100.000/día).

### 8.1 Límites disponibles

| Recurso | Límite Free | Equivalente 30 días | ¿Aplica a? |
| :--- | ---: | ---: | :--- |
| Peticiones a assets estáticos | Ilimitadas | Ilimitado | landing, visor, JSON, teselas `/api/v1/*` |
| Archivos por versión del Worker | 20.000 archivos, 25 MiB c/u | — | actual ~75; con teselas ~650 |
| Peticiones al Worker | 100.000/día | 3,0 M/mes | solo `/api/*` dinámico (incluye admin, altas, health) |
| CPU por invocación del Worker | 10 ms (por petición, no cupo diario) | — | cada invocación del Worker |
| Memoria | 128 MB | — | — |
| Subrequests por invocación | 50 | — | p. ej. lectura del asset base + DO |
| Peticiones al DO | 100.000/día | 3,0 M/mes | cada RPC/HTTP al `CensusStore` |
| Duración del DO | 13.000 GB-s/día | 390.000 GB-s/mes | 128 MB fijos por objeto |
| Filas leídas del DO | 5.000.000/día | 150 M/mes | SQLite del DO |
| Filas escritas del DO | 100.000/día | 3,0 M/mes | SQLite del DO |
| Almacenamiento del DO | 5 GB en total; 1 GB por objeto | 5 GB | tablas del delta |

Turnstile no se usa en v1 (sin altas anónimas); si se habilita un formulario público más
adelante, su plan Free incluye verificación ilimitada.

### 8.2 Costo por operación (estimado)

| Operación | Peticiones Worker | Peticiones DO | Filas leídas DO | Filas escritas DO | CPU Worker |
| :--- | ---: | ---: | ---: | ---: | :--- |
| Leer tesela / especie / barrio / índice (asset) | 0 | 0 | 0 | 0 | 0 |
| `GET /health` | 1 | 0 | 0 | 0 | < 1 ms |
| `POST /submissions` (con API key) | 1 | 1 | ~6–12 (api_keys, idempotencia, bucket, duplicados) | 4–5 (submission, evento, idempotencia, bucket, cupo) | ~3–6 ms (validación + HMAC + AES-GCM) |
| `GET /submissions/:id` | 1 | 1 | 1–2 | 0 | ~1–2 ms |
| Aprobar / rechazar | 1 | 1 | 1–2 | 2–3 | ~2–4 ms |
| Listar cola admin (20 por página) | 1 | 1 | ≤ 21 | 0 | ~2–4 ms |
| `GET /additions` (hasta 100) | 1 | 1 | 1–100 | 0 | ~2–4 ms |
| Exportar lote (1.000 aprobados) | 1–3 | 1–3 | ~1.000 | 0–1 | ~3–5 ms |

El CPU de 10 ms es un techo por invocación, no un pozo diario; con estas operaciones se apunta
a ≤ 6–8 ms en el peor caso. El parseo del snapshot completo de 2,2 MB no cabe en ese techo
(estimado 20–40 ms), por eso las lecturas no pasan por el Worker.

### 8.3 Techos por recurso (cuánto aguanta el plan Free)

Con el diseño recomendado (lecturas por assets, Worker + DO solo para estado):

| Recurso | Cálculo | Techo diario | Techo ~mensual |
| :--- | :--- | ---: | ---: |
| Lecturas estáticas | CDN, sin cupo del Worker | Ilimitadas | Ilimitadas |
| Peticiones Worker = DO | 100.000 ÷ 4 req por ciclo de vida completo (alta + 2 consultas de estado + 1 moderación) | **25.000 altas/día** | ~750.000/mes |
| Filas escritas DO (ciclo completo) | 100.000 ÷ (5 al crear + 3–4 al aprobar) = 100.000 ÷ 8–9 | **11.000–12.500 altas/día** | ~330.000–375.000/mes |
| Solo altas sin moderar | 100.000 ÷ 5 filas escritas | 20.000 altas/día | ~600.000/mes |
| Filas leídas DO | 5.000.000 ÷ ~12 lecturas por ciclo | ~400.000 ciclos/día | No es cuello de botella |
| Duración DO | 13.000 GB-s/día ÷ 0,128 GB = 101.562 s/día; un DO activo 24/7 gasta 86.400 s × 0,128 = 11.059 GB-s (85% del cupo) | 101.562 s de un DO activo (= 117% de un día) | No es cuello de botella con un DO que hiberna |
| Almacenamiento DO | 1 GB por objeto (tope Free; 5 GB por cuenta) ÷ ~2–4 KB por alta con eventos | ~250.000–500.000 altas | Años de aportes ordinarios |

**Cuello de botella real: filas escritas del DO** para ciclos de vida completos
(~11.000–12.500 altas/día, ~330.000–375.000/mes). Si solo se cuentan altas sin moderación, el
techo es 20.000/día por filas escritas y 100.000/día por peticiones.

### 8.4 Consumo con las decisiones tomadas (API key + cupo de 2.000 altas/día)

Con el cupo global elegido de **2.000 altas/día** (60.000/mes) y un ciclo completo por alta
(alta + 1 consulta de estado + moderación + listados/admin), el consumo diario queda así:

| Recurso | Cálculo | Uso diario | % del cupo Free |
| :--- | :--- | ---: | ---: |
| Peticiones Worker | 2.000 altas + 2.000 moderación + 2.000 estado + ~2.000 admin/additions/health | ~8.000 | **8%** de 100.000 |
| Peticiones DO | igual que Worker (cada operación de estado toca el DO) | ~8.000 | **8%** de 100.000 |
| Filas escritas DO | (5 al crear + 3–4 al aprobar) × 2.000 | 16.000–18.000 | **16–18%** de 100.000 |
| Filas leídas DO | ~12 por ciclo × 2.000 + ~5.000 admin | ~29.000 | **0,6%** de 5.000.000 |
| Duración DO | 8.000 × 30 ms × 0,128 GB | ~31 GB-s | **0,24%** de 13.000 GB-s |
| Almacenamiento DO | 2.000 × ~3 KB | ~6 MB/día | 1 GB por objeto en ~5,5 meses al tope |

Lecturas: 0 peticiones del Worker (todo `/api/v1/*` base por assets).

El cupo de 2.000 altas/día deja un margen de ~5,5–6× frente al techo de filas escritas
(~11.000–12.500 ciclos/día) y de ~12× frente al techo de peticiones del Worker. Al ritmo
máximo sostenido, el objeto SQLite de 1 GB se llena en ~5,5 meses, así que con el export se
debe archivar/compactar (borrar contactos y `payload_json` de altas ya exportadas, o mover
el histórico a R2 free) al menos una vez al mes o cuando el almacenamiento pase del 70%.

Si se expusiera además lectura dinámica en el Worker (no elegido), cada llamada gastaría cupo
compartido: 90.000 lecturas + 10.000 llamadas de escritura consumirían ya las 100.000
peticiones/día. Caching dentro del Worker no devuelve cupo; solo los assets directos quedan
fuera del contador.

### 8.5 Guardrails para no salir de Free

- Cupo diario global de altas en el DO (`2.000`/día) y cuotas por API key; al agotarse,
  `POST /submissions` devuelve 503 `daily_cap_reached` sin afectar estado/admin ni las
  lecturas estáticas.
- Cuota por defecto `collaborator`: 20/hora y 200/día por clave; `trusted`: 60/hora y 1.000/día.
  Una clave filtrada no puede superar el cupo global ni tocar otras claves.
- Compactación mensual del DO: tras exportar, limpiar contacto y payload pesado de altas
  cerradas según retención; archivar el histórico en R2 (10 GB gratis) si crece.
- No hay gasto automático en Free: si se supera un límite diario, Cloudflare devuelve error
  (`1027` en Worker, error de DO/almacenamiento) hasta el reinicio UTC. El sitio estático sigue
  sirviéndose aunque se agote el Worker.
- Mantener el DO en un solo objeto y sin WebSockets, SSE ni I/O pendiente duradero para que
  hiberne y no consuma duración.
- Evitar cron cada minuto; si se usa Cron Trigger, una vez al día alcanza (1.440 invocaciones
  diarias de `/health` externo equivalen a 1,44% del cupo del Worker).
- Revisar semanalmente las métricas de Workers/DO (peticiones, filas escritas, duración).

## 9. Escalabilidad

| Dimensión | Hoy / v1 en Free | Si crece |
| :--- | :--- | :--- |
| Censo base | 38.519 filas; `trees.json` 2,2 MB (~346 KB gzip) y ~650 archivos estáticos | A ~1 M de árboles, pasar las teselas a PMTiles/FlatGeobuf en R2 (10 GB gratis) o migrar a plan pago; el snapshot JSON deja de ser el vehículo principal |
| Lecturas API | Assets estáticos sin cupo; `index.json` (20,1 KB raw) y teselas (máx. 186,6 KB raw / 12,1 KB gzip); el Worker no parsea teselas | Añadir teselas más finas o un Worker de lectura (plan pago) si se necesita búsqueda dinámica |
| Escrituras | Un DO `global`; techo Free ~11–12,5 mil ciclos completos/día por filas escritas | Fragmentar por geohash solo si el volumen supera el cupo diario Free; con varios DO activos vigilar la duración diaria (13.000 GB-s) |
| Export | Manual; lote idempotente; regenera snapshot + teselas | Cron diario/semanal + R2 para staging; deploy automático solo tras revisión |
| Esquema | Migraciones con `PRAGMA user_version` dentro del DO | Igual mecanismo con migraciones incrementales |
| Archivos estáticos | Tope Free: 20.000 archivos/versión y 25 MiB c/u | Con teselas de 0,0025° (~650 archivos) hay margen ~30× antes del tope |
| Clientes/agentes | API keys con scopes y cuotas por clave | Portal mínimo de claves solo si hay muchos consumidores |

## 10. Observabilidad y operación

- Workers Logs con request ID; nunca incluir PII ni tokens.
- Analytics Engine (o contadores en el DO) para: altas creadas/aprobadas/rechazadas, 429 por
  ruta, cupo diario alcanzado, latencia del DO y errores 5xx.
- Eventos de auditoría ya en `submission_events`; consulta por `GET /admin/events/:id`.
- Respaldo: export periódico del DO (Database export de Durable Objects) hacia R2 privado o
  copia local cifrada; el snapshot base vive en git.
- Alertas: picos de 429/5xx, intentos con clave inválida/revocada, claves por vencer, cupo
  diario de altas cerca del 80% (1.600/2.000) y consumo diario de Worker/DO cerca del 70%.

## 11. Plan de implementación

| Fase | Entregable | Criterios de aceptación |
| :--- | :--- | :--- |
| 0. Preparación | `worker/` con router, `CensusStore` y migración inicial; `cloudflare.config.ts` con entrypoint, DO y secrets de desarrollo; `GET /api/v1/health` | `npm run build` y `cf deploy` siguen funcionando; el sitio estático no cambia; health responde 200 |
| 1. Lectura pública estática | Script ETL que emite `api/v1/index.json`, `meta.json`, `stats.json`, `species/*`, `barrios/*`, `tiles/*`; `_headers` con caché y CORS; OpenAPI en `/api/openapi.json` | Las teselas reconstruyen exactamente los 38.519 árboles; ~650 archivos en `dist/`; ninguna lectura base invoca el Worker; CORS y gzip OK |
| 2. Altas | `POST /submissions` con API key `trees:write`, estado con `receipt_token`, `DELETE` propio; bootstrap y gestión de claves con scopes, tiers y vencimiento; validación estricta; idempotencia; rate limits y cupo diario de 2.000 en DO | Alta válida crea `pending` y evento; sin clave o con clave revocada responde 401/403; duplicado con misma Idempotency-Key no crea otra; 429 con cabeceras; 503 `daily_cap_reached` al llegar a 2.000; `GET /additions` muestra aprobados |
| 3. Moderación y export | Rutas admin, export NDJSON, `scripts/merge_submissions.py`, regeneración de teselas, compactación del DO, actualización de páginas legales (CC BY 4.0) | Un alta aprobada aparece en `/api/v1/additions`; tras export+deploy aparece en teselas, `/censo/trees.json` y el mapa; claves revocadas dejan de funcionar al instante |
| 4. Formulario y extras | Página `/aportar/` (accesible, en español) con clave de invitación en `sessionStorage` o enlace de un solo uso; aceptación CC BY 4.0; fotos opcionales en R2 (10 GB gratis); detección de duplicados contra el censo base (índice de celdas en el ETL); notificaciones por email | Formulario usable en móvil y teclado sin clave incrustada en el HTML; foto ≤ 8 MB; duplicado a ≤ 3 m marcado para revisión |

## 12. Decisiones tomadas y pendientes

**Tomadas (2026-12-27):**

1. Lectura base: solo estática (`index.json` + teselas + especies + barrios + JSON completo);
   sin buscador dinámico en el Worker en v1.
2. Altas: solo con API key/invitación (`trees:write`); sin formulario anónimo ni Turnstile en v1.
3. Contacto: nombre y email opcionales, cifrados con AES-256-GCM.
4. Licencia de aportes aceptados: CC BY 4.0 (debe quedar en los términos antes de habilitar altas).
5. Fotos: fase 4, en R2 (10 GB gratis).
6. Cupo global: 2.000 altas/día; tiers `collaborator` (20/h, 200/día) y `trusted` (60/h, 1.000/día).

**Pendientes (no bloquean fases 0–2; sí antes de habilitar altas reales):**

- ¿Quién recibe claves al inicio? Por defecto solo el dueño; invitados después de actualizar
  términos y política.
- Formulario `/aportar/`: implementado con clave pegada y guardada solo en `sessionStorage`.
  Quedan para iteraciones futuras: fotos en R2, notificaciones por email, formulario
  anónimo/Turnstile, canje de enlace de invitación de un solo uso y UI de administración.
- Retención: sin borrado automático; supresión manual a solicitud del titular (ver §6.5 y
  `docs/API_OPERATIONS.md`).
- Auto-aprobación: resuelta solo para claves `trusted` con `moderation:write` y
  `auto_approve=true`, bajo control del responsable.
- Revisión legal final y nueva actualización de `privacidad/index.html` y
  `terminos/index.html` antes de fotos en R2, notificaciones por email o formulario
  anónimo/Turnstile.

## 13. Referencias

- `docs/DATA_STORAGE.md` — comparación JSON estático / D1 / SQLite WASM.
- `docs/LEGAL_PRIVACIDAD_TERMINOS.md` — estado legal y pendientes antes de recolectar datos.
- Cloudflare: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) y
  [pricing](https://developers.cloudflare.com/workers/platform/pricing/) (Free: 100.000
  req/día, 10 ms CPU, assets ilimitados), [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
  y [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) (Free:
  100.000 req/día, 13.000 GB-s/día, 5 M filas leídas/día, 100.000 escritas/día, 5 GB),
  [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/),
  [Turnstile plans](https://developers.cloudflare.com/turnstile/plans/) (gratis, verificación
  ilimitada) y Workers Static Assets.
