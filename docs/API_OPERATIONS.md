# Operación de la API (runbook)

Guía para operar la API de `arboladoabiertobq.wsalas.com`: claves, moderación, exportación y
mantenimiento. La referencia de endpoints y límites está en [`API.md`](API.md); el contrato
autoritativo es [`public/api/openapi.json`](../public/api/openapi.json).

## Desarrollo local

```bash
cp .dev.vars.example .dev.vars   # completar 4 secretos de desarrollo
pnpm dev                         # cf dev → Vite/Worker/DO en http://127.0.0.1:5173
pnpm verify                      # typecheck + vitest + python + data:api:check + build
pnpm data:api                    # regenerar public/api/v1, openapi y catálogo del Worker
```

- `.dev.vars`, `.dev.vars.dev` y `.dev.vars.prod` están en `.gitignore`; nunca subir secretos
  reales al repo.
- `cf dev` corre el Worker y el Durable Object `CensusStore` en workerd local usando `.dev.vars`
  (modo `development`/no-prod, instancia `dev`; los tests usan `global`).
- `cf dev --mode dev` lee `.dev.vars.dev` si existe; para el Worker desplegado en dev se usa
  `.dev.vars.dev` y para producción `.dev.vars.prod`.
- `vite preview` ejecuta el Build Output (`.cloudflare/output/v1/`) en workerd local.

## Secretos por entorno (prod y dev)

Tres secretos activos (declarados en `cloudflare.config.ts`): `API_KEY_PEPPER`, `PII_KEY_V1` e
`IP_HASH_SECRET`. Cada entorno tiene su propio Worker, namespace DO (`CENSUS_INSTANCE`
`prod`/`dev`), secretos y clave admin independientes; no reutilices valores entre entornos.
`ADMIN_BOOTSTRAP_KEY` se retiró de ambos Workers y del binding tras crear la primera clave admin;
mientras no exista el binding, el endpoint de bootstrap responde `401 invalid_api_key` (no 500).

| Entorno | Archivo de secretos | Worker | Deploy |
| :--- | :--- | :--- | :--- |
| Local | `.dev.vars` | workerd local | `pnpm dev` |
| Desarrollo | `.dev.vars.dev` | `arbolado-abierto-baq-dev` | `cf deploy --mode dev --secrets-file .dev.vars.dev` |
| Producción | `.dev.vars.prod` | `arbolado-abierto-baq` | `cf deploy --secrets-file .dev.vars.prod` |

```bash
# Opción A: subirlos con el deploy (solo se suben las claves declaradas en el archivo)
cf deploy --mode dev --secrets-file .dev.vars.dev
cf deploy --secrets-file .dev.vars.prod
# Opción B: instalarlos en el Worker correspondiente
cf workers secrets update PII_KEY_V1 --text "<valor>" --worker arbolado-abierto-baq-dev
cf workers secrets update PII_KEY_V1 --text "<valor>" --worker arbolado-abierto-baq
# repetir para API_KEY_PEPPER e IP_HASH_SECRET
```

- `PII_KEY_V1`: base64url de exactamente 32 bytes aleatorios
  (`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`).
  No se puede rotar dentro de un entorno que ya tenga contactos cifrados: rotarla exige
  re-cifrar esos datos o reiniciar/limpiar ese entorno.
- `ADMIN_BOOTSTRAP_KEY` (retirado): solo se usa una vez, en un entorno nuevo, para crear la
  primera clave admin mientras `api_keys` esté vacía. Después se elimina el secreto del Worker y
  el binding de `cloudflare.config.ts`; un entorno nuevo debe volver a declarar
  `ADMIN_BOOTSTRAP_KEY: bindings.secret()` y añadir el valor a su archivo de secretos.

## Bootstrap de la primera clave admin (entornos nuevos)

Mientras `api_keys` esté vacía y el binding `ADMIN_BOOTSTRAP_KEY` exista, `POST /api/v1/admin/keys`
acepta ese bearer y exige `tier: "trusted"` con scope `keys:admin`. Después responde
`403 bootstrap_disabled`. Con el binding retirado (prod y dev actuales) cualquier intento de
bootstrap responde `401 invalid_api_key`. Para un entorno nuevo: declarar el binding en
`cloudflare.config.ts`, añadir `ADMIN_BOOTSTRAP_KEY` a su archivo de secretos, desplegar, ejecutar
el script de abajo y luego retirar el secreto y el binding.

