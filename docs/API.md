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
| `POST /api/v1/session` | pública (20/h por IP) | Inicia sesión de panel con `{ api_key }` de una clave admin o reviewer; devuelve `{ role, key_id, label, scopes, expires_at }` y cookie `aabq_session` |
| `GET /api/v1/session` | cookie `aabq_session` | Devuelve la sesión actual (`role` `admin`/`reviewer`, `key_id`, `label`, `scopes`, `expires_at`); ausente/inválida/expirada → `401 invalid_session` |
| `DELETE /api/v1/session` | cookie + `X-Requested-With: aabq-panel` | Cierra la sesión, borra la cookie (`Max-Age=0`) y responde `204` |
| `POST /api/v1/invitations/exchange` | pública (sin auth; 10/h por IP) | Canjea una invitación de un solo uso (`{ token }`, 43 chars base64url) por una API key: `collaborator` (`trees:write`) o `reviewer` (`trusted`, `moderation:read` + `moderation:write`); devuelve `api_key` una sola vez. Inválida, usada, revocada o expirada → mismo `404 not_found` |
| `POST /api/v1/submissions` | Bearer `trees:write` | Crea un aporte `pending`; `?auto_approve=true` requiere `trusted` + `moderation:write`. Devuelve `201` con `{ id, status, receipt_token, created_at }` |
| `GET /api/v1/submissions/{id}` | Bearer `trees:write` o `X-Receipt-Token` | Estado del aporte (sin contacto); `404 not_found` no enumerante |
| `DELETE /api/v1/submissions/{id}` | Bearer `trees:write` o `X-Receipt-Token` | Retira un aporte propio mientras siga `pending` → `withdrawn` |
| `GET /api/v1/admin/submissions?status=&limit=&cursor=` | `moderation:read` | Cola de moderación sin PII |
| `GET /api/v1/admin/submissions/{id}?include_contact=true` | `moderation:read` (+ `submissions:contact`) | Detalle; con `include_contact=true` descifra el contacto y audita `contact_viewed` |
| `POST /api/v1/admin/submissions/{id}/approve` | `moderation:write` | Aprueba (acepta `patch` opcional) y crea la addition |
| `POST /api/v1/admin/submissions/{id}/reject` | `moderation:write` | Rechaza con motivo `incomplete`, `duplicate`, `off_topic`, `invalid` u `other` |
| `POST /api/v1/admin/submissions/{id}/duplicate` | `moderation:write` | Marca duplicado de un árbol existente (`duplicate_of`) |
| `GET /api/v1/admin/events/{submissionId}` | `moderation:read` | Auditoría del aporte |
| `GET /api/v1/admin/overview` | `keys:admin` | Contadores del panel: submissions por estado, additions, claves, invitaciones, exportaciones y cupo diario (`submissions_used`, límite 2.000) |
| `GET /api/v1/admin/exports?limit=&cursor=` | `export:read` | Lista lotes de exportación (metadatos, más recientes primero; 20 por defecto, máx. 100, cursor keyset `(created_at, id)`) |
| `POST /api/v1/admin/exports` | `export:write` | Abre un lote `open` (máx. 1.000 additions; uno abierto a la vez) |
| `GET /api/v1/admin/export?batch=` | `export:read` | NDJSON determinista del lote (`export_batch` + líneas `addition`) |
| `GET /api/v1/admin/exports/{id}`, `POST .../abandon`, `POST .../complete` | `export:read` / `export:write` | Consulta, abandona o cierra el lote con `checksum` y `snapshot_version` |
| `POST /api/v1/admin/maintenance/compact` | `export:write` | Limpia registros técnicos vencidos, sesiones expiradas y payloads de aportes exportados (`grace_days` 1–365, 90 por defecto) |
| `GET /api/v1/admin/invitations?limit=&cursor=` | `keys:admin` | Lista invitaciones (metadatos sin token ni hash; 50 por defecto, máx. 100, cursor keyset `(created_at, id)`; incluye `role`) |
| `POST /api/v1/admin/invitations` | `keys:admin` | Crea una invitación de un solo uso (`{ label, role?, expires_in_days?, key_valid_days? }`; `role` `collaborator` por defecto o `reviewer`; 7 y 90 días por defecto); devuelve `token` y `url` (`…/aportar/#invitacion=<token>` o `…/login/#invitacion=<token>`) una sola vez |
| `POST /api/v1/admin/invitations/{id}/revoke` | `keys:admin` | Revoca una invitación no usada (idempotente); si ya se usó → `409 invalid_transition` |
| `GET /api/v1/admin/keys`, `POST /api/v1/admin/keys`, `POST /api/v1/admin/keys/{id}/revoke` | `keys:admin` | Gestiona API keys; el secreto se entrega una sola vez al crear; revocar una clave borra sus sesiones |

