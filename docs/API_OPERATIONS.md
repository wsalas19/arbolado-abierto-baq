# Operación de la API (aportes ciudadanos)

Guía corta para desarrollar, desplegar y operar la API de `arboladoabiertobq.wsalas.com`.
Detalles de contrato en `docs/API_SPEC.md` y `public/api/openapi.json`.

## Desarrollo local

```bash
cp .dev.vars.example .dev.vars   # completar 4 secretos de desarrollo
npm run dev                      # cf dev → Vite/Worker/DO en http://127.0.0.1:5173
npm run verify                   # typecheck + vitest + python + data:api:check + build
npm run data:api                 # regenerar public/api/v1, openapi y catálogo del Worker
```

- `.dev.vars` está en `.gitignore`; nunca subir secretos reales al repo.
- `cf dev` corre el Worker y el Durable Object `CensusStore` en workerd local usando `.dev.vars`.
- `vite preview` ejecuta el Build Output (`.cloudflare/output/v1/`) en workerd para probar antes
  de desplegar.

## Secretos de producción

Cuatro secretos (declarados en `cloudflare.config.ts`): `API_KEY_PEPPER`, `PII_KEY_V1`,
`IP_HASH_SECRET`, `ADMIN_BOOTSTRAP_KEY`.

```bash
# Opción A: subirlos con el deploy (solo se suben las claves declaradas)
cf deploy --prebuilt --secrets-file <archivo-con-los-4-secretos>
# Opción B: instalarlos en el Worker
cf workers secrets update PII_KEY_V1 --text "<valor>" --worker arbolado-abierto-baq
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
- El bootstrap solo funciona mientras `api_keys` esté vacía. Si ya existe una clave, el script
  termina con código 2 (`403 bootstrap_disabled`) y debes crear más claves con una clave admin
  existente.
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
Después se pueden crear claves de invitación:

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

1. Crea una clave de invitación para el aportante (`tier: "collaborator"` o `"trusted"`, scope
   `trees:write`) y entrégasela por un canal privado. No la incrustes en páginas ni la compartas.
2. El aportante abre <https://arboladoabiertobq.wsalas.com/aportar/>, pega la clave en «Clave de
   invitación» y pulsa **Guardar en esta pestaña** (queda solo en `sessionStorage`, se pierde al
   cerrar la pestaña; «Olvidar clave» la borra).
3. Completa ubicación (lat/lon dentro de 10.85..11.10 / -74.95..-74.70, máx. 6 decimales),
   especie (catálogo o «Sin identificar»), forma de vida, medidas opcionales, barrio, notas y,
   si quiere, contacto opcional cifrado + consentimiento. Debe marcar la licencia CC BY 4.0.
4. Al escribir coordenadas válidas aparece un **aviso de posible duplicado** (no bloqueante) si
   hay árboles del censo a ≤ 3 m: consulta las 3×3 teselas vecinas y muestra ID/especie/distancia;
   un moderador lo revisará igualmente.
5. Al enviar, el formulario hace `POST /api/v1/submissions` con `Authorization: Bearer`,
   `Content-Type: application/json` e `Idempotency-Key` (UUID v4 reutilizado si la carga no
   cambia). Muestra el recibo con `id`, `status`, `created_at` y `receipt_token` (se muestra una
   sola vez): el aportante debe guardarlo.
6. Con **Consultar estado** (ID + token de recibo, enviado en `X-Receipt-Token`, nunca en la URL)
   puede ver estado, especie, fechas y notas de revisión. Errores típicos del formulario:
   `401` clave inválida, `403` sin `trees:write`, `409 idempotency_conflict` (misma clave y otro
   contenido), `422` validación/cobertura/especie, `429` cuota por clave (muestra `Retry-After`),
   `503` cupo diario global (muestra `Retry-After` hasta medianoche UTC).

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

Solo se puede aprobar/rechazar/marcar duplicado un alta `pending`; otra transición responde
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

3. Validar y fusionar en el snapshot (no invoca `prepare_arbolado_abierto.py`):

```bash
python scripts/merge_submissions.py --batch "export_$BATCH_ID.ndjson" --check  # solo valida e imprime resumen
python scripts/merge_submissions.py --batch "export_$BATCH_ID.ndjson"          # escribe snapshot v2 + stats/meta + API estática
# → {"batch_id":"exp_...","checksum":"sha256:...","tree_count":N,"snapshot_version":"YYYY-MM-DD"}
```

Reglas del merge: verifica el checksum del archivo, la cabecera y cada `tree`; es idempotente si
el lote ya se fusionó (mismo checksum y `tree_count`), falla ante conflictos de ID/`submission_id`,
lotes parciales/mezclados o checksums distintos. La versión del snapshot es la fecha del lote
(`created_at[:10]`) sin retroceder si ya existía una versión más nueva.

4. Construir y publicar:

```bash
npm run verify && npm run build && cf deploy --prebuilt
```

5. Cerrar el lote **después** de verificar el deploy (idempotente si se repite igual):

```bash
curl -sS -X POST "$API/admin/exports/$BATCH_ID/complete" \
  -H "Authorization: Bearer $EXPORT_KEY" -H "Content-Type: application/json" \
  -d '{"checksum":"sha256:...","snapshot_version":"YYYY-MM-DD"}'