### Recomendado: script local

```bash
node scripts/create_admin_key.mjs --env dev    # lee .dev.vars.dev → .secrets/admin-key-dev.env
node scripts/create_admin_key.mjs --env prod   # lee .dev.vars.prod → .secrets/admin-key.env
# guarda la clave en el archivo del entorno (ignorado por git) y la muestra una vez
```

- `--env <prod|dev>` (por defecto `prod`) elige preset de `--base-url` (`…wsalas.com` /
  `https://arbolado-abierto-baq-dev.wsalas.workers.dev`), `--env-file` (`.dev.vars.prod` /
  `.dev.vars.dev`) y `--out` (`.secrets/admin-key.env` / `.secrets/admin-key-dev.env`). Los flags
  explícitos `--base-url`, `--env-file` y `--out` sobrescriben el preset.
- Lee `ADMIN_BOOTSTRAP_KEY` del entorno si existe; si no, del `--env-file` del entorno elegido
  (solo aplica a un entorno nuevo que aún tenga el secreto/binding). Nunca imprime ni guarda el
  bootstrap.
- Opciones: `--dry-run` (valida y muestra la petición sanitizada sin red), `--no-save` (no
  escribe archivo), `--label <str>` (por defecto `admin-AAAA-MM-DD` en UTC), `--expires-days <n>`
  (1..3650, por defecto 365), `--no-expiry` (`expires_at: null`), `--env <prod|dev>`,
  `--env-file <path>`, `--base-url <url>`, `--out <path>` y `--help`.
- La clave se muestra una sola vez; el archivo guardado contiene `AABQ_ADMIN_KEY=<clave>` con
  permisos `600` en POSIX y una línea de comentario con `key_id`, `created_at` y `expires_at`.
  `.secrets/` está en `.gitignore`: no subas ese archivo ni publiques la clave.
- Si ya existe una clave en ese entorno, el script termina con código 2 (`403 bootstrap_disabled`);
  crea más claves con una clave admin existente.
- Tras crear la primera clave, rota o elimina `ADMIN_BOOTSTRAP_KEY` del Worker correspondiente
  (`cf workers secrets delete ADMIN_BOOTSTRAP_KEY --worker <worker>`) y quita el binding de
  `cloudflare.config.ts` antes del siguiente deploy. Mantenlo fuera del repo.

### Alternativa manual (curl)

```bash
# Producción:
curl -sS -X POST https://arboladoabiertobq.wsalas.com/api/v1/admin/keys \
  -H "Authorization: Bearer $ADMIN_BOOTSTRAP_KEY" \
  -H "Content-Type: application/json" \
  -d '{"label":"admin-wsalas","tier":"trusted","scopes":["keys:admin","trees:write","moderation:read","moderation:write","submissions:contact","export:read","export:write"]}'
# Desarrollo: misma petición contra https://arbolado-abierto-baq-dev.wsalas.workers.dev
```

Guardar el `api_key` devuelto (solo se muestra una vez) y usarlo como `Authorization: Bearer`.

## Crear claves de invitación y moderación

```bash
# Colaborador: solo trees:write, 20/h y 200/día
curl -sS -X POST https://arboladoabiertobq.wsalas.com/api/v1/admin/keys \
  -H "Authorization: Bearer $ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{"label":"colaborador-ana","tier":"collaborator","scopes":["trees:write"]}'

# Confianza (auto-aprobación y moderación): trusted, 60/h y 1000/día
curl -sS -X POST https://arboladoabiertobq.wsalas.com/api/v1/admin/keys \
  -H "Authorization: Bearer $ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{"label":"moderador","tier":"trusted","scopes":["trees:write","moderation:read","moderation:write","export:read","export:write"]}'

curl -sS -X POST https://arboladoabiertobq.wsalas.com/api/v1/admin/keys/<key_id>/revoke \
  -H "Authorization: Bearer $ADMIN_KEY"
```

## Invitaciones de un solo uso

Una invitación es un enlace o código que se canjea una sola vez. El rol por defecto es
`collaborator` (clave `collaborator` con `trees:write`, enlace `…/aportar/#invitacion=<token>`);
con `--role reviewer` emite una clave `trusted` con `moderation:read` y `moderation:write`
(enlace `…/login/#invitacion=<token>`; el canje abre el diálogo en `/login/`). Caduca a los `expires_in_days` (7 por defecto, 1..30) y
la clave emitida dura `key_valid_days` (90 por defecto, 1..365). El token se guarda solo como
hash y se muestra una vez.