Cuerpo de `POST /api/v1/submissions`: obligatorios `lat`, `lon` (bbox `10.85..11.10` /
`-74.95..-74.70`, máx. 6 decimales), `species` (nombre del catálogo o `Sin identificar`), `form`
(`Tree`, `Palm`, `Shrub`, `Grass`) y `license_consent: true`; opcionales `common_name`, `family`,
`height_m`, `dbh_cm`, `trunk_count`, `estado`, `riesgo`, `empl`, `barrio`, `observed_at`,
`observation_source`, `notes` y `contributor: { name?, email?, privacy_consent? }`. Códigos
relevantes: `400 invalid_json`/`invalid_cursor`, `401 invalid_api_key`/`invalid_session`, `403
insufficient_scope`/`csrf_failed`, `404 not_found`, `409 invalid_transition`/`idempotency_conflict`/
`export_open`/`no_additions`/`checksum_mismatch`, `413 payload_too_large`, `415
unsupported_media_type`, `422 validation_error`/`out_of_coverage`/`unknown_species`, `429
rate_limited`, `503 daily_cap_reached`.

## Invitaciones de un solo uso

1. Un admin con `keys:admin` crea una invitación con `POST /api/v1/admin/invitations`
   (`label` 1..80; `role` `collaborator` por defecto o `reviewer`; `expires_in_days` 1..30, 7 por
   defecto; `key_valid_days` 1..365, 90 por defecto) y comparte el enlace o el código por un canal
   privado. El token (32 bytes base64url, 43 caracteres) se guarda solo como SHA-256 y se muestra
   una vez. `role: "collaborator"` usa `…/aportar/#invitacion=<token>`; `role: "reviewer"` usa
   `…/login/#invitacion=<token>`.
2. El colaborador abre el enlace en `/aportar/` o pega el código en «Tengo un código de
   invitación». El formulario canjea el token con `POST /api/v1/invitations/exchange` (sin
   `Authorization`), elimina el fragmento de la URL y guarda la clave resultante en
   `sessionStorage` de la pestaña. La revisora abre `…/login/#invitacion=<token>` o pega el
   código en «Tengo un código de invitación» en `/login/`: el diálogo canjea el token, muestra la
   clave de inmediato para revelarla o copiarla y luego crea la sesión con
   `POST /api/v1/session { api_key }`; si la sesión falla, la clave sigue disponible con
   «Reintentar sesión» sobre la misma clave (no hace falta otra invitación) y al cerrar con éxito
   redirige a `/review/`. La clave emitida para `collaborator` es `tier: "collaborator"` con
   `scopes: ["trees:write"]`; la de `reviewer` es `tier: "trusted"` con
   `scopes: ["moderation:read", "moderation:write"]` (no puede enviar aportes). Ambas usan la
   etiqueta de la invitación y vencen a los `key_valid_days`.
3. La invitación queda usada y no puede volver a canjearse (revocarla antes devuelve 404 al
   canjear; revocarla después de usada → `409 invalid_transition`).
4. El canje es público pero con CORS limitado a mismo origen/allowlist (sin `*`) y rate limit de
   10/hora por IP. Los errores de token no enumeran: inválido, usado, revocado o expirado
   responden el mismo `404 not_found`.

## Roles, sesiones y panel

- **Roles derivados de scopes:** `admin` si la clave incluye `keys:admin` (accede a `/admin` y
  `/review`); `reviewer` si incluye `moderation:read` o `moderation:write` (solo `/review`);
  cualquier otra clave (`collaborator` con `trees:write`) no tiene acceso a paneles (login → `403
  insufficient_scope`, «Esta clave no tiene acceso a los paneles.»).
- **`POST /api/v1/session`:** cuerpo estricto `{ api_key }`; rate limit 20/hora por IP
  (`session:ip:<hash>:hour`); crea una sesión de 12 h y responde `201 { role, key_id, label,
  scopes, expires_at }` con `Set-Cookie: aabq_session=<token>; Path=/; HttpOnly; SameSite=Strict;
  Max-Age=43200` y `Secure` salvo en `localhost`/`127.0.0.1`. El token (32 bytes base64url) se
  guarda solo como SHA-256; `last_seen_at` se actualiza como máximo cada hora.
- **`GET /api/v1/session`:** con cookie válida devuelve la sesión; sin cookie, inválida o expirada
  → `401 invalid_session`. Si la clave subyacente fue revocada o expiró, la sesión se borra y
  responde `401 invalid_session`.
- **`DELETE /api/v1/session`:** con cookie borra la sesión, responde `204` y limpia la cookie
  (`Max-Age=0`); requiere `X-Requested-With: aabq-panel` (CSRF).