```

- Si el checksum no coincide → `409 checksum_mismatch`; repetir con otra
  `snapshot_version` sobre un lote completado → `409 invalid_transition`.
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

## Legal, privacidad y supresión manual

- `privacidad/index.html` y `terminos/index.html` actualizados al 2026-12-28: altas por API key,
  contacto opcional cifrado, moderación (entran `pending`; aprobación manual o `auto_approve=true`
  solo con claves `trusted` + `moderation:write` bajo control del responsable), licencia CC BY
  4.0 de aportes aceptados y reglas de uso de la API.
- **Retención real (sin borrado automático):** los aportes y su contacto cifrado se conservan
  mientras el proyecto esté activo; rechazadas/retiradas pueden conservarse para auditoría y
  moderación. No hay promesa de eliminación automática a 6/12 meses.
- **Procedimiento manual de supresión/rectificación** (a solicitud del titular por el canal de
  atención):
  1. Identificar el alta por `submission_id` (o por correo usando
     `GET /api/v1/admin/submissions/:id?include_contact=true` con scope `submissions:contact`).
  2. En el Durable Object, eliminar o anonimizar `contact_enc` (y, si corresponde,
     `payload_json`/`notes`) de esa submission; no tocar el censo base publicado ni los eventos
     de auditoría agregados.
  3. Insertar un evento de auditoría sin PII (p. ej. `rejected`/nota de supresión con actor
     `system`) o dejar constancia operativa del cambio y responder al titular.
  4. Si el aporte ya fue exportado al snapshot, decidir con el responsable si se retira en el
     siguiente merge/deploy; el censo base (BAQ/BV) nunca se modifica.
- El formulario `/aportar/` ya está implementado (clave en `sessionStorage`, recibo, estado y aviso
  de duplicado). Antes de habilitar fotos en R2, notificaciones por email, formulario
  anónimo/Turnstile, enlace de invitación de un solo uso, UI de administración o analítica:
  actualizar de nuevo privacidad/términos y `docs/LEGAL_PRIVACIDAD_TERMINOS.md` y validar con
  asesoría jurídica.
- No registrar `Authorization`, cuerpos de alta ni PII en logs. `include_contact` queda auditado
  como `contact_viewed` sin datos personales.

## Límites y guardrails (Workers Free)

- Lecturas base (`/api/v1/index.json`, teselas, especies, barrios, `/censo/*`) las sirve el CDN
  como assets; no pasan por el Worker. Mantener `runWorkerFirst` como lista exacta (sin `/api/*`).
- Cupo global de altas: 2.000/día UTC (`daily_counters`, `503 daily_cap_reached` con
  `Retry-After`); no afecta lecturas, estado, admin ni reintentos idempotentes.
- Cuotas por clave: `collaborator` 20/h y 200/día; `trusted` 60/h y 1.000/día (contadores duros
  por día UTC; `429 rate_limited` con `Retry-After` hasta medianoche UTC).
- `additions` 60/min por hash diario de IP y caché de 60 s en el Worker; admin 300/min; acciones
  de exportación 10/h; creación de claves 10/h.
- Un solo DO `global`; sin WebSockets ni I/O duradero para que hiberne. Revisar métricas de
  Workers/DO semanalmente y compactar mensualmente.
