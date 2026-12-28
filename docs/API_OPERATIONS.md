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

- `.dev.vars` está en `.gitignore`; nunca subir secretos reales al repo.
- `cf dev` corre el Worker y el Durable Object `CensusStore` en workerd local usando `.dev.vars`.
- `vite preview` ejecuta el Build Output (`.cloudflare/output/v1/`) en workerd local.

## Secretos de producción

Cuatro secretos (declarados en `cloudflare.config.ts`): `API_KEY_PEPPER`, `PII_KEY_V1`,
`IP_HASH_SECRET`, `ADMIN_BOOTSTRAP_KEY`.

```bash
# Opción A: subirlos con el deploy (solo se suben las claves declaradas)
cf deploy --prebuilt --secrets-file <archivo-con-los-4-secretos>
# Opción B: instalarlos en el Worker
cf workers secrets update PII_KEY_V1 --text "<valor>" --worker arbolado-abierto-baq
# repetir para API_KEY_PEPPER, IP_HASH_SECRET y ADMIN_BOOTSTRAP_KEY
```

- `PII_KEY_V1`: base64url de exactamente 32 bytes aleatorios
  (`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`).
- `ADMIN_BOOTSTRAP_KEY`: valor aleatorio largo; se usa una sola vez para crear la primera clave.

## Bootstrap de la primera clave admin

Mientras `api_keys` esté vacía, `POST /api/v1/admin/keys` acepta `ADMIN_BOOTSTRAP_KEY` y exige
`tier: "trusted"` con scope `keys:admin`. Después responde `403 bootstrap_disabled`.

### Recomendado: script local

```bash
node scripts/create_admin_key.mjs
# guarda la clave en .secrets/admin-key.env (ignorado por git) y la muestra una vez
```

- Lee `ADMIN_BOOTSTRAP_KEY` del entorno si existe; si no, de `--env-file` (`.dev.vars` por
  defecto). Nunca imprime ni guarda el bootstrap.
- Opciones: `--dry-run` (valida y muestra la petición sanitizada sin red), `--no-save` (no
  escribe archivo), `--label <str>` (por defecto `admin-AAAA-MM-DD` en UTC), `--expires-days <n>`
  (1..3650, por defecto 365), `--no-expiry` (`expires_at: null`), `--env-file <path>`,
  `--base-url <url>`, `--out <path>` (`.secrets/admin-key.env` por defecto) y `--help`.
- La clave se muestra una sola vez; el archivo guardado contiene `AABQ_ADMIN_KEY=<clave>` con
  permisos `600` en POSIX y una línea de comentario con `key_id`, `created_at` y `expires_at`.
  `.secrets/` está en `.gitignore`: no subas ese archivo ni publiques la clave.
- Si ya existe una clave, el script termina con código 2 (`403 bootstrap_disabled`); crea más
  claves con una clave admin existente.
- Tras crear la primera clave, rota o elimina `ADMIN_BOOTSTRAP_KEY` del Worker (por ejemplo
  `cf workers secrets delete ADMIN_BOOTSTRAP_KEY --worker arbolado-abierto-baq`) y mantenlo fuera
  del repo.

### Alternativa manual (curl)

```bash
curl -sS -X POST https://arboladoabiertobq.wsalas.com/api/v1/admin/keys \
  -H "Authorization: Bearer $ADMIN_BOOTSTRAP_KEY" \
  -H "Content-Type: application/json" \
  -d '{"label":"admin-wsalas","tier":"trusted","scopes":["keys:admin","trees:write","moderation:read","moderation:write","submissions:contact","export:read","export:write"]}'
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

## Formulario `/aportar/`

1. Crea una clave de invitación (`tier: "collaborator"` o `"trusted"`, scope `trees:write`) y
   entrégasela por un canal privado. No la incrustes en páginas ni la compartas.
2. El aportante abre <https://arboladoabiertobq.wsalas.com/aportar/>, pega la clave en el campo
   **Clave** y, si quiere conservarla en la pestaña, pulsa **Guardar en esta pestaña** (queda
   solo en `sessionStorage`; **Olvidar clave** la borra).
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

Sin fotos/R2, sin notificaciones por email, sin Turnstile ni altas anónimas y sin canje de enlace
de un solo uso en esta versión.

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
- Antes de habilitar fotos en R2, notificaciones por email, formulario anónimo/Turnstile, enlace
  de invitación de un solo uso, UI de administración o analítica: actualizar de nuevo
  privacidad/términos y validar con asesoría jurídica.

## Guardrails operativos (Workers Free)

- Mantener `runWorkerFirst` como lista exacta (`/api/v1/health`, `/api/v1/additions`,
  `/api/v1/submissions`, `/api/v1/submissions/*`, `/api/v1/admin/*`); las lecturas base y las
  páginas se sirven por assets. No usar `/api/*` como comodín.
- Un solo DO `global`; sin WebSockets ni I/O duradero para que hiberne. Revisar métricas de
  Workers/DO semanalmente y compactar mensualmente.
- Los límites por clave, cupo global y números del plan Free están tabulados en
  [`API.md`](API.md#límites).