### Script local

```bash
node scripts/create_invitation.mjs --label "Equipo norte"
# prod por defecto: base https://arboladoabiertobq.wsalas.com y .secrets/admin-key.env

node scripts/create_invitation.mjs --label "Revisora" --role reviewer
# enlace https://arboladoabiertobq.wsalas.com/login/#invitacion=<token>; clave trusted moderation:read/write

node scripts/create_invitation.mjs --env dev --label "Prueba dev"
# base https://arbolado-abierto-baq-dev.wsalas.workers.dev y .secrets/admin-key-dev.env
```

- `--env <prod|dev>` (por defecto `prod`) elige preset de `--base-url` y `--env-file`; los flags
  explícitos `--base-url`/`--env-file` sobrescriben el preset.
- Lee `AABQ_ADMIN_KEY` del entorno o del `--env-file` del entorno elegido (`.secrets/admin-key.env`
  para prod, `.secrets/admin-key-dev.env` para dev; generados por `scripts/create_admin_key.mjs
  --env prod|dev`). Nunca imprime la clave admin.
- Opciones: `--label <texto>` (obligatoria), `--role collaborator|reviewer` (por defecto
  `collaborator`), `--env <prod|dev>`, `--expires-days <1..30>` (7), `--key-days <1..365>` (90),
  `--base-url <url>`, `--env-file <path>`, `--json` (solo la respuesta JSON), `--dry-run` (sin
  red) y `--help`.
- Errores claros para 401 (clave admin inválida), 403 (sin `keys:admin`), 422 (validación),
  429 (límite de 20/h por clave) y fallos de red.
- Para enviar el enlace, cópialo del resultado (o `--json`) y mándalo por correo privado al
  aportante. No lo publiques en páginas ni en canales abiertos; si se filtra, revócalo antes de
  que se use. La página `/aportar/` publica `william@wsalas.com` como canal para solicitar
  invitaciones.

### curl (alternativa manual)

```bash
API=https://arboladoabiertobq.wsalas.com/api/v1
# Crear invitación de colaborador (7 días, clave 90 días por defecto)
curl -sS -X POST "$API/admin/invitations" \
  -H "Authorization: Bearer $ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{"label":"Equipo norte","expires_in_days":7,"key_valid_days":90}'
# → {"id":"inv_...","role":"collaborator","token":"...","url":"https://arboladoabiertobq.wsalas.com/aportar/#invitacion=...",...}

# Invitación de reviewer (clave trusted con moderation:read/moderation:write)
curl -sS -X POST "$API/admin/invitations" \
  -H "Authorization: Bearer $ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{"label":"Revisora","role":"reviewer"}'
# → {"role":"reviewer","url":"https://arboladoabiertobq.wsalas.com/login/#invitacion=...",...}

# Listar (sin token ni hash)
curl -sS "$API/admin/invitations?limit=50" -H "Authorization: Bearer $ADMIN_KEY"

# Revocar una invitación no usada (idempotente; usada → 409 invalid_transition)
curl -sS -X POST "$API/admin/invitations/$INVITATION_ID/revoke" \
  -H "Authorization: Bearer $ADMIN_KEY"
```

## Formulario `/aportar/`

1. Genera una invitación con el script o crea una clave (`tier: "collaborator"` o `"trusted"`,
   scope `trees:write`) y entrégala por un canal privado. No incrustes claves en páginas ni las
   compartas. Quien no tenga clave puede pedirla en `william@wsalas.com`.
2. El aportante abre el enlace de invitación (se canjea solo en `/aportar/#invitacion=<token>`) o
   pega el código en **Tengo un código de invitación**. La clave queda guardada en
   `sessionStorage` de la pestaña (también se puede pegar en el campo **Clave** y pulsar
   **Guardar en esta pestaña**; **Olvidar clave** la borra).
3. Completa ubicación (lat/lon dentro de 10.85..11.10 / -74.95..-74.70, máx. 6 decimales),
   especie (combobox del catálogo o «Sin identificar»), forma de vida, medidas opcionales, barrio,
   notas y, si quiere, contacto opcional + consentimiento. Debe marcar la licencia CC BY 4.0.
4. Al escribir coordenadas válidas aparece un aviso no bloqueante de posible duplicado si hay
   árboles del censo a ≤ 3 m (consulta las 3×3 teselas vecinas); un moderador lo revisará.