- **Barras finales:** las rutas `/api/*` se normalizan en el Worker (y en el router del DO)
  quitando barras finales (`/api/v1/session/` → `/api/v1/session`, `/api/v1/admin/keys/` →
  `/api/v1/admin/keys`); la comprobación CSRF usa la misma ruta normalizada, así que las
  variantes con barra final no saltan el CSRF.
- **Cookie en `/api/v1/admin/*`:** estas rutas aceptan `Authorization: Bearer` **o** la cookie
  `aabq_session` (esquema `cookieAuth` en OpenAPI). Sin `Authorization`, con cookie en métodos no
  seguros (POST/PUT/PATCH/DELETE) se exige `X-Requested-With: aabq-panel`; si falta →
  `403 csrf_failed` (el Worker no llama al DO). Las lecturas GET no requieren esa cabecera. Sin
  credenciales → `401 invalid_api_key` (+ `WWW-Authenticate: Bearer`); cookie inválida/expirada →
  `401 invalid_session`. Los scopes de la clave siguen aplicando: un reviewer puede moderar pero
  recibe `403 insufficient_scope` en claves, invitaciones, exportaciones, overview, compactación y
  demás rutas `keys:admin`/`export:*`.
- **Rutas de panel (Worker):** `/review`, `/review/`, `/review/index.html` y cualquier
  `/review/*` requieren cookie válida de reviewer o admin; sin sesión válida redirigen `302` a
  `/login/?next=%2Freview%2F` (limpiando la cookie inválida) y con rol no autorizado van a login.
  `/admin`, `/admin/`, `/admin/index.html` y `/admin/*` exigen rol `admin`: sin sesión válida
  redirigen `302` a `/login/?next=<ruta codificada>` (limpiando la cookie inválida) y un reviewer
  redirige a `/review/`. Las respuestas de panel/login llevan `Cache-Control: no-store` y
  `X-Robots-Tag: noindex, nofollow`. `/login*` es público sin sesión: el canje de invitaciones
  `#invitacion=<token>` o por código ocurre en el diálogo de `/login/`, y si ya hay sesión o tras
  canjear redirige por rol (o al `next` permitido).
- **Límites de cookie:** la cookie `aabq_session` no se acepta en lecturas públicas ni en
  `/submissions` (solo `/api/v1/admin/*`, `/api/v1/session` y el gating de páginas de panel).

## Autenticación

- **API keys:** `aabq_<entorno>_<key_id>_<secreto>` (secreto de 32 bytes en base64url); se muestra
  una sola vez y se guarda como `HMAC-SHA-256(API_KEY_PEPPER, secreto)`. Se envían solo en
  `Authorization: Bearer ...` (nunca en URL ni cookies).
- **Scopes:** `trees:write`, `moderation:read`, `moderation:write`, `submissions:contact`,
  `export:read`, `export:write`, `keys:admin`.
- **Tiers:** `collaborator` (solo `trees:write`; 20 altas/hora y 200/día) y `trusted` (hasta 60/h
  y 1.000/día; puede combinar scopes como `moderation:write`).
- **Sesión de panel (`cookieAuth`):** cookie `aabq_session` emitida por `POST /api/v1/session` y
  aceptada solo en `/api/v1/admin/*` (como alternativa a Bearer) y en `/api/v1/session`; ver
  «Roles, sesiones y panel».
- **Bootstrap:** si el binding `ADMIN_BOOTSTRAP_KEY` existe (entorno nuevo), solo permite crear
  la primera clave `keys:admin` mientras `api_keys` esté vacía; después responde
  `403 bootstrap_disabled`. En prod/dev el binding está retirado y responde `401 invalid_api_key`.
  Procedimiento en [`API_OPERATIONS.md`](API_OPERATIONS.md).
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
| `POST /api/v1/session` | Anónimo por IP | 20/h |
| `POST /api/v1/invitations/exchange` | Anónimo por IP | 10/h |
| `POST /api/v1/submissions` | `collaborator` / `trusted` | 20/h y 200/día · 60/h y 1.000/día por clave |
| `GET /api/v1/submissions/{id}` | Clave o token de recibo | 120/h |
| Admin (`/admin/*`) | Clave con scope (Bearer o cookie) | 300/min; exportación 10/h; creación de claves 10/h; invitaciones (`/admin/invitations*`) 20/h por clave |
| Cupo diario global de altas | Todos | 2.000/día UTC (`503 daily_cap_reached`) |
| Cuerpo JSON | Todos | 16 KB; `limit` máximo 500 en `/additions`, 100 en `/admin/exports` |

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
- **Durable Object:** guarda `submissions`, `additions`, `api_keys`, `invitations` (con `role`),
  `sessions` (solo hash del token, rol y `last_seen_at`), `exports`, eventos de auditoría,
  idempotencia, contadores y secuencias. No hay D1 ni escritura de archivos en runtime: el
  snapshot JSON se regenera en local tras el export y se despliega con assets.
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
