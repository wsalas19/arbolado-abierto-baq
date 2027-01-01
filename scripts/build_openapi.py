"""Build the static OpenAPI 3.1 description for the public API (public/api/openapi.json).

Usage:
  python scripts/build_openapi.py           # write public/api/openapi.json
  python scripts/build_openapi.py --check   # fail if the committed file differs
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from build_worker_catalog import canonical_enums  # noqa: E402

ROOT = SCRIPTS_DIR.parent
DEFAULT_OUT = ROOT / "public" / "api" / "openapi.json"
BASE_URL = "https://arboladoabiertobq.wsalas.com"

SCOPES = [
    "trees:write",
    "moderation:read",
    "moderation:write",
    "submissions:contact",
    "export:read",
    "export:write",
    "keys:admin",
]


def ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


def problem_response(description: str) -> dict[str, Any]:
    return {
        "description": description,
        "content": {
            "application/problem+json": {"schema": ref("Problem")},
        },
    }


def json_response(description: str, schema: Any, headers: dict[str, Any] | None = None) -> dict[str, Any]:
    response: dict[str, Any] = {
        "description": description,
        "content": {"application/json": {"schema": schema}},
    }
    if headers:
        response["headers"] = headers
    return response


def path_param(name: str, description: str, pattern: str | None = None) -> dict[str, Any]:
    schema: dict[str, Any] = {"type": "string"}
    if pattern:
        schema["pattern"] = pattern
    return {
        "name": name,
        "in": "path",
        "required": True,
        "description": description,
        "schema": schema,
    }


def query_param(
    name: str,
    description: str,
    schema: dict[str, Any],
    required: bool = False,
) -> dict[str, Any]:
    return {
        "name": name,
        "in": "query",
        "required": required,
        "description": description,
        "schema": schema,
    }


def header_param(name: str, description: str, schema: dict[str, Any], required: bool = False) -> dict[str, Any]:
    return {
        "name": name,
        "in": "header",
        "required": required,
        "description": description,
        "schema": schema,
    }


def build_spec(censo_dir: Path | str | None = None) -> dict[str, Any]:
    enums = canonical_enums(censo_dir) if censo_dir is not None else canonical_enums()
    rate_limit_headers = {
        "RateLimit-Limit": {"schema": {"type": "integer"}, "description": "Límite de la ventana."},
        "RateLimit-Remaining": {"schema": {"type": "integer"}, "description": "Peticiones restantes."},
        "RateLimit-Reset": {"schema": {"type": "integer"}, "description": "Segundos hasta reiniciar la ventana."},
        "Retry-After": {"schema": {"type": "integer"}, "description": "Segundos recomendados de espera."},
    }

    static_read_only = {
        "description": "Servido por Workers Static Assets (CDN), sin invocar el Worker ni consumir cupo diario.",
    }

    paths: dict[str, Any] = {}

    # --- Static read endpoints (assets) ---
    paths["/api/openapi.json"] = {
        "get": {
            "tags": ["Static reads"],
            "operationId": "getOpenApi",
            "summary": "Esta especificación OpenAPI",
            "responses": {"200": {"description": "Documento OpenAPI 3.1", "content": {"application/json": {"schema": {"type": "object"}}}}},
        }
    }
    paths["/api/v1/index.json"] = {
        "get": {
            "tags": ["Static reads"],
            "operationId": "getIndex",
            "summary": "Manifiesto del censo: conteos, rejilla, celdas, especies, barrios y endpoints",
            "description": "Punto de entrada recomendado para clientes y agentes. Cache 300 s, CORS `*`.",
            "responses": {
                "200": json_response("Manifiesto v1", ref("ApiIndex")),
                "404": problem_response("No existe el activo"),
            },
        }
    }
    for name, summary in (("meta", "Metadatos del censo (copia de /censo/meta.json)"), ("stats", "Estadísticas del censo (copia de /censo/stats.json)")):
        paths[f"/api/v1/{name}.json"] = {
            "get": {
                "tags": ["Static reads"],
                "operationId": f"get{name.capitalize()}",
                "summary": summary,
                "responses": {"200": json_response("Documento JSON", {"type": "object"})},
            }
        }
    paths["/api/v1/species/index.json"] = {
        "get": {
            "tags": ["Static reads"],
            "operationId": "getSpeciesIndex",
            "summary": "Catálogo de especies identificadas",
            "responses": {"200": json_response("Índice de especies", ref("SpeciesIndex"))},
        }
    }
    paths["/api/v1/species/{slug}.json"] = {
        "get": {
            "tags": ["Static reads"],
            "operationId": "getSpecies",
            "summary": "Ficha de una especie y sus árboles",
            "parameters": [path_param("slug", "Slug de la especie (p. ej. mangifera_indica).", "^[a-z0-9]+(?:_[a-z0-9]+)*$")],
            "responses": {
                "200": json_response("Ficha y árboles de la especie", ref("SpeciesFile")),
                "404": problem_response("Especie inexistente"),
            },
        }
    }
    paths["/api/v1/barrios/{slug}.json"] = {
        "get": {
            "tags": ["Static reads"],
            "operationId": "getBarrio",
            "summary": "Árboles de un barrio",
            "parameters": [path_param("slug", "Slug del barrio (p. ej. la-victoria; vacío: sin_barrio).", "^(?:[a-z0-9]+(?:-[a-z0-9]+)*|sin_barrio)$")],
            "responses": {
                "200": json_response("Árboles del barrio", ref("BarrioFile")),
                "404": problem_response("Barrio inexistente"),
            },
        }
    }
    paths["/api/v1/tiles/{cell}.json"] = {
        "get": {
            "tags": ["Static reads"],
            "operationId": "getTile",
            "summary": "Árboles de una celda de 0,0025°",
            "description": "Celda = `floor(lat/0.0025)_floor(lon/0.0025)`. Para un bbox se piden las celdas que lo cruzan y se filtran en el cliente.",
            "parameters": [path_param("cell", "Identificador de celda (p. ej. 4395_-29913).", "^-?[0-9]+_-?[0-9]+$")],
            "responses": {
                "200": json_response("Tesela de la celda", ref("Tile")),
                "404": problem_response("Celda sin árboles o inexistente"),
            },
        }
    }

    # --- Public Worker endpoints ---
    paths["/api/v1/health"] = {
        "get": {
            "tags": ["Public"],
            "operationId": "getHealth",
            "summary": "Estado del Worker",
            "description": "No toca el Durable Object. `Cache-Control: no-store`; CORS `*`.",
            "security": [],
            "responses": {
                "200": json_response("Servicio sano", ref("Health")),
                "405": problem_response("Método no permitido"),
            },
        }
    }
    paths["/api/v1/additions"] = {
        "get": {
            "tags": ["Public"],
            "operationId": "listAdditions",
            "summary": "Aportes aprobados aún no exportados (delta vivo)",
            "description": "Lee el Durable Object y devuelve `{items, next_cursor}`. Cache 60 s. Límite 60 req/min por IP.",
            "security": [],
            "parameters": [
                query_param("since", "Cota inferior opcional sobre `created_at` (timestamp ISO-8601, p. ej. `2026-12-27T00:00:00Z`). No es un ID ni un cursor.", {"type": "string", "format": "date-time"}),
                query_param("limit", "Máximo de aportes a devolver (1–500).", {"type": "integer", "minimum": 1, "maximum": 500, "default": 100}),
                query_param("cursor", "Cursor opaco de paginación (keyset) devuelto como `next_cursor` por la página anterior.", {"type": "string"}),
            ],
            "responses": {
                "200": json_response("Página de aportes aprobados", ref("AdditionsResponse")),
                "400": problem_response("Parámetro inválido (`validation_error` para `since`/`limit`; `invalid_cursor` si el cursor no es válido)"),
                "429": {
                    "description": "Rate limit por IP agotado (`rate_limited`)",
                    "headers": rate_limit_headers,
                    "content": {"application/problem+json": {"schema": ref("Problem")}},
                },
            },
        }
    }
    paths["/api/v1/session"] = {
        "post": {
            "tags": ["Session"],
            "operationId": "createSession",
            "summary": "Iniciar sesión de panel con una API key admin o reviewer",
            "description": (
                "Público (sin sesión previa). Cuerpo estricto `{api_key}` (máx. 16 KB); rate limit 20/hora por IP. "
                "Deriva el rol de los scopes de la clave (`admin` si incluye `keys:admin`; `reviewer` si incluye "
                "`moderation:read` o `moderation:write`; si no, 403 `insufficient_scope`). Crea una sesión de 12 h y "
                "responde con cookie `aabq_session` (`Path=/; HttpOnly; SameSite=Strict; Max-Age=43200`; `Secure` salvo "
                "localhost/127.0.0.1). El token de sesión se guarda solo como SHA-256."
            ),
            "security": [],
            "requestBody": {"required": True, "content": {"application/json": {"schema": ref("SessionCreateInput")}}},
            "responses": {
                "201": json_response(
                    "Sesión creada; cookie `aabq_session` en `Set-Cookie`",
                    ref("SessionResponse"),
                    {"Set-Cookie": {"schema": {"type": "string"}, "description": "Cookie de sesión HttpOnly; SameSite=Strict; Path=/; Max-Age=43200."}},
                ),
                "400": problem_response("Cuerpo inválido (`invalid_json`)"),
                "401": problem_response("API key ausente o inválida (`invalid_api_key`)"),
                "403": problem_response("La clave no tiene acceso a los paneles (`insufficient_scope`)"),
                "413": problem_response("Cuerpo demasiado grande (`payload_too_large`)"),
                "415": problem_response("Content-Type no soportado (`unsupported_media_type`)"),
                "422": problem_response("Validación fallida (`validation_error`)"),
                "429": {"description": "Rate limit de inicio de sesión (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
        "get": {
            "tags": ["Session"],
            "operationId": "getSession",
            "summary": "Consultar la sesión actual",
            "description": "Requiere cookie `aabq_session` válida. Responde el rol (`admin`/`reviewer`), `key_id`, `label`, `scopes` y `expires_at` de la sesión. Sesión ausente, inválida o expirada → `401 invalid_session`.",
            "security": [{"cookieAuth": []}],
            "responses": {
                "200": json_response("Sesión activa", ref("SessionResponse")),
                "401": problem_response("Sesión ausente, inválida o expirada (`invalid_session`)"),
            },
        },
        "delete": {
            "tags": ["Session"],
            "operationId": "deleteSession",
            "summary": "Cerrar la sesión actual",
            "description": "Requiere cookie `aabq_session`; con cookie, la petición debe enviar `X-Requested-With: aabq-panel` (CSRF; si falta → `403 csrf_failed`). Borra la sesión y responde `204` con `Set-Cookie` de borrado (`Max-Age=0`).",
            "security": [{"cookieAuth": []}],
            "parameters": [header_param("X-Requested-With", "Debe ser `aabq-panel` en mutaciones con cookie.", {"type": "string", "enum": ["aabq-panel"]})],
            "responses": {
                "204": {
                    "description": "Sesión cerrada; sin cuerpo",
                    "headers": {"Set-Cookie": {"schema": {"type": "string"}, "description": "Borra la cookie de sesión (`Max-Age=0`)."}},
                },
                "401": problem_response("Sesión ausente o inválida (`invalid_session`)"),
                "403": problem_response("Falta `X-Requested-With: aabq-panel` (`csrf_failed`)"),
            },
        },
    }
    paths["/api/v1/submissions"] = {
        "post": {
            "tags": ["Submissions"],
            "operationId": "createSubmission",
            "summary": "Crear un alta de árbol (queda pending salvo auto_approve autorizado)",
            "description": "Cuerpo JSON máximo 16 KB; campos desconocidos rechazados. Requiere API key con scope `trees:write`, rate limit por clave y cupo global de 2.000 altas/día. Acepta `Idempotency-Key` (UUID v4) durante 24 h: un reintento devuelve 200 con el alta existente.",
            "security": [{"bearerAuth": ["trees:write"]}],
            "parameters": [
                header_param("Idempotency-Key", "UUID v4 canónico en minúsculas (8-4-4-4-12 hex) para evitar duplicados por reintento durante 24 h.", {"type": "string", "format": "uuid", "pattern": "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"}),
                query_param("auto_approve", "Aprobar en la misma transacción (requiere además `moderation:write`).", {"type": "boolean", "default": False}),
            ],
            "requestBody": {
                "required": True,
                "content": {"application/json": {"schema": ref("SubmissionInput")}},
            },
            "responses": {
                "201": json_response("Alta creada", ref("SubmissionCreated")),
                "200": json_response("Reintento idempotente: alta existente (sin receipt_token nuevo)", ref("SubmissionCreated")),
                "400": problem_response("JSON inválido (`invalid_json`)"),
                "401": problem_response("API key ausente o inválida (`invalid_api_key`)"),
                "403": problem_response("API key válida sin scope `trees:write` (`insufficient_scope`)"),
                "409": problem_response("Misma Idempotency-Key con distinto cuerpo (`idempotency_conflict`)"),
                "413": problem_response("Cuerpo mayor de 16 KB (`payload_too_large`)"),
                "415": problem_response("Content-Type distinto de `application/json` (`unsupported_media_type`)"),
                "422": problem_response("Validación fallida: `validation_error` (incluye `license_consent` o `privacy_consent`), `out_of_coverage` o `unknown_species`"),
                "429": {
                    "description": "Rate limit por clave/IP agotado (`rate_limited`)",
                    "headers": rate_limit_headers,
                    "content": {"application/problem+json": {"schema": ref("Problem")}},
                },
                "503": problem_response("Cupo diario global agotado (`daily_cap_reached`)"),
            },
        }
    }
    paths["/api/v1/submissions/{id}"] = {
        "get": {
            "tags": ["Submissions"],
            "operationId": "getSubmissionStatus",
            "summary": "Consultar estado de un alta",
            "description": "Accesible con la API key dueña (`trees:write`) o con `X-Receipt-Token`. Si el alta no existe o las credenciales no son del alta (clave de otro creador o recibo que no coincide) responde `404 not_found` para no enumerar altas ajenas. Nunca devuelve datos de contacto.",
            "security": [{"bearerAuth": ["trees:write"]}, {"receiptToken": []}],
            "parameters": [path_param("id", "ID del alta (sub_...).", "^sub_[A-Za-z0-9]+$")],
            "responses": {
                "200": json_response("Estado del alta", ref("SubmissionStatus")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("API key válida sin scope `trees:write` (`insufficient_scope`)"),
                "404": problem_response("Alta inexistente o no accesible para estas credenciales (`not_found`)"),
                "429": {"description": "Demasiadas consultas (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
        "delete": {
            "tags": ["Submissions"],
            "operationId": "withdrawSubmission",
            "summary": "Retirar un alta propia mientras siga pending",
            "description": "Si el alta no existe o las credenciales no son del alta responde `404 not_found` (no enumerante).",
            "security": [{"bearerAuth": ["trees:write"]}, {"receiptToken": []}],
            "parameters": [path_param("id", "ID del alta (sub_...).")],
            "responses": {
                "200": json_response("Alta retirada (`withdrawn`)", ref("SubmissionStatus")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("API key válida sin scope `trees:write` (`insufficient_scope`)"),
                "404": problem_response("Alta inexistente o no accesible para estas credenciales (`not_found`)"),
                "409": problem_response("El alta ya no está `pending` (`invalid_transition`)"),
                "429": {"description": "Demasiadas consultas (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
    }

    # --- Admin: submissions ---
    submission_id_param = path_param("id", "ID del alta (sub_...).", "^sub_[A-Za-z0-9]+$")
    paths["/api/v1/admin/submissions"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "listAdminSubmissions",
            "summary": "Cola de moderación (sin PII de contacto)",
            "security": [{"bearerAuth": ["moderation:read"]}],
            "parameters": [
                query_param("status", "Filtrar por estado.", {"type": "string", "enum": ["pending", "approved", "rejected", "duplicate", "withdrawn"]}),
                query_param("limit", "Tamaño de página (1–100).", {"type": "integer", "minimum": 1, "maximum": 100, "default": 50}),
                query_param("cursor", "Cursor de paginación.", {"type": "string"}),
            ],
            "responses": {
                "200": json_response("Lista paginada", ref("SubmissionList")),
                "400": problem_response("Parámetro inválido (`invalid_cursor`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `moderation:read` (`insufficient_scope`)"),
                "429": {"description": "Rate limit admin (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        }
    }
    paths["/api/v1/admin/submissions/{id}"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "getAdminSubmission",
            "summary": "Detalle de un alta",
            "description": "Sin `include_contact=true` el contacto se omite siempre. Con `include_contact=true` se requiere además el scope `submissions:contact` (si falta → `403 insufficient_scope`); entonces el contacto se descifra, se devuelve y se registra el evento `contact_viewed`.",
            "security": [{"bearerAuth": ["moderation:read"]}, {"bearerAuth": ["moderation:read", "submissions:contact"]}],
            "parameters": [
                submission_id_param,
                query_param("include_contact", "Si es `true`, descifra y devuelve `contact` (requiere scope `submissions:contact`). Por defecto el contacto se omite.", {"type": "boolean", "default": False}),
            ],
            "responses": {
                "200": json_response("Detalle del alta (contacto solo si include_contact=true y hay scope)", ref("SubmissionDetail")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta `moderation:read`, o `include_contact=true` sin `submissions:contact` (`insufficient_scope`)"),
                "404": problem_response("Alta inexistente (`not_found`)"),
            },
        }
    }
    for action, summary, schema, status in (
        ("approve", "Aprobar un alta (crea addition y evento; acepta patch)", "ApproveInput", "approved"),
        ("reject", "Rechazar un alta con motivo", "RejectInput", "rejected"),
        ("duplicate", "Marcar un alta como duplicada de un árbol existente", "DuplicateInput", "duplicate"),
    ):
        paths[f"/api/v1/admin/submissions/{{id}}/{action}"] = {
            "post": {
                "tags": ["Admin"],
                "operationId": f"{action}Submission",
                "summary": summary,
                "security": [{"bearerAuth": ["moderation:write"]}],
                "parameters": [submission_id_param],
                "requestBody": {"required": action != "approve", "content": {"application/json": {"schema": ref(schema)}}},
                "responses": {
                    "200": json_response(f"Alta en estado `{status}`", ref("SubmissionDetail")),
                    "400": problem_response("Cuerpo inválido (`invalid_json`)"),
                    "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                    "403": problem_response("Falta scope `moderation:write` (`insufficient_scope`)"),
                    "404": problem_response("Alta inexistente (`not_found`)"),
                    "409": problem_response("Transición de estado no permitida (`invalid_transition`)"),
                    "422": problem_response("Validación fallida (`validation_error`)"),
                },
            }
        }
    paths["/api/v1/admin/events/{submissionId}"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "listSubmissionEvents",
            "summary": "Auditoría de un alta",
            "security": [{"bearerAuth": ["moderation:read"]}],
            "parameters": [path_param("submissionId", "ID del alta.")],
            "responses": {
                "200": json_response("Eventos en orden cronológico", ref("EventsList")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `moderation:read` (`insufficient_scope`)"),
                "404": problem_response("Alta inexistente (`not_found`)"),
            },
        }
    }

    # --- Admin: exports ---
    paths["/api/v1/admin/export"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "exportAdditions",
            "summary": "NDJSON determinista de un lote de exportación (abierto o completado)",
            "description": (
                "`batch` es obligatorio y consume el límite de 10 acciones de exportación/hora por clave. Se permite para lotes `open` o `completed` (un lote `abandoned` responde "
                "`409 invalid_transition`); incluye `Content-Disposition: attachment; filename=\"export_<batch>.ndjson\"`. "
                "Devuelve `application/x-ndjson; charset=utf-8` con una primera línea de cabecera "
                "`{\"type\":\"export_batch\",\"batch_id\":\"exp_...\",\"created_at\":\"...\",\"tree_count\":N}` "
                "seguida de una línea `{\"type\":\"addition\",\"tree\":{...}}` por cada addition del lote (árbol en "
                "formato público, sin `contributor` ni notas internas). La regeneración del mismo lote es byte a byte "
                "idéntica (orden estable, `\\n` final por línea); el `checksum` de `complete` es "
                "`sha256:<64 hex>` calculado sobre esos bytes exactos. Límite 10 exportaciones/hora."
            ),
            "security": [{"bearerAuth": ["export:read"]}],
            "parameters": [query_param("batch", "ID del lote a exportar (obligatorio; lote `open` o `completed`).", {"type": "string"}, required=True)],
            "responses": {
                "200": {
                    "description": "NDJSON de aportes: cabecera `export_batch` + líneas `addition`",
                    "content": {
                        "application/x-ndjson": {
                            "schema": {"type": "string", "description": "NDJSON: primera línea `export_batch` (schema ExportBatchHeader), luego líneas `addition` (schema ExportAdditionLine)."}
                        }
                    },
                },
                "400": problem_response("Falta `batch` o parámetro inválido (`validation_error`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `export:read` (`insufficient_scope`)"),
                "404": problem_response("Lote inexistente (`not_found`)"),
                "409": problem_response("El lote no está abierto (`invalid_transition`)"),
                "429": {"description": "Rate limit de exportación (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        }
    }
    paths["/api/v1/admin/exports"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "listExports",
            "summary": "Listar lotes de exportación (metadatos, más recientes primero)",
            "description": "Orden `created_at DESC, id DESC` con cursor keyset opaco; 20 por defecto, máximo 100.",
            "security": [{"bearerAuth": ["export:read"]}],
            "parameters": [
                query_param("limit", "Lotes por página (1–100).", {"type": "integer", "minimum": 1, "maximum": 100, "default": 20}),
                query_param("cursor", "Cursor opaco keyset `(created_at, id)` de la página anterior.", {"type": "string"}),
            ],
            "responses": {
                "200": json_response("Lotes de exportación", ref("ExportList")),
                "400": problem_response("Cursor inválido (`invalid_cursor`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`, `invalid_session`)"),
                "403": problem_response("Falta scope `export:read` (`insufficient_scope`)"),
                "422": problem_response("limit inválido (`validation_error`)"),
                "429": {"description": "Rate limit admin (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
        "post": {
            "tags": ["Admin"],
            "operationId": "openExport",
            "summary": "Abrir un lote de exportación",
            "description": "Crea un lote `open` con hasta `limit` additions aprobadas sin exportar (1–1000, por defecto 1000), en orden estable. Solo puede haber un lote abierto a la vez. `limit` puede enviarse en el query o en el cuerpo (el cuerpo tiene prioridad si se envían ambos).",
            "security": [{"bearerAuth": ["export:write"]}],
            "parameters": [query_param("limit", "Máximo de additions a reservar en el lote (1–1000, por defecto 1000).", {"type": "integer", "minimum": 1, "maximum": 1000, "default": 1000})],
            "requestBody": {"required": False, "content": {"application/json": {"schema": ref("ExportOpenInput")}}},
            "responses": {
                "201": json_response("Lote abierto con las additions reservadas", ref("ExportBatch")),
                "400": problem_response("Cuerpo o `limit` inválido (`invalid_json`, `validation_error`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `export:write` (`insufficient_scope`)"),
                "409": problem_response("No hay additions aprobadas sin exportar (`no_additions`) o ya existe un lote abierto (`export_open`)"),
                "429": {"description": "Rate limit admin (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        }
    }
    paths["/api/v1/admin/exports/{id}"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "getExport",
            "summary": "Detalle de un lote de exportación",
            "security": [{"bearerAuth": ["export:read"]}],
            "parameters": [path_param("id", "ID del lote (exp_...).")],
            "responses": {
                "200": json_response("Lote", ref("ExportBatch")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `export:read` (`insufficient_scope`)"),
                "404": problem_response("Lote inexistente (`not_found`)"),
            },
        }
    }
    paths["/api/v1/admin/exports/{id}/complete"] = {
        "post": {
            "tags": ["Admin"],
            "operationId": "completeExport",
            "summary": "Cerrar un lote de exportación con checksum y versión del snapshot",
            "description": "Verifica que `checksum` coincida con el `sha256:<64 hex>` calculado y guardado al abrir el lote sobre los bytes exactos de `GET /api/v1/admin/export?batch=<id>`, marca las additions con el lote y guarda `snapshot_version` (`tree_count` y `checksum` ya se fijaron al crear el lote). Repetir la misma petición sobre un lote ya completado con los mismos valores es un no-op idempotente (200). Debe llamarse después de construir/publicar el snapshot.",
            "security": [{"bearerAuth": ["export:write"]}],
            "parameters": [path_param("id", "ID del lote (exp_...).")],
            "requestBody": {"required": True, "content": {"application/json": {"schema": ref("CompleteExportInput")}}},
            "responses": {
                "200": json_response("Lote completado (o repetición idempotente sin cambios)", ref("ExportBatch")),
                "400": problem_response("Cuerpo inválido (`invalid_json`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `export:write` (`insufficient_scope`)"),
                "404": problem_response("Lote inexistente (`not_found`)"),
                "409": problem_response("`checksum_mismatch` si no coincide con el NDJSON, o `invalid_transition` si el lote no está abierto"),
                "422": problem_response("Validación fallida (`validation_error`)"),
            },
        }
    }
    paths["/api/v1/admin/exports/{id}/abandon"] = {
        "post": {
            "tags": ["Admin"],
            "operationId": "abandonExport",
            "summary": "Abandonar un lote abierto (libera sus additions)",
            "description": "Marca el lote como `abandoned` y libera las additions reservadas para que puedan entrar en un lote nuevo. No modifica las additions ya exportadas.",
            "security": [{"bearerAuth": ["export:write"]}],
            "parameters": [path_param("id", "ID del lote (exp_...).")],
            "responses": {
                "200": json_response("Lote abandonado", ref("ExportBatch")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `export:write` (`insufficient_scope`)"),
                "404": problem_response("Lote inexistente (`not_found`)"),
                "409": problem_response("El lote no está abierto (`invalid_transition`)"),
            },
        }
    }

    # --- Admin: keys ---
    paths["/api/v1/admin/keys"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "listApiKeys",
            "summary": "Listar API keys (sin secretos)",
            "security": [{"bearerAuth": ["keys:admin"]}],
            "parameters": [query_param("include_revoked", "Incluir claves revocadas.", {"type": "boolean", "default": False})],
            "responses": {
                "200": json_response("Claves registradas", ref("ApiKeyList")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `keys:admin` (`insufficient_scope`)"),
            },
        },
        "post": {
            "tags": ["Admin"],
            "operationId": "createApiKey",
            "summary": "Crear una API key de invitación (el secreto se muestra una sola vez)",
            "description": "Rate limit 10/hora por clave. Con `Authorization: Bearer <ADMIN_BOOTSTRAP_KEY>` se permite crear la primera clave solo mientras `api_keys` está vacía; debe ser `tier: trusted` e incluir `keys:admin`. Después el bootstrap responde `403 bootstrap_disabled`.",
            "security": [{"bearerAuth": ["keys:admin"]}],
            "requestBody": {"required": True, "content": {"application/json": {"schema": ref("ApiKeyCreateInput")}}},
            "responses": {
                "201": json_response("Clave creada; `api_key` solo aparece en esta respuesta", ref("ApiKeyCreated")),
                "400": problem_response("Cuerpo inválido (`invalid_json`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `keys:admin` (`insufficient_scope`) o bootstrap con claves ya creadas (`bootstrap_disabled`)"),
                "415": problem_response("Content-Type no soportado (`unsupported_media_type`)"),
                "422": problem_response("Validación fallida (`validation_error`)"),
                "429": {"description": "Rate limit de creación de claves (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
    }
    paths["/api/v1/invitations/exchange"] = {
        "post": {
            "tags": ["Submissions"],
            "operationId": "exchangeInvitation",
            "summary": "Canjear una invitación de un solo uso por una API key de colaborador",
            "description": (
                "Sin autenticación. El token de 43 caracteres base64url se canjea una sola vez y devuelve una API key "
                "`collaborator` con scope `trees:write` (el secreto solo aparece en esta respuesta). Inválida, usada, "
                "revocada o expirada responden el mismo `404 not_found`. CORS limitado al mismo origen o allowlist (sin `*`). "
                "Rate limit 10/hora por IP."
            ),
            "requestBody": {"required": True, "content": {"application/json": {"schema": ref("InvitationExchangeInput")}}},
            "responses": {
                "201": json_response("Invitación canjeada; `api_key` solo aparece en esta respuesta", ref("InvitationExchangeResponse")),
                "400": problem_response("Cuerpo inválido (`invalid_json`)"),
                "404": problem_response("Invitación inválida, usada, revocada o expirada (`not_found`)"),
                "413": problem_response("Cuerpo demasiado grande (`payload_too_large`)"),
                "415": problem_response("Content-Type no soportado (`unsupported_media_type`)"),
                "422": problem_response("Validación fallida (`validation_error`)"),
                "429": {"description": "Rate limit de canje (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        }
    }
    paths["/api/v1/admin/invitations"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "listInvitations",
            "summary": "Listar invitaciones (sin token ni hash)",
            "description": "Rate limit 20/hora por clave. Orden ascendente por `(created_at, id)` con cursor opaco; 50 por defecto, máximo 100.",
            "security": [{"bearerAuth": ["keys:admin"]}],
            "parameters": [
                query_param("limit", "Invitaciones por página (1–100).", {"type": "integer", "minimum": 1, "maximum": 100, "default": 50}),
                query_param("cursor", "Cursor opaco keyset `(created_at, id)` de la página anterior.", {"type": "string"}),
            ],
            "responses": {
                "200": json_response("Invitaciones registradas (metadatos)", ref("InvitationList")),
                "400": problem_response("Cursor inválido (`invalid_cursor`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `keys:admin` (`insufficient_scope`)"),
                "422": problem_response("limit inválido (`validation_error`)"),
                "429": {"description": "Rate limit de invitaciones (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
        "post": {
            "tags": ["Admin"],
            "operationId": "createInvitation",
            "summary": "Crear una invitación de un solo uso (el token se muestra una sola vez)",
            "description": (
                "Rate limit 20/hora por clave. El token aleatorio de 32 bytes (43 caracteres base64url) se guarda solo como hash; "
                "`url` usa el primer origen de `CORS_ALLOWED_ORIGINS` y apunta a `/aportar/#invitacion=<token>` (rol `collaborator`) "
                "o `/login/#invitacion=<token>` (rol `reviewer`, canje en `/login/`). Caduca a los `expires_in_days` (7 por defecto); la clave "
                "resultante dura `key_valid_days` (90 por defecto). El rol por defecto es `collaborator`."
            ),
            "security": [{"bearerAuth": ["keys:admin"]}],
            "requestBody": {"required": True, "content": {"application/json": {"schema": ref("InvitationCreateInput")}}},
            "responses": {
                "201": json_response("Invitación creada; `token` y `url` solo aparecen en esta respuesta", ref("InvitationCreated")),
                "400": problem_response("Cuerpo inválido (`invalid_json`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `keys:admin` (`insufficient_scope`)"),
                "415": problem_response("Content-Type no soportado (`unsupported_media_type`)"),
                "422": problem_response("Validación fallida (`validation_error`)"),
                "429": {"description": "Rate limit de invitaciones (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
    }
    paths["/api/v1/admin/invitations/{id}/revoke"] = {
        "post": {
            "tags": ["Admin"],
            "operationId": "revokeInvitation",
            "summary": "Revocar una invitación no usada",
            "description": "Idempotente si ya estaba revocada (200). Una invitación usada responde `409 invalid_transition`.",
            "security": [{"bearerAuth": ["keys:admin"]}],
            "parameters": [path_param("id", "ID de la invitación (`inv_<ULID>`).", "^inv_[A-Za-z0-9]{26}$")],
            "responses": {
                "200": json_response("Invitación revocada", ref("InvitationSummary")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `keys:admin` (`insufficient_scope`)"),
                "404": problem_response("Invitación inexistente (`not_found`)"),
                "409": problem_response("La invitación ya fue usada (`invalid_transition`)"),
                "429": {"description": "Rate limit de invitaciones (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        },
    }
    paths["/api/v1/admin/keys/{id}/revoke"] = {
        "post": {
            "tags": ["Admin"],
            "operationId": "revokeApiKey",
            "summary": "Revocar una API key de inmediato",
            "security": [{"bearerAuth": ["keys:admin"]}],
            "parameters": [path_param("id", "key_id de la clave.")],
            "responses": {
                "200": json_response("Clave revocada", ref("ApiKey")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `keys:admin` (`insufficient_scope`)"),
                "404": problem_response("Clave inexistente (`not_found`)"),
            },
        }
    }
    paths["/api/v1/admin/overview"] = {
        "get": {
            "tags": ["Admin"],
            "operationId": "getOverview",
            "summary": "Contadores para el panel de administración",
            "description": "Requiere scope `keys:admin`. Devuelve conteos de submissions, additions, claves, invitaciones, exportaciones y el cupo diario global de aportes.",
            "security": [{"bearerAuth": ["keys:admin"]}],
            "responses": {
                "200": json_response("Contadores del panel", ref("Overview")),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`, `invalid_session`)"),
                "403": problem_response("Falta scope `keys:admin` (`insufficient_scope`)"),
                "429": {"description": "Rate limit admin (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        }
    }
    paths["/api/v1/admin/maintenance/compact"] = {
        "post": {
            "tags": ["Admin"],
            "operationId": "compactStore",
            "summary": "Compactar registros técnicos expirados y payloads ya exportados",
            "description": (
                "Requiere scope `export:write`. Solo elimina registros técnicos expirados (`idempotency` vencidas, "
                "`token_buckets` y `daily_counters` antiguos) y, tras el periodo de gracia, `payload_json` y `notes` "
                "de submissions aprobadas ya exportadas. Salvaguarda: NUNCA borra `contact_enc` de submissions "
                "aprobadas (`approved_contacts_deleted` siempre es 0), ni toca `additions`, eventos de auditoría o "
                "submissions no exportadas; las altas aprobadas conservan su contacto cifrado."
            ),
            "security": [{"bearerAuth": ["export:write"]}],
            "requestBody": {"required": False, "content": {"application/json": {"schema": ref("CompactInput")}}},
            "responses": {
                "200": json_response("Resultado de la compactación", ref("CompactResult")),
                "400": problem_response("Cuerpo inválido (`invalid_json`, `validation_error`)"),
                "401": problem_response("Credenciales ausentes o inválidas (`invalid_api_key`)"),
                "403": problem_response("Falta scope `export:write` (`insufficient_scope`)"),
                "429": {"description": "Rate limit admin (`rate_limited`)", "headers": rate_limit_headers, "content": {"application/problem+json": {"schema": ref("Problem")}}},
            },
        }
    }

    components: dict[str, Any] = {
        "securitySchemes": {
            "bearerAuth": {
                "type": "http",
                "scheme": "bearer",
                "description": "API key `aabq_<entorno>_<key_id>_<secreto>` con el scope indicado. Prohibida en query string o cookies.",
            },
            "receiptToken": {
                "type": "apiKey",
                "in": "header",
                "name": "X-Receipt-Token",
                "description": "Token de recibo de 128 bits entregado una sola vez al crear el alta.",
            },
            "cookieAuth": {
                "type": "apiKey",
                "in": "cookie",
                "name": "aabq_session",
                "description": (
                    "Sesión de panel emitida por `POST /api/v1/session` (cookie `HttpOnly; SameSite=Strict; Path=/; "
                    "Max-Age=43200`; `Secure` salvo localhost/127.0.0.1). Las rutas `/api/v1/admin/*` aceptan "
                    "`Authorization: Bearer` o esta cookie; con cookie, las mutaciones (POST/PUT/PATCH/DELETE) y "
                    "`DELETE /api/v1/session` requieren la cabecera `X-Requested-With: aabq-panel` (si falta → "
                    "`403 csrf_failed`). No se acepta la cookie en lecturas públicas ni en `/submissions`."
                ),
            },
        },
        "schemas": {
            "Problem": {
                "type": "object",
                "description": "Error RFC 9457 con código estable y request id.",
                "required": ["type", "title", "status", "code", "request_id"],
                "properties": {
                    "type": {"type": "string", "format": "uri", "description": "`https://arboladoabiertobq.wsalas.com/api/v1/errors/{code}`"},
                    "title": {"type": "string"},
                    "status": {"type": "integer", "minimum": 400, "maximum": 599},
                    "detail": {"type": "string"},
                    "instance": {"type": "string", "description": "Ruta de la petición."},
                    "code": {
                        "type": "string",
                        "description": "Código estable del error. 400: `invalid_json`, `invalid_cursor`, `validation_error`; 401: `invalid_api_key`, `invalid_session`; 403: `insufficient_scope`, `bootstrap_disabled`, `csrf_failed`; 404: `not_found`; 405: `method_not_allowed`; 409: `invalid_transition`, `idempotency_conflict`, `no_additions`, `export_open`, `checksum_mismatch`; 413: `payload_too_large`; 415: `unsupported_media_type`; 422: `validation_error`, `out_of_coverage`, `unknown_species`; 429: `rate_limited`; 500: `internal_error`; 503: `daily_cap_reached`.",
                        "enum": [
                            "invalid_json", "invalid_cursor", "invalid_api_key", "invalid_session", "insufficient_scope",
                            "csrf_failed", "not_found", "method_not_allowed", "invalid_transition", "idempotency_conflict",
                            "no_additions", "export_open", "checksum_mismatch", "payload_too_large",
                            "unsupported_media_type", "validation_error", "out_of_coverage", "unknown_species",
                            "rate_limited", "daily_cap_reached", "bootstrap_disabled", "internal_error",
                        ],
                    },
                    "request_id": {"type": "string"},
                    "errors": {"type": "array", "items": ref("FieldError")},
                },
                "additionalProperties": True,
            },
            "FieldError": {
                "type": "object",
                "required": ["field", "message"],
                "properties": {"field": {"type": "string"}, "message": {"type": "string"}},
            },
            "PublicTree": {
                "type": "object",
                "required": ["id", "lat", "lon", "sp", "cn", "family", "form", "origin", "h", "dbh", "trunk", "estado", "riesgo", "empl", "barrio", "source"],
                "properties": {
                    "id": {"type": "string", "examples": ["BAQ-0002-1-1", "BV-2-30668", "AP-20261227-000042"]},
                    "lat": {"type": "number"},
                    "lon": {"type": "number"},
                    "sp": {"type": "string", "description": "Nombre científico normalizado o `Sin identificar`."},
                    "cn": {"type": "string", "description": "Nombre común (fallback: `sp`)."},
                    "family": {"type": ["string", "null"]},
                    "form": {"type": "string", "enum": ["Tree", "Palm", "Shrub", "Grass"]},
                    "origin": {"type": "string", "enum": ["Native", "Exotic", "Unknown"], "description": "Origen ecológico."},
                    "h": {"type": ["number", "null"], "description": "Altura en metros."},
                    "dbh": {"type": ["number", "null"], "description": "DAP en cm."},
                    "trunk": {"type": ["integer", "null"], "description": "Número de fustes."},
                    "estado": {"type": "string", "examples": ["Sano", "Parcialmente seco", "Seco o muerto", "Sin dato"]},
                    "riesgo": {"type": "string", "enum": ["ninguno", "moderado", "severo", "sin_dato"]},
                    "empl": {"type": "string", "examples": ["SCU - Sistema circulación urbana", "Sin dato"]},
                    "barrio": {"type": "string", "examples": ["BARRIO ABAJO", "LA VICTORIA", "Sin barrio"]},
                    "source": {"type": "string", "enum": ["barrio_abajo_2023", "barranquilla_verde_2026", "aporte_ciudadano"], "description": "Procedencia del registro."},
                    "submission_id": {"type": "string", "description": "Presente solo en aportes ciudadanos."},
                },
            },
            "Tile": {
                "type": "object",
                "required": ["version", "cell", "count", "trees"],
                "properties": {
                    "version": {"type": "string"},
                    "cell": {"type": "string"},
                    "count": {"type": "integer"},
                    "trees": {"type": "array", "items": ref("PublicTree")},
                },
            },
            "SpeciesSummary": {
                "type": "object",
                "required": ["name", "slug", "common", "family", "form", "abundance"],
                "properties": {
                    "name": {"type": "string"},
                    "slug": {"type": "string"},
                    "common": {"type": "string"},
                    "family": {"type": "string"},
                    "form": {"type": "string", "enum": ["Tree", "Palm", "Shrub", "Grass"]},
                    "abundance": {"type": "integer"},
                },
            },
            "SpeciesIndex": {
                "type": "object",
                "required": ["version", "count", "species"],
                "properties": {
                    "version": {"type": "string"},
                    "count": {"type": "integer"},
                    "species": {"type": "array", "items": ref("SpeciesSummary")},
                },
            },
            "SpeciesEntry": {
                "type": "object",
                "description": "Entrada completa del catálogo species.json.",
                "required": ["name", "slug", "common", "family", "genus", "abundance", "origin", "form"],
                "properties": {
                    "name": {"type": "string"},
                    "slug": {"type": "string"},
                    "model": {"type": ["string", "null"]},
                    "common": {"type": "string"},
                    "family": {"type": "string"},
                    "genus": {"type": "string"},
                    "abundance": {"type": "integer"},
                    "origin": {"type": "string", "enum": ["Native", "Exotic", "Unknown"]},
                    "form": {"type": "string", "enum": ["Tree", "Palm", "Shrub", "Grass"]},
                    "leaf": {"type": ["string", "null"]},
                    "growth": {"type": ["string", "null"]},
                    "matHeightM": {"type": ["number", "null"]},
                    "uses": {"type": "array", "items": {"type": "string"}},
                    "uicn": {"type": ["string", "null"]},
                    "services": {"type": ["object", "null"], "additionalProperties": True},
                },
                "additionalProperties": True,
            },
            "SpeciesFile": {
                "type": "object",
                "required": ["version", "species", "count", "trees"],
                "properties": {
                    "version": {"type": "string"},
                    "species": ref("SpeciesEntry"),
                    "count": {"type": "integer"},
                    "trees": {"type": "array", "items": ref("PublicTree")},
                },
            },
            "BarrioSummary": {
                "type": "object",
                "required": ["name", "slug", "count"],
                "properties": {"name": {"type": "string"}, "slug": {"type": "string"}, "count": {"type": "integer"}},
            },
            "BarrioFile": {
                "type": "object",
                "required": ["version", "barrio", "trees"],
                "properties": {
                    "version": {"type": "string"},
                    "barrio": ref("BarrioSummary"),
                    "trees": {"type": "array", "items": ref("PublicTree")},
                },
            },
            "ApiIndex": {
                "type": "object",
                "required": ["api", "version", "counts", "grid", "cells", "species", "barrios", "endpoints"],
                "properties": {
                    "api": {"type": "string", "const": "v1"},
                    "version": {"type": "string"},
                    "counts": {
                        "type": "object",
                        "required": ["trees", "identified", "unidentified", "species"],
                        "properties": {
                            "trees": {"type": "integer"},
                            "identified": {"type": "integer"},
                            "unidentified": {"type": "integer"},
                            "species": {"type": "integer"},
                        },
                    },
                    "grid": {
                        "type": "object",
                        "required": ["degrees", "formula"],
                        "properties": {"degrees": {"type": "number", "const": 0.0025}, "formula": {"type": "string"}},
                    },
                    "cells": {"type": "object", "additionalProperties": {"type": "integer"}},
                    "species": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["name", "slug", "count"],
                            "properties": {"name": {"type": "string"}, "slug": {"type": "string"}, "count": {"type": "integer"}},
                        },
                    },
                    "barrios": {"type": "array", "items": ref("BarrioSummary")},
                    "endpoints": {
                        "type": "object",
                        "properties": {
                            "tiles": {"type": "string"},
                            "species": {"type": "string"},
                            "barrios": {"type": "string"},
                            "additions": {"type": "string"},
                            "openapi": {"type": "string"},
                        },
                    },
                },
            },
            "Health": {
                "type": "object",
                "required": ["status", "version", "time"],
                "properties": {
                    "status": {"type": "string", "const": "ok"},
                    "version": {"type": "string", "const": "1"},
                    "time": {"type": "string", "format": "date-time"},
                },
            },
            "Addition": {
                "description": "Aporte aprobado en formato público (incluye `source: aporte_ciudadano` y `submission_id`).",
                "allOf": [
                    ref("PublicTree"),
                    {
                        "type": "object",
                        "required": ["source", "submission_id"],
                        "properties": {
                            "source": {"type": "string", "const": "aporte_ciudadano"},
                            "submission_id": {"type": "string"},
                        },
                    },
                ],
            },
            "AdditionsResponse": {
                "type": "object",
                "required": ["items", "next_cursor"],
                "properties": {
                    "items": {"type": "array", "items": ref("Addition")},
                    "next_cursor": {"type": ["string", "null"], "description": "Cursor opaco (keyset) para la página siguiente; `null` si no hay más."},
                },
            },
            "ExportBatchHeader": {
                "type": "object",
                "description": "Primera línea del NDJSON de `GET /api/v1/admin/export?batch=...`.",
                "required": ["type", "batch_id", "created_at", "tree_count"],
                "properties": {
                    "type": {"type": "string", "const": "export_batch"},
                    "batch_id": {"type": "string", "examples": ["exp_01JGF5Y8X3"]},
                    "created_at": {"type": "string", "format": "date-time"},
                    "tree_count": {"type": "integer", "minimum": 0, "description": "Número de líneas `addition` que siguen."},
                },
            },
            "ExportAdditionLine": {
                "type": "object",
                "description": "Línea `addition` del NDJSON de exportación (una por árbol del lote).",
                "required": ["type", "tree"],
                "properties": {
                    "type": {"type": "string", "const": "addition"},
                    "tree": ref("Addition"),
                },
            },
            "SubmissionInput": {
                "type": "object",
                "additionalProperties": False,
                "required": ["lat", "lon", "species", "form", "license_consent"],
                "properties": {
                    "lat": {"type": "number", "minimum": 10.85, "maximum": 11.10},
                    "lon": {"type": "number", "minimum": -74.95, "maximum": -74.70},
                    "species": {"type": "string", "minLength": 1, "description": "Nombre exacto de species.json (sin distinción de tildes/mayúsculas) o `Sin identificar`."},
                    "form": {"type": "string", "enum": ["Tree", "Palm", "Shrub", "Grass"]},
                    "common_name": {"type": "string", "maxLength": 80},
                    "family": {"type": "string", "maxLength": 80},
                    "height_m": {"type": "number", "minimum": 0.5, "maximum": 60},
                    "dbh_cm": {"type": "number", "minimum": 1, "maximum": 500},
                    "trunk_count": {"type": "integer", "minimum": 1, "maximum": 20},
                    "estado": {"type": "string", "enum": ["", *enums["estado"]], "description": "Valor del catálogo o vacío si no se conoce."},
                    "riesgo": {"type": "string", "enum": ["", *enums["riesgo"]], "description": "Valor del catálogo o vacío si no se conoce."},
                    "empl": {"type": "string", "enum": enums["empl"], "description": "Valor canónico de trees.json.dict.empl."},
                    "barrio": {"type": "string", "enum": [*enums["barrio"], "Otro"], "description": "Uno de trees.json.dict.barrio o `Otro`."},
                    "observed_at": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?$", "description": "AAAA-MM o AAAA-MM-DD; no futura; ≥ 2000-01-01."},
                    "observation_source": {"type": "string", "enum": ["campo", "foto", "vecino", "otro"], "description": "Método de observación (no es la procedencia `source`)."},
                    "notes": {"type": "string", "maxLength": 1000},
                    "license_consent": {"type": "boolean", "const": True, "description": "Aceptación obligatoria de la licencia CC BY 4.0 para toda alta."},
                    "contributor": {
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "name": {"type": "string", "maxLength": 80},
                            "email": {"type": "string", "format": "email", "maxLength": 254},
                            "privacy_consent": {"type": "boolean", "const": True, "description": "Consentimiento para tratar el contacto; si se envía, debe ser `true` y es obligatorio cuando hay `name` o `email`."},
                        },
                    },
                },
                "if": {
                    "type": "object",
                    "required": ["contributor"],
                    "properties": {
                        "contributor": {
                            "type": "object",
                            "anyOf": [{"required": ["name"]}, {"required": ["email"]}],
                        }
                    },
                },
                "then": {
                    "type": "object",
                    "properties": {
                        "contributor": {
                            "type": "object",
                            "required": ["privacy_consent"],
                        }
                    },
                },
            },
            "SubmissionCreated": {
                "type": "object",
                "required": ["id", "status", "created_at"],
                "properties": {
                    "id": {"type": "string", "examples": ["sub_01JGF5Y8X3"]},
                    "status": {"type": "string", "enum": ["pending", "approved"]},
                    "receipt_token": {"type": "string", "description": "128 bits aleatorios; solo se devuelve en la respuesta 201."},
                    "created_at": {"type": "string", "format": "date-time"},
                },
            },
            "SubmissionStatus": {
                "type": "object",
                "required": ["id", "status", "species", "lat", "lon", "created_at", "updated_at"],
                "properties": {
                    "id": {"type": "string"},
                    "status": {"type": "string", "enum": ["pending", "approved", "rejected", "duplicate", "withdrawn"]},
                    "species": {"type": "string"},
                    "lat": {"type": "number"},
                    "lon": {"type": "number"},
                    "created_at": {"type": "string", "format": "date-time"},
                    "updated_at": {"type": "string", "format": "date-time"},
                    "review_reason": {"type": ["string", "null"]},
                    "review_note": {"type": ["string", "null"]},
                },
            },
            "SubmissionSummary": {
                "type": "object",
                "required": ["id", "status", "species", "lat", "lon", "created_at", "updated_at"],
                "properties": {
                    "id": {"type": "string"},
                    "status": {"type": "string", "enum": ["pending", "approved", "rejected", "duplicate", "withdrawn"]},
                    "species": {"type": "string"},
                    "common_name": {"type": ["string", "null"], "description": "Nombre común del aporte (resumen de lista)."},
                    "barrio": {"type": ["string", "null"], "description": "Barrio del aporte (resumen de lista)."},
                    "lat": {"type": "number"},
                    "lon": {"type": "number"},
                    "cell": {"type": "string"},
                    "created_at": {"type": "string", "format": "date-time"},
                    "updated_at": {"type": "string", "format": "date-time"},
                    "reviewed_at": {"type": ["string", "null"]},
                    "review_reason": {"type": ["string", "null"]},
                    "review_note": {"type": ["string", "null"]},
                },
            },
            "SubmissionDetail": {
                "allOf": [
                    ref("SubmissionSummary"),
                    {
                        "type": "object",
                        "properties": {
                            "payload": {"type": "object", "description": "Campos públicos validados del árbol.", "additionalProperties": True},
                            "notes": {"type": ["string", "null"], "description": "Notas del aportante (no públicas hasta aprobar)."},
                            "reviewer": {"type": ["string", "null"], "description": "key_id de quien revisó."},
                            "compacted_at": {"type": ["string", "null"], "format": "date-time"},
                            "license_id": {"type": "string", "const": "CC-BY-4.0"},
                            "license_consent_at": {"type": "string", "format": "date-time"},
                            "contact": {
                                "type": "object",
                                "description": "Omitido salvo que la petición use `include_contact=true` y la clave tenga `submissions:contact`; en ese caso se descifra y se registra `contact_viewed`.",
                                "properties": {"name": {"type": ["string", "null"]}, "email": {"type": ["string", "null"]}},
                            },
                            "duplicate_of": {"type": ["string", "null"]},
                        },
                    },
                ]
            },
            "SubmissionList": {
                "type": "object",
                "required": ["items"],
                "properties": {
                    "items": {"type": "array", "items": ref("SubmissionSummary")},
                    "next_cursor": {"type": ["string", "null"]},
                },
            },
            "SubmissionEvent": {
                "type": "object",
                "required": ["id", "submission_id", "event", "actor", "at"],
                "properties": {
                    "id": {"type": "integer"},
                    "submission_id": {"type": "string"},
                    "event": {"type": "string", "enum": ["created", "validated", "approved", "rejected", "duplicate", "withdrawn", "exported", "contact_viewed", "compacted"]},
                    "actor": {"type": "string", "description": "key_id, `public` o `system`."},
                    "at": {"type": "string", "format": "date-time"},
                    "data": {"type": ["object", "null"], "additionalProperties": True},
                },
            },
            "EventsList": {
                "type": "object",
                "required": ["submission_id", "events"],
                "properties": {
                    "submission_id": {"type": "string"},
                    "events": {"type": "array", "items": ref("SubmissionEvent")},
                },
            },
            "ApproveInput": {
                "type": "object",
                "properties": {
                    "patch": {"type": "object", "description": "Correcciones opcionales de campos públicos del árbol (`lat`, `lon`, `species`, `form`, `common_name`, `family`, `height_m`, `dbh_cm`, `trunk_count`, `estado`, `riesgo`, `empl`, `barrio`, `observation_source`, `observed_at`); se revalidan con las reglas de alta y si cambia `species` se re-derivan `cn`/`family`/`form`/`origin`. No se permiten contacto, licencia, estado, IDs ni notas.", "additionalProperties": False},
                    "note": {"type": "string", "maxLength": 1000},
                },
            },
            "RejectInput": {
                "type": "object",
                "required": ["reason"],
                "properties": {
                    "reason": {"type": "string", "enum": ["incomplete", "duplicate", "off_topic", "invalid", "other"]},
                    "note": {"type": "string", "maxLength": 1000},
                },
            },
            "DuplicateInput": {
                "type": "object",
                "required": ["duplicate_of"],
                "properties": {
                    "duplicate_of": {"type": "string", "pattern": "^(?:AP-[0-9]{8}-[0-9]{6}|BAQ-[A-Za-z0-9-]+|BV-[A-Za-z0-9-]+)$", "description": "ID del árbol existente (BAQ-*, BV-* o AP-YYYYMMDD-NNNNNN)."},
                    "note": {"type": "string", "maxLength": 1000},
                },
            },
            "ExportBatch": {
                "type": "object",
                "required": ["id", "status", "created_at", "tree_count", "checksum"],
                "properties": {
                    "id": {"type": "string"},
                    "status": {"type": "string", "enum": ["open", "completed", "abandoned"]},
                    "created_at": {"type": "string", "format": "date-time"},
                    "completed_at": {"type": ["string", "null"], "format": "date-time"},
                    "tree_count": {"type": "integer", "minimum": 0},
                    "checksum": {"type": "string", "pattern": "^sha256:[0-9a-f]{64}$", "description": "`sha256:<64 hex>` determinista de los bytes exactos del NDJSON del lote; se calcula y guarda desde la creación del lote (no nulo)."},
                    "snapshot_version": {"type": ["string", "null"]},
                },
            },
            "ExportOpenInput": {
                "type": "object",
                "additionalProperties": False,
                "properties": {"limit": {"type": "integer", "minimum": 1, "maximum": 1000, "default": 1000, "description": "Máximo de additions a reservar en el lote (1–1000, por defecto 1000)."}},
            },
            "CompleteExportInput": {
                "type": "object",
                "additionalProperties": False,
                "required": ["checksum", "snapshot_version"],
                "properties": {
                    "checksum": {"type": "string", "pattern": "^sha256:[0-9a-f]{64}$", "description": "`sha256:<64 hex>` de los bytes exactos del NDJSON exportado."},
                    "snapshot_version": {"type": "string", "minLength": 1, "description": "Versión del snapshot publicada que incluye estos aportes."},
                },
            },
            "ApiKey": {
                "type": "object",
                "required": ["key_id", "label", "scopes", "tier", "created_at"],
                "properties": {
                    "key_id": {"type": "string"},
                    "label": {"type": "string"},
                    "scopes": {"type": "array", "items": {"type": "string", "enum": SCOPES}},
                    "tier": {"type": "string", "enum": ["collaborator", "trusted"]},
                    "created_by": {"type": ["string", "null"]},
                    "created_at": {"type": "string", "format": "date-time"},
                    "expires_at": {"type": ["string", "null"], "format": "date-time"},
                    "revoked_at": {"type": ["string", "null"], "format": "date-time"},
                    "last_used_at": {"type": ["string", "null"], "format": "date-time"},
                },
            },
            "ApiKeyList": {
                "type": "object",
                "required": ["keys"],
                "properties": {"keys": {"type": "array", "items": ref("ApiKey")}},
            },
            "ApiKeyCreateInput": {
                "type": "object",
                "additionalProperties": False,
                "required": ["label", "scopes"],
                "properties": {
                    "label": {"type": "string", "minLength": 1, "maxLength": 80},
                    "scopes": {"type": "array", "minItems": 1, "items": {"type": "string", "enum": SCOPES}},
                    "tier": {"type": "string", "enum": ["collaborator", "trusted"], "default": "collaborator"},
                    "expires_at": {"type": ["string", "null"], "format": "date-time", "description": "ISO-8601 futuro; `null` = sin vencimiento; omitido = ahora + 90 días."},
                },
            },
            "ApiKeyCreated": {
                "type": "object",
                "required": ["key", "api_key"],
                "properties": {
                    "key": ref("ApiKey"),
                    "api_key": {"type": "string", "description": "Secreto en claro `aabq_<entorno>_<key_id>_<secreto>`; se muestra una sola vez."},
                },
            },
            "InvitationSummary": {
                "type": "object",
                "required": [
                    "id", "label", "key_valid_days", "created_by", "created_at", "expires_at",
                    "used_at", "revoked_at", "key_id", "key_expires_at", "role", "status",
                ],
                "properties": {
                    "id": {"type": "string", "pattern": "^inv_[A-Za-z0-9]{26}$"},
                    "label": {"type": "string"},
                    "key_valid_days": {"type": "integer", "minimum": 1, "maximum": 365},
                    "created_by": {"type": "string", "description": "key_id de la clave admin que creó la invitación."},
                    "created_at": {"type": "string", "format": "date-time"},
                    "expires_at": {"type": "string", "format": "date-time"},
                    "used_at": {"type": ["string", "null"], "format": "date-time"},
                    "revoked_at": {"type": ["string", "null"], "format": "date-time"},
                    "key_id": {"type": ["string", "null"], "description": "key_id creado al canjear la invitación."},
                    "key_expires_at": {"type": ["string", "null"], "format": "date-time"},
                    "role": {"type": "string", "enum": ["collaborator", "reviewer"], "description": "Rol de la clave que emitirá la invitación."},
                    "status": {"type": "string", "enum": ["active", "used", "revoked", "expired"]},
                },
                "additionalProperties": False,
            },
            "InvitationCreated": {
                "type": "object",
                "required": [
                    "id", "label", "key_valid_days", "created_by", "created_at", "expires_at",
                    "used_at", "revoked_at", "key_id", "key_expires_at", "role", "status", "token", "url",
                ],
                "properties": {
                    "id": {"type": "string", "pattern": "^inv_[A-Za-z0-9]{26}$"},
                    "label": {"type": "string"},
                    "key_valid_days": {"type": "integer", "minimum": 1, "maximum": 365},
                    "created_by": {"type": "string"},
                    "created_at": {"type": "string", "format": "date-time"},
                    "expires_at": {"type": "string", "format": "date-time"},
                    "used_at": {"type": ["string", "null"], "format": "date-time"},
                    "revoked_at": {"type": ["string", "null"], "format": "date-time"},
                    "key_id": {"type": ["string", "null"]},
                    "key_expires_at": {"type": ["string", "null"], "format": "date-time"},
                    "role": {"type": "string", "enum": ["collaborator", "reviewer"]},
                    "status": {"type": "string", "enum": ["active", "used", "revoked", "expired"]},
                    "token": {"type": "string", "pattern": "^[A-Za-z0-9_-]{43}$", "description": "Token de un solo uso (32 bytes base64url); se muestra solo en esta respuesta."},
                    "url": {"type": "string", "format": "uri", "description": "Enlace de canje: `<primer origen permitido>/aportar/#invitacion=<token>` (collaborator) o `/login/#invitacion=<token>` (reviewer)."},
                },
                "additionalProperties": False,
            },
            "InvitationList": {
                "type": "object",
                "required": ["items"],
                "properties": {
                    "items": {"type": "array", "items": ref("InvitationSummary")},
                    "next_cursor": {"type": ["string", "null"]},
                },
            },
            "InvitationCreateInput": {
                "type": "object",
                "additionalProperties": False,
                "required": ["label"],
                "properties": {
                    "label": {"type": "string", "minLength": 1, "maxLength": 80},
                    "role": {"type": "string", "enum": ["collaborator", "reviewer"], "default": "collaborator", "description": "Rol de la clave emitida: collaborator (`trees:write`, enlace `/aportar/`) o reviewer (`moderation:read`/`moderation:write`, tier trusted, enlace `/review/`)."},
                    "expires_in_days": {"type": "integer", "minimum": 1, "maximum": 30, "default": 7, "description": "Días hasta que la invitación deja de poder canjearse."},
                    "key_valid_days": {"type": "integer", "minimum": 1, "maximum": 365, "default": 90, "description": "Días de vigencia de la API key emitida al canjearla."},
                },
            },
            "InvitationExchangeInput": {
                "type": "object",
                "additionalProperties": False,
                "required": ["token"],
                "properties": {
                    "token": {"type": "string", "pattern": "^[A-Za-z0-9_-]{43}$", "description": "Token de invitación de 32 bytes en base64url (43 caracteres)."},
                },
            },
            "InvitationExchangeResponse": {
                "type": "object",
                "required": ["api_key", "key_id", "label", "tier", "scopes", "created_at", "expires_at"],
                "properties": {
                    "api_key": {"type": "string", "description": "API key en claro `aabq_prod_<key_id>_<secreto>`; se muestra una sola vez."},
                    "key_id": {"type": "string", "pattern": "^[0-9a-f]{16}$"},
                    "label": {"type": "string"},
                    "tier": {"type": "string", "enum": ["collaborator", "trusted"]},
                    "scopes": {"type": "array", "minItems": 1, "maxItems": 2, "items": {"type": "string", "enum": SCOPES}},
                    "created_at": {"type": "string", "format": "date-time"},
                    "expires_at": {"type": "string", "format": "date-time"},
                },
                "additionalProperties": False,
            },
            "SessionCreateInput": {
                "type": "object",
                "additionalProperties": False,
                "required": ["api_key"],
                "properties": {
                    "api_key": {"type": "string", "minLength": 1, "maxLength": 512, "description": "API key admin (`keys:admin`) o reviewer (`moderation:read`/`moderation:write`)."},
                },
            },
            "SessionResponse": {
                "type": "object",
                "required": ["role", "key_id", "label", "scopes", "expires_at"],
                "properties": {
                    "role": {"type": "string", "enum": ["admin", "reviewer"]},
                    "key_id": {"type": "string", "pattern": "^[0-9a-f]{16}$"},
                    "label": {"type": "string"},
                    "scopes": {"type": "array", "items": {"type": "string", "enum": SCOPES}},
                    "expires_at": {"type": "string", "format": "date-time", "description": "Vencimiento absoluto de la sesión (12 h desde el inicio)."},
                },
                "additionalProperties": False,
            },
            "Overview": {
                "type": "object",
                "required": ["submissions", "additions", "keys", "invitations", "exports", "daily"],
                "properties": {
                    "submissions": {
                        "type": "object",
                        "required": ["pending", "approved", "rejected", "duplicate", "withdrawn", "total"],
                        "properties": {name: {"type": "integer", "minimum": 0} for name in ["pending", "approved", "rejected", "duplicate", "withdrawn", "total"]},
                        "additionalProperties": False,
                    },
                    "additions": {
                        "type": "object",
                        "required": ["unexported", "total"],
                        "properties": {"unexported": {"type": "integer", "minimum": 0}, "total": {"type": "integer", "minimum": 0}},
                        "additionalProperties": False,
                    },
                    "keys": {
                        "type": "object",
                        "required": ["active", "revoked", "total"],
                        "properties": {name: {"type": "integer", "minimum": 0} for name in ["active", "revoked", "total"]},
                        "additionalProperties": False,
                    },
                    "invitations": {
                        "type": "object",
                        "required": ["pending", "used", "revoked", "expired", "total"],
                        "properties": {name: {"type": "integer", "minimum": 0} for name in ["pending", "used", "revoked", "expired", "total"]},
                        "additionalProperties": False,
                    },
                    "exports": {
                        "type": "object",
                        "required": ["open", "completed", "abandoned", "total"],
                        "properties": {name: {"type": "integer", "minimum": 0} for name in ["open", "completed", "abandoned", "total"]},
                        "additionalProperties": False,
                    },
                    "daily": {
                        "type": "object",
                        "required": ["date", "submissions_used", "limit"],
                        "properties": {
                            "date": {"type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$"},
                            "submissions_used": {"type": "integer", "minimum": 0},
                            "limit": {"type": "integer", "const": 2000},
                        },
                        "additionalProperties": False,
                    },
                },
                "additionalProperties": False,
            },
            "ExportList": {
                "type": "object",
                "required": ["items"],
                "properties": {
                    "items": {"type": "array", "items": ref("ExportBatch")},
                    "next_cursor": {"type": ["string", "null"]},
                },
            },
            "CompactInput": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "dry_run": {"type": "boolean", "default": False},
                    "grace_days": {"type": "integer", "minimum": 1, "maximum": 365, "default": 90, "description": "Días de gracia desde la finalización de la exportación antes de limpiar `payload_json` y `notes` de submissions aprobadas ya exportadas (por defecto 90)."},
                },
            },
            "CompactResult": {
                "type": "object",
                "description": "Conteos de la compactación. `approved_contacts_deleted` es siempre 0: el contacto cifrado de submissions aprobadas nunca se borra.",
                "properties": {
                    "dry_run": {"type": "boolean"},
                    "idempotency_deleted": {"type": "integer", "minimum": 0},
                    "token_buckets_deleted": {"type": "integer", "minimum": 0},
                    "daily_counters_deleted": {"type": "integer", "minimum": 0},
                    "sessions_deleted": {"type": "integer", "minimum": 0, "description": "Sesiones de panel vencidas eliminadas."},
                    "exported_submissions_compacted": {"type": "integer", "minimum": 0, "description": "Submissions aprobadas ya exportadas cuyo `payload_json`/`notes` se limpió tras el periodo de gracia."},
                    "approved_contacts_deleted": {"type": "integer", "const": 0, "description": "Salvaguarda: siempre 0."},
                },
                "additionalProperties": True,
            },
        },
    }

    cookie_auth_alternative = {"cookieAuth": []}
    for path, operations in paths.items():
        if not path.startswith("/api/v1/admin/"):
            continue
        for operation in operations.values():
            if not isinstance(operation, dict):
                continue
            security = operation.get("security")
            if isinstance(security, list) and cookie_auth_alternative not in security:
                security.append(cookie_auth_alternative)

    return {
        "openapi": "3.1.0",
        "info": {
            "title": "Arbolado Abierto BAQ API",
            "version": "1.0.0",
            "summary": "API pública del censo arbóreo de Barranquilla y aportes ciudadanos",
            "description": (
                "Lecturas base servidas como activos estáticos por el CDN (`/api/v1/index.json`, "
                "teselas, especies, barrios, metadatos) y endpoints dinámicos en el Worker "
                "(`/api/v1/health`, `/api/v1/additions`, altas, invitaciones, sesión y administración). "
                "Las rutas `/api/v1/admin/*` aceptan `Authorization: Bearer` o la cookie de sesión "
                "`aabq_session` (`cookieAuth`); con cookie, las mutaciones y `DELETE /api/v1/session` "
                "requieren `X-Requested-With: aabq-panel`. Las rutas `/api/*` normalizan barras "
                "finales (`/api/v1/session/` → `/api/v1/session`, `/api/v1/admin/keys/` → "
                "`/api/v1/admin/keys`). Los errores usan `application/problem+json` (RFC 9457) con "
                "`code` y `request_id`."
            ),
            "contact": {"url": BASE_URL},
        },
        "servers": [{"url": BASE_URL}],
        "tags": [
            {"name": "Static reads", "description": "Activos estáticos en el CDN; no invocan el Worker."},
            {"name": "Public", "description": "Lecturas públicas dinámicas del Worker."},
            {"name": "Session", "description": "Sesión de panel con cookie HttpOnly y roles admin/reviewer."},
            {"name": "Submissions", "description": "Altas de árboles con API key o token de recibo."},
            {"name": "Admin", "description": "Moderación, exportación, claves, invitaciones, overview y mantenimiento (Bearer con scope o cookie de sesión)."},
        ],
        "paths": paths,
        "components": components,
    }


def render(censo_dir: Path | str | None = None) -> bytes:
    text = json.dumps(build_spec(censo_dir), ensure_ascii=False, indent=2)
    return (text + "\n").encode("utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--censo-dir", default=None, help="Directorio de censo alternativo (por defecto public/censo)")
    args = parser.parse_args(argv)
    out = Path(args.out)
    content = render(args.censo_dir)
    if args.check:
        if out.exists() and out.read_bytes() == content:
            print(f"OK: {out} up to date")
            return 0
        print(f"DRIFT: {out} does not match scripts/build_openapi.py output")
        return 1
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(content)
    print(f"Wrote {out} ({len(content)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