5. Al enviar, el formulario hace `POST /api/v1/submissions` con `Authorization: Bearer`,
   `Content-Type: application/json` e `Idempotency-Key` (UUID v4). Muestra el recibo con `id`,
   `status`, `created_at` y `receipt_token` (se muestra una sola vez).
6. Con **Consultar estado** (ID + token de recibo, enviado en `X-Receipt-Token`, nunca en la URL)
   el aportante ve estado, especie, fechas y notas de revisión.

El canje de invitaciones de un solo uso está implementado en esta versión: el admin crea la
invitación (`POST /api/v1/admin/invitations` o `scripts/create_invitation.mjs`), comparte el
enlace y `/aportar/` lo canjea (colaboradores) en un diálogo modal mediante
`POST /api/v1/invitations/exchange` y `#invitacion=<token>`; las invitaciones de revisor se
canjean en el diálogo de `/login/#invitacion=<token>` (ambos aceptan también el código en «Tengo
un código de invitación»). Quedan fuera de esta versión: fotos/R2, notificaciones por email y
formulario anónimo/Turnstile. Los paneles `/review/` y `/admin/` están disponibles en esta
versión (ver la sección siguiente).

## Paneles `/review/` y `/admin/` (sesión y roles)

- **Roles:** `admin` (clave con `keys:admin`; accede a `/admin` y `/review`) y `reviewer`
  (clave con `moderation:read`/`moderation:write`, p. ej. canjeando una invitación `--role
  reviewer`; solo `/review`). Las claves `collaborator` (`trees:write`) no tienen acceso a
  paneles (`POST /api/v1/session` → `403 insufficient_scope`).
- **Login:** `POST /api/v1/session` con `{ "api_key": "aabq_..." }` (rate limit 20/h por IP)
  devuelve `{ role, key_id, label, scopes, expires_at }` y establece la cookie
  `aabq_session=<token>; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200` (+ `Secure` fuera de
  localhost/127.0.0.1). La sesión dura 12 h; el token se guarda solo como SHA-256.
- **Uso de la cookie:** `GET /api/v1/session` consulta la sesión; `DELETE /api/v1/session` la
  cierra y borra la cookie. Las rutas `/api/v1/admin/*` aceptan `Authorization: Bearer` o la
  cookie; con cookie, toda mutación (POST/PUT/PATCH/DELETE) y `DELETE /api/v1/session` exigen
  `X-Requested-With: aabq-panel` (si falta → `403 csrf_failed`). Las rutas `/api/*` normalizan
  barras finales antes de rutear y comprobar CSRF (`/api/v1/session/` → `/api/v1/session`,
  `/api/v1/admin/keys/` → `/api/v1/admin/keys`). Revocar la clave invalida sus sesiones; las
  sesiones vencidas se borran al comprobarlas o con la compactación.
- **Páginas:** `/login/`, `/review/` y `/admin/` son MPA estáticas (Vite) con CSP estricta sin
  scripts, estilos ni JSON-LD en línea, `Cache-Control: public, max-age=0, must-revalidate`,
  `X-Robots-Tag: noindex, nofollow` y `Disallow` en `public/robots.txt`. `/login/` es público.
  `/review`, `/review/`, `/review/index.html` y cualquier `/review/*` están protegidos en el Worker: validan la cookie
  (`reviewer` o `admin`), sin sesión válida redirigen `302` a `/login/?next=%2Freview%2F`
  (limpiando la cookie inválida). `/admin/` y `/admin/*` exigen rol `admin`: sin sesión válida
  redirigen `302` a `/login/?next=<ruta>` (limpiando la cookie inválida) y un reviewer en
  `/admin/` redirige a `/review/`. El canje de invitaciones de revisor ocurre en `/login/`
  (`#invitacion=<token>` o el código en «Tengo un código de invitación»). Las respuestas de
  panel/login llevan `no-store` y `noindex, nofollow`.
