# API pública de Arbolado Abierto BAQ

Base: `https://arboladoabiertobq.wsalas.com`. Formato JSON UTF-8. Los errores usan
`application/problem+json` (RFC 9457) con `code`, `detail` y `request_id`. El contrato
autoritativo (esquemas, parámetros y respuestas) es
[`public/api/openapi.json`](../public/api/openapi.json), servido en `/api/openapi.json`.

## Lecturas públicas (assets estáticos)

Las sirve el CDN sin invocar el Worker ni consumir cupo; CORS `*`. Caché de 300 s con
`stale-while-revalidate=3600` (excepto `/censo/*`, 3600 s).

| Ruta | Contenido |
| :--- | :--- |
| `GET /api/v1/index.json` | Manifiesto: versión, conteos, rejilla, celdas, especies, barrios y endpoints |
| `GET /api/v1/meta.json`, `/api/v1/stats.json` | Metadatos y estadísticas del censo |
| `GET /api/v1/species/index.json` | Catálogo de 178 especies (`name`, `slug`, `common`, `family`, `form`, `abundance`) |
| `GET /api/v1/species/{slug}.json` | Ficha de la especie y sus árboles |
| `GET /api/v1/barrios/{slug}.json` | Árboles de un barrio |
| `GET /api/v1/tiles/{celda}.json` | Árboles de una celda de 0,0025° (~270 × 550 m); 341 celdas no vacías |
| `GET /censo/trees.json`, `/censo/species.json`, `/censo/stats.json`, `/censo/meta.json` | Descarga completa del snapshot |
| `GET /api/openapi.json` | Especificación OpenAPI 3.1 |

## Endpoints dinámicos (Worker)

| Método y ruta | Auth | Descripción |
| :--- | :--- | :--- |
| `GET /api/v1/health` | pública | `{ status, version, time }` |
| `GET /api/v1/additions?since=&limit=&cursor=` | pública (60 req/min por IP) | Delta de aportes aprobados aún no exportados: `{ items, next_cursor }`; `since` ISO-8601, `limit` 1–500 (100 por defecto) |
| `POST /api/v1/submissions` | Bearer `trees:write` | Crea un aporte `pending`; `?auto_approve=true` requiere `trusted` + `moderation:write`. Devuelve `201` con `{ id, status, receipt_token, created_at }` |
| `GET /api/v1/submissions/{id}` | Bearer `trees:write` o `X-Receipt-Token` | Estado del aporte (sin contacto); `404 not_found` no enumerante |
| `DELETE /api/v1/submissions/{id}` | Bearer `trees:write` o `X-Receipt-Token` | Retira un aporte propio mientras siga `pending` → `withdrawn` |
| `GET /api/v1/admin/submissions?status=&limit=&cursor=` | `moderation:read` | Cola de moderación sin PII |
| `GET /api/v1/admin/submissions/{id}?include_contact=true` | `moderation:read` (+ `submissions:contact`) | Detalle; con `include_contact=true` descifra el contacto y audita `contact_viewed` |
| `POST /api/v1/admin/submissions/{id}/approve` | `moderation:write` | Aprueba (acepta `patch` opcional) y crea la addition |
| `POST /api/v1/admin/submissions/{id}/reject` | `moderation:write` | Rechaza con motivo `incomplete`, `duplicate`, `off_topic`, `invalid` u `other` |
| `POST /api/v1/admin/submissions/{id}/duplicate` | `moderation:write` | Marca duplicado de un árbol existente (`duplicate_of`) |
| `GET /api/v1/admin/events/{submissionId}` | `moderation:read` | Auditoría del aporte |
| `POST /api/v1/admin/exports` | `export:write` | Abre un lote `open` (máx. 1.000 additions; uno abierto a la vez) |
| `GET /api/v1/admin/export?batch=` | `export:read` | NDJSON determinista del lote (`export_batch` + líneas `addition`) |
| `GET /api/v1/admin/exports/{id}`, `POST .../abandon`, `POST .../complete` | `export:read` / `export:write` | Consulta, abandona o cierra el lote con `checksum` y `snapshot_version` |
| `POST /api/v1/admin/maintenance/compact` | `export:write` | Limpia registros técnicos vencidos y payloads de aportes exportados (`grace_days` 1–365, 90 por defecto) |
| `GET /api/v1/admin/keys`, `POST /api/v1/admin/keys`, `POST /api/v1/admin/keys/{id}/revoke` | `keys:admin` | Gestiona API keys; el secreto se entrega una sola vez al crear |

Cuerpo de `POST /api/v1/submissions`: obligatorios `lat`, `lon` (bbox `10.85..11.10` /
`-74.95..-74.70`, máx. 6 decimales), `species` (nombre del catálogo o `Sin identificar`), `form`
(`Tree`, `Palm`, `Shrub`, `Grass`) y `license_consent: true`; opcionales `common_name`, `family`,
`height_m`, `dbh_cm`, `trunk_count`, `estado`, `riesgo`, `empl`, `barrio`, `observed_at`,
`observation_source`, `notes` y `contributor: { name?, email?, privacy_consent? }`. Códigos
relevantes: `400 invalid_json`/`invalid_cursor`, `401 invalid_api_key`, `403 insufficient_scope`,
`404 not_found`, `409 invalid_transition`/`idempotency_conflict`/`export_open`/`no_additions`/
`checksum_mismatch`, `413 payload_too_large`, `415 unsupported_media_type`, `422 validation_error`/
`out_of_coverage`/`unknown_species`, `429 rate_limited`, `503 daily_cap_reached`.

## Autenticación

- **API keys:** `aabq_<entorno>_<key_id>_<secreto>` (secreto de 32 bytes en base64url); se muestra
  una sola vez y se guarda como `HMAC-SHA-256(API_KEY_PEPPER, secreto)`. Se envían solo en
  `Authorization: Bearer ...` (nunca en URL ni cookies).
- **Scopes:** `trees:write`, `moderation:read`, `moderation:write`, `submissions:contact`,
  `export:read`, `export:write`, `keys:admin`.
- **Tiers:** `collaborator` (solo `trees:write`; 20 altas/hora y 200/día) y `trusted` (hasta 60/h
  y 1.000/día; puede combinar scopes como `moderation:write`).
- **Bootstrap:** `ADMIN_BOOTSTRAP_KEY` solo permite crear la primera clave `keys:admin` mientras
  `api_keys` esté vacía; después responde `403 bootstrap_disabled`. Procedimiento en
  [`API_OPERATIONS.md`](API_OPERATIONS.md).
- **Token de recibo:** 128 bits aleatorios, se muestra una vez y se guarda como hash; se envía
  solo en la cabecera `X-Receipt-Token`. Da acceso a consultar o retirar un aporte `pending`.

## Idempotencia

`POST /api/v1/submissions` acepta `Idempotency-Key` (UUID v4 canónico en minúsculas). El mismo
UUID con el mismo cuerpo dentro de 24 h devuelve `200` con el aporte existente (sin `receipt_token`
de nuevo); con otro cuerpo responde `409 idempotency_conflict`; un UUID inválido → `422
validation_error`.

## Límites

| Operación | Actor | Límite |
| :--- | :--- | :--- |
| Lecturas estáticas y HTML | Cualquiera | Sin cupo del Worker (assets CDN) |
| `GET /api/v1/additions` | Anónimo por IP | 60/min |
| `POST /api/v1/submissions` | `collaborator` / `trusted` | 20/h y 200/día · 60/h y 1.000/día por clave |
| `GET /api/v1/submissions/{id}` | Clave o token de recibo | 120/h |
| Admin (`/admin/*`) | Clave con scope | 300/min; exportación 10/h; creación de claves 10/h |
| Cupo diario global de altas | Todos | 2.000/día UTC (`503 daily_cap_reached`) |
| Cuerpo JSON | Todos | 16 KB; `limit` máximo 500 en `/additions` |

Los `429` incluyen `Retry-After`, `RateLimit-Limit`, `RateLimit-Remaining` y `RateLimit-Reset`.
Los contadores diarios son duros por día UTC.

Plan Free: 100.000 peticiones/día al Worker (10 ms de CPU por invocación) y 100.000 al DO,
5 M filas leídas/día, 100.000 filas escritas/día, 5 GB de almacenamiento (1 GB por objeto) y
13.000 GB-s/día de duración. Como las lecturas van por assets, el cuello de botella son las
filas escritas del DO (~11.000–12.500 ciclos completos/día), por encima del cupo de 2.000 altas.

## Modelo de datos

- **Snapshot base** en `public/censo/`: `trees.json` columnar compacto (v1 con diccionarios y
  arreglos; v2 añade arreglos aditivos `cn`, `family`, `form`, `origin`, `source`,
  `submission_id`), `species.json`, `stats.json` y `meta.json`. IDs `BAQ-…` (Barrio Abajo 2023) y
  `BV-…` (Barranquilla Verde 2026).
- **Aportes ciudadanos:** cada aprobación crea una addition en el DO; al exportarla al snapshot
  recibe un ID `AP-<AAAAMMDD>-<6>` y `source: "aporte_ciudadano"`. El delta aprobado aún no
  exportado se consulta en `/api/v1/additions`.
- **Durable Object:** guarda `submissions`, `additions`, `api_keys`, `exports`, eventos de
  auditoría, idempotencia, contadores y secuencias. No hay D1 ni escritura de archivos en
  runtime: el snapshot JSON se regenera en local tras el export y se despliega con assets.
- **Arquitectura:** lecturas base por assets estáticos (sin Worker), estado en un único DO SQLite;
  Hono se evaluó como router futuro pero no está adoptado (el Worker usa un router nativo).

## Seguridad y privacidad

- Claves y tokens se almacenan solo como hash/HMAC y se comparan en tiempo constante; las IPs no
  se persisten en claro (hash diario con `IP_HASH_SECRET`).
- El contacto opcional (`name`, `email`) se cifra con AES-256-GCM (AAD `submission_id|v1`, clave
  `PII_KEY_V1`) y nunca aparece en respuestas públicas, logs ni eventos; descifrarlo exige
  `submissions:contact` y queda auditado.
- No hay cuentas ni altas anónimas; retención y supresión manual se describen en
  [`LEGAL_PRIVACIDAD_TERMINOS.md`](LEGAL_PRIVACIDAD_TERMINOS.md) y el procedimiento operativo en
  [`API_OPERATIONS.md`](API_OPERATIONS.md).