- **Interfaz:** `/login/` pide la clave de API y mapea errores (401, 403, 429 con reintento y
  fallo de red); su diálogo de invitación canjea el token (tiempo máximo de 12 s, AbortController,
  guarda de secuencia, cierre/Escape), guarda y muestra la clave de inmediato con revelar/copiar,
  crea la sesión y, si esta falla, conserva la clave con «Reintentar sesión» (misma clave, sin
  nuevo canje); al cerrar con éxito limpia el hash y redirige a `/review/`. `/review/` muestra
  cola con filtro/paginación, detalle solo con datos presentes, contacto solo si la clave tiene
  `submissions:contact`, árboles cercanos (teselas 3×3, ≤ 3 m), historial y acciones (aprobar,
  rechazar con motivo, duplicado) solo con `moderation:write`. `/admin/` exige rol `admin` y
  organiza pestañas por hash: `#resumen`, `#moderacion`, `#claves` (crear/revocar con clave
  visible una vez), `#invitaciones` (crear/revocar con URL visible una vez), `#exportaciones`
  (abrir lote, descargar NDJSON, completar con checksum/versión o abandonar) y `#mantenimiento`
  (compactación con simulación o real y conteos). «Salir» hace `DELETE /api/v1/session` con
  `X-Requested-With: aabq-panel` y vuelve a `/login/`.
- **Endpoints de apoyo:** `GET /api/v1/admin/overview` (`keys:admin`) devuelve contadores de
  submissions/additions/claves/invitaciones/exportaciones y cupo diario;
  `GET /api/v1/admin/exports?limit=&cursor=` (`export:read`) lista lotes de exportación (20 por
  defecto, máx. 100, más recientes primero). Detalle en [`API.md`](API.md).

## Moderación (curl)

```bash
API=https://arboladoabiertobq.wsalas.com/api/v1
# Cola pendiente
curl -sS "$API/admin/submissions?status=pending&limit=50" -H "Authorization: Bearer $MOD_KEY"
# Detalle sin contacto
curl -sS "$API/admin/submissions/$SUB_ID" -H "Authorization: Bearer $MOD_KEY"
# Contacto descifrado (requiere scope submissions:contact; audita contact_viewed)
curl -sS "$API/admin/submissions/$SUB_ID?include_contact=true" -H "Authorization: Bearer $MOD_KEY"
# Aprobar con correcciones opcionales
curl -sS -X POST "$API/admin/submissions/$SUB_ID/approve" \
  -H "Authorization: Bearer $MOD_KEY" -H "Content-Type: application/json" \
  -d '{"note":"revisado","patch":{"common_name":"Mango criollo","barrio":"BARRIO ABAJO"}}'
# Rechazar / marcar duplicado
curl -sS -X POST "$API/admin/submissions/$SUB_ID/reject" -H "Authorization: Bearer $MOD_KEY" \
  -H "Content-Type: application/json" -d '{"reason":"incomplete","note":"falta foto"}'
curl -sS -X POST "$API/admin/submissions/$SUB_ID/duplicate" -H "Authorization: Bearer $MOD_KEY" \
  -H "Content-Type: application/json" -d '{"duplicate_of":"BAQ-0002-1-1"}'
# Auditoría
curl -sS "$API/admin/events/$SUB_ID" -H "Authorization: Bearer $MOD_KEY"
```

Solo se puede aprobar/rechazar/marcar duplicado un aporte `pending`; otra transición responde
`409 invalid_transition`.

## Runbook de exportación

1. Abrir lote (un solo lote abierto a la vez):

```bash
curl -sS -X POST "$API/admin/exports" -H "Authorization: Bearer $EXPORT_KEY" \
  -H "Content-Type: application/json" -d '{"limit":1000}'
# → {"id":"exp_...","status":"open","tree_count":N,"checksum":"sha256:..."}
```

2. Descargar el NDJSON determinista (cabecera `export_batch` + líneas `addition`):

```bash
curl -sS "$API/admin/export?batch=$BATCH_ID" -H "Authorization: Bearer $EXPORT_KEY" \
  -o "export_$BATCH_ID.ndjson"
```

3. Validar y fusionar en el snapshot (no ejecuta el ETL histórico de `archive/scripts/`):

```bash
python scripts/merge_submissions.py --batch "export_$BATCH_ID.ndjson" --check  # solo valida e imprime resumen
python scripts/merge_submissions.py --batch "export_$BATCH_ID.ndjson"          # escribe snapshot v2 + stats/meta + API estática
# → {"batch_id":"exp_...","checksum":"sha256:...","tree_count":N,"snapshot_version":"YYYY-MM-DD"}
```

El merge verifica checksum, cabecera y cada `tree`; es idempotente si el lote ya se fusionó
(mismo checksum y `tree_count`), falla ante conflictos de ID/`submission_id`, lotes
parciales/mezclados o checksums distintos. La versión del snapshot es la fecha del lote
(`created_at[:10]`) sin retroceder si ya existía una versión más nueva.

4. Construir y publicar:

```bash
pnpm verify && pnpm build && cf deploy --prebuilt
```

5. Cerrar el lote **después** de verificar el deploy (idempotente si se repite igual):

```bash
curl -sS -X POST "$API/admin/exports/$BATCH_ID/complete" \
  -H "Authorization: Bearer $EXPORT_KEY" -H "Content-Type: application/json" \
  -d '{"checksum":"sha256:...","snapshot_version":"YYYY-MM-DD"}'
```

- Checksum distinto → `409 checksum_mismatch`; otra `snapshot_version` sobre un lote completado →
  `409 invalid_transition`.
- Para descartar un lote abierto: `POST /admin/exports/$BATCH_ID/abandon` (libera las additions
  reservadas; el lote abandonado ya no se puede exportar ni completar → `409 invalid_transition`).
- Los aportes completados salen de `GET /api/v1/additions` (solo devuelve `export_batch IS NULL`).

## Compactación

```bash
curl -sS -X POST "$API/admin/maintenance/compact" -H "Authorization: Bearer $EXPORT_KEY" \
  -H "Content-Type: application/json" -d '{"dry_run":true}'
```

- Scope `export:write`; `grace_days` 1–365 (por defecto 90).
- Borra: `idempotency` vencidas, `token_buckets` con más de 2 días sin uso, `daily_counters` con
  más de 30 días, y `payload_json`/`notes` de submissions aprobadas ya exportadas (lote
  `completed`) hace más de `grace_days`.
- **Salvaguarda:** nunca borra `contact_enc` de submissions aprobadas
  (`approved_contacts_deleted: 0`), ni `additions`, `exports` o eventos. Ejecutar mensualmente o
  cuando el almacenamiento del DO pase del 70 %.

## Supresión manual y legal

- **Retención real (sin borrado automático):** aportes y contacto cifrado se conservan mientras
  el proyecto esté activo; rechazadas/retiradas pueden conservarse para auditoría. Estado legal y
  pendientes en [`LEGAL_PRIVACIDAD_TERMINOS.md`](LEGAL_PRIVACIDAD_TERMINOS.md).
- **Procedimiento manual de supresión/rectificación** (solicitud del titular por el canal de
  atención):
  1. Identificar el aporte por `submission_id` (o por correo con
     `GET /api/v1/admin/submissions/:id?include_contact=true` y scope `submissions:contact`).
  2. En el Durable Object, eliminar o anonimizar `contact_enc` (y, si corresponde,
     `payload_json`/`notes`) de esa submission; no tocar el censo base publicado ni los eventos
     de auditoría agregados.
  3. Insertar un evento de auditoría sin PII o dejar constancia operativa y responder al titular.
  4. Si el aporte ya fue exportado al snapshot, decidir con el responsable si se retira en el
     siguiente merge/deploy; el censo base (BAQ/BV) nunca se modifica.
- No registrar `Authorization`, cuerpos de alta ni PII en logs. `include_contact` queda auditado
  como `contact_viewed` sin datos personales.
- Antes de habilitar fotos en R2, notificaciones por email, formulario anónimo/Turnstile o
  analítica: actualizar de nuevo privacidad/términos y validar con asesoría jurídica. Los
  paneles `/review` y `/admin` usan sesión y roles (ver arriba); su interfaz HTML/TS llega en la
  siguiente fase.

## Guardrails operativos (Workers Free)

- Mantener `runWorkerFirst` como lista exacta (`/api/v1/health`, `/api/v1/additions`,
  `/api/v1/submissions`, `/api/v1/submissions/*`, `/api/v1/invitations/exchange`,
  `/api/v1/session`, `/api/v1/admin/*`, `/login`, `/login/*`, `/review`, `/review/*`, `/admin`,
  `/admin/*`); las lecturas base y las páginas se sirven por assets. No usar `/api/*` como
  comodín.
- Un solo DO por entorno (`CENSUS_INSTANCE`: `prod` en producción, `dev` en desarrollo; fallback
  `global` en tests); sin WebSockets ni I/O duradero para que hiberne. Revisar métricas de
  Workers/DO semanalmente y compactar mensualmente.
- Los límites por clave, cupo global y números del plan Free están tabulados en
  [`API.md`](API.md#límites).
