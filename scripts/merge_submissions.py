"""Merge an exported NDJSON batch of citizen additions into the census snapshot.

Usage:
  python scripts/merge_submissions.py --batch export_exp_xxx.ndjson [--check]

Normal run: validates the batch, updates public/censo/{trees,species,stats,meta}.json
atomically (v2 compact), regenerates the static API + worker catalog + OpenAPI and
prints the receipt JSON to pass to POST /api/v1/admin/exports/:id/complete.

--check: validates without writing and prints a JSON summary; exit 0 if valid, 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys
import uuid
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_openapi  # noqa: E402
import build_worker_catalog  # noqa: E402
import census_snapshot as cs  # noqa: E402
import generate_static_api as gsa  # noqa: E402

ROOT = SCRIPTS_DIR.parent
DEFAULT_CENSO_DIR = ROOT / "public" / "censo"
DEFAULT_API_DIR = ROOT / "public" / "api" / "v1"
DEFAULT_CATALOG_PATH = ROOT / "worker" / "generated" / "census-catalog.json"
DEFAULT_OPENAPI_PATH = ROOT / "public" / "api" / "openapi.json"

BATCH_ID_RE = re.compile(r"^exp_[0-9A-HJKMNP-TV-Z]{26}$")
ADDITION_ID_RE = re.compile(r"^AP-\d{8}-\d{6}$")
SUBMISSION_ID_RE = re.compile(r"^sub_[0-9A-HJKMNP-TV-Z]{26}$")
ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")

TREE_FIELDS = {
    "id",
    "submission_id",
    "lat",
    "lon",
    "sp",
    "cn",
    "family",
    "form",
    "origin",
    "h",
    "dbh",
    "trunk",
    "estado",
    "riesgo",
    "empl",
    "barrio",
    "source",
}


class MergeError(Exception):
    pass


def _reject_constant(value: str) -> Any:
    raise MergeError(f"Valor numérico no permitido en JSON: {value}")


def _loads(text: str) -> Any:
    try:
        return json.loads(text, parse_constant=_reject_constant)
    except MergeError:
        raise
    except json.JSONDecodeError as exc:
        raise MergeError(f"JSON inválido: {exc}") from exc


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_addition_tree(
    tree: Any,
    species_by_name: dict[str, dict[str, Any]],
    seen_ids: set[str],
    seen_submissions: set[str],
) -> dict[str, Any]:
    if not isinstance(tree, dict):
        raise MergeError("La línea 'addition' no contiene un objeto tree.")
    keys = set(tree.keys())
    if keys != TREE_FIELDS:
        missing = sorted(TREE_FIELDS - keys)
        extra = sorted(keys - TREE_FIELDS)
        raise MergeError(f"Campos inválidos en tree (faltan={missing}, sobran={extra}).")
    tree_id = tree["id"]
    if not isinstance(tree_id, str) or not ADDITION_ID_RE.fullmatch(tree_id):
        raise MergeError(f"ID de aporte inválido: {tree_id!r}")
    if tree_id in seen_ids:
        raise MergeError(f"ID de aporte duplicado en el lote: {tree_id!r}")
    submission_id = tree["submission_id"]
    if not isinstance(submission_id, str) or not SUBMISSION_ID_RE.fullmatch(submission_id):
        raise MergeError(f"submission_id inválido en {tree_id!r}: {submission_id!r}")
    if submission_id in seen_submissions:
        raise MergeError(f"submission_id duplicado en el lote: {submission_id!r}")
    seen_ids.add(tree_id)
    seen_submissions.add(submission_id)

    lat, lon = tree["lat"], tree["lon"]
    if not _is_number(lat) or not _is_number(lon):
        raise MergeError(f"Coordenadas inválidas en {tree_id!r}")
    if not (10.85 <= lat <= 11.10 and -74.95 <= lon <= -74.70):
        raise MergeError(f"Coordenadas fuera de cobertura en {tree_id!r}")
    for name, value in (("lat", lat), ("lon", lon)):
        if abs(value * 1e6 - round(value * 1e6)) > 1e-6:
            raise MergeError(f"{name} con más de 6 decimales en {tree_id!r}")
    cs.cell_for(lat, lon)

    sp = tree["sp"]
    if not isinstance(sp, str) or not sp:
        raise MergeError(f"sp inválido en {tree_id!r}")
    entry = species_by_name.get(sp)
    if entry is None and sp != cs.UNIDENTIFIED:
        raise MergeError(f"Especie desconocida en {tree_id!r}: {sp!r}")
    cn = tree["cn"]
    if not isinstance(cn, str) or not cn or len(cn) > 80:
        raise MergeError(f"cn inválido en {tree_id!r}")
    form = tree["form"]
    origin = tree["origin"]
    family = tree["family"]
    if form not in cs.VALID_FORMS or origin not in cs.VALID_ORIGINS:
        raise MergeError(f"form/origin inválidos en {tree_id!r}")
    if entry is None:
        if cn != cs.UNIDENTIFIED or family is not None or origin != "Unknown":
            raise MergeError(f"DTO inconsistente para Sin identificar en {tree_id!r}")
    else:
        if family != entry.get("family") or form != entry.get("form") or origin != entry.get("origin"):
            raise MergeError(f"family/form/origin no coinciden con el catálogo en {tree_id!r}")

    for field in ("h", "dbh"):
        value = tree[field]
        if value is not None and not _is_number(value):
            raise MergeError(f"{field} inválido en {tree_id!r}")
    if tree["h"] is not None and not (0.5 <= tree["h"] <= 60):
        raise MergeError(f"height fuera de rango en {tree_id!r}")
    if tree["dbh"] is not None and not (1 <= tree["dbh"] <= 500):
        raise MergeError(f"dbh fuera de rango en {tree_id!r}")
    trunk = tree["trunk"]
    if trunk is not None and (
        not isinstance(trunk, int) or isinstance(trunk, bool) or not (1 <= trunk <= 20)
    ):
        raise MergeError(f"trunk inválido en {tree_id!r}")
    if tree["estado"] not in cs.VALID_ESTADO:
        raise MergeError(f"estado inválido en {tree_id!r}")
    if tree["riesgo"] not in cs.VALID_RIESGO:
        raise MergeError(f"riesgo inválido en {tree_id!r}")
    if not isinstance(tree["empl"], str) or not tree["empl"]:
        raise MergeError(f"empl inválido en {tree_id!r}")
    if not isinstance(tree["barrio"], str) or not tree["barrio"]:
        raise MergeError(f"barrio inválido en {tree_id!r}")
    if tree["source"] != "aporte_ciudadano":
        raise MergeError(f"source inválido en {tree_id!r}: {tree['source']!r}")
    return tree


def parse_batch(batch_path: Path | str, species_by_name: dict[str, dict[str, Any]]) -> dict[str, Any]:
    path = Path(batch_path)
    raw = path.read_bytes()
    checksum = f"sha256:{__import__('hashlib').sha256(raw).hexdigest()}"
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise MergeError("El archivo no es UTF-8 válido.") from exc
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    else:
        raise MergeError("El NDJSON debe terminar con salto de línea.")
    if not lines:
        raise MergeError("El archivo está vacío.")
    if any(line.strip() == "" for line in lines):
        raise MergeError("El NDJSON contiene líneas vacías.")
    header = _loads(lines[0])
    if not isinstance(header, dict) or set(header.keys()) != {"type", "batch_id", "created_at", "tree_count"}:
        raise MergeError("Cabecera export_batch inválida.")
    if header["type"] != "export_batch":
        raise MergeError("La primera línea debe ser type=export_batch.")
    batch_id = header["batch_id"]
    if not isinstance(batch_id, str) or not BATCH_ID_RE.fullmatch(batch_id):
        raise MergeError(f"batch_id inválido: {batch_id!r}")
    created_at = header["created_at"]
    if not isinstance(created_at, str) or not ISO_RE.fullmatch(created_at):
        raise MergeError(f"created_at inválido: {created_at!r}")
    tree_count = header["tree_count"]
    if not isinstance(tree_count, int) or isinstance(tree_count, bool) or tree_count < 0:
        raise MergeError("tree_count inválido en la cabecera.")
    if len(lines) - 1 != tree_count:
        raise MergeError(
            f"tree_count={tree_count} no coincide con las líneas de addition ({len(lines) - 1})."
        )
    seen_ids: set[str] = set()
    seen_submissions: set[str] = set()
    additions: list[dict[str, Any]] = []
    for index, line in enumerate(lines[1:], start=2):
        obj = _loads(line)
        if not isinstance(obj, dict) or set(obj.keys()) != {"type", "tree"} or obj.get("type") != "addition":
            raise MergeError(f"Línea {index}: se esperaba {{\"type\":\"addition\",\"tree\":{{...}}}}.")
        additions.append(validate_addition_tree(obj["tree"], species_by_name, seen_ids, seen_submissions))
    return {
        "batch_id": batch_id,
        "created_at": created_at,
        "tree_count": tree_count,
        "checksum": checksum,
        "additions": additions,
    }


def plan_merge(batch_path: Path | str, censo_dir: Path | str = DEFAULT_CENSO_DIR) -> dict[str, Any]:
    censo_dir = Path(censo_dir)
    meta_path = censo_dir / "meta.json"
    species_path = censo_dir / "species.json"
    trees_path = censo_dir / "trees.json"
    stats_path = censo_dir / "stats.json"
    for path in (meta_path, species_path, trees_path, stats_path):
        if not path.is_file():
            raise MergeError(f"Falta {path}")
    meta = _loads(meta_path.read_text(encoding="utf-8"))
    species_doc = _loads(species_path.read_text(encoding="utf-8"))
    trees_doc = _loads(trees_path.read_text(encoding="utf-8"))
    existing_stats = _loads(stats_path.read_text(encoding="utf-8"))
    species_entries = species_doc.get("species")
    if not isinstance(species_entries, list):
        raise MergeError("species.json no tiene la lista 'species'")
    species_by_name = {entry["name"]: entry for entry in species_entries}
    snapshot = cs.load_snapshot(censo_dir)
    batch = parse_batch(batch_path, species_by_name)

    existing_by_id = {tree["id"]: tree for tree in snapshot.public_trees}
    existing_by_submission = {
        tree["submission_id"]: tree for tree in snapshot.public_trees if tree.get("submission_id")
    }
    new_items: list[dict[str, Any]] = []
    already_present: list[str] = []
    for tree in batch["additions"]:
        existing = existing_by_id.get(tree["id"])
        if existing is not None:
            if existing != tree or existing.get("submission_id") != tree["submission_id"]:
                raise MergeError(
                    f"Conflicto: el ID {tree['id']} ya existe en el snapshot con contenido distinto."
                )
            already_present.append(tree["id"])
            continue
        if tree["submission_id"] in existing_by_submission:
            raise MergeError(
                f"Conflicto: submission_id {tree['submission_id']} ya existe bajo otro ID."
            )
        new_items.append(tree)

    batches = list((meta.get("aportes") or {}).get("batches") or [])
    record = next((item for item in batches if item.get("id") == batch["batch_id"]), None)
    record_exists = record is not None
    if record is not None:
        if record.get("checksum") != batch["checksum"] or record.get("tree_count") != batch["tree_count"]:
            raise MergeError(
                f"El lote {batch['batch_id']} ya fue registrado con otro checksum/tree_count."
            )
        if new_items:
            raise MergeError(
                f"El lote {batch['batch_id']} figura como exportado pero faltan {len(new_items)} aportes en el snapshot."
            )
        record_version = record.get("version")
        if not isinstance(record_version, str) or not record_version:
            raise MergeError(
                f"El registro del lote {batch['batch_id']} no tiene version; no se puede emitir recibo."
            )
        snapshot_version = record_version
        status = "already_merged"
    else:
        if already_present and new_items:
            raise MergeError(
                f"Lote parcialmente presente en el snapshot ({len(already_present)} ya existen, "
                f"{len(new_items)} nuevos); posible mezcla con otro lote, se rechaza."
            )
        status = "already_merged" if already_present else "applicable"
        existing_version = meta.get("version")
        existing_generado = meta.get("generado")
        candidates = [value for value in (existing_version, existing_generado, batch["created_at"][:10]) if isinstance(value, str) and value]
        snapshot_version = max(candidates)

    return {
        "censo_dir": censo_dir,
        "meta": meta,
        "species_entries": species_entries,
        "species_by_name": species_by_name,
        "trees_doc": trees_doc,
        "existing_stats": existing_stats,
        "snapshot": snapshot,
        "batch": batch,
        "new_items": new_items,
        "already_present": already_present,
        "status": status,
        "snapshot_version": snapshot_version,
        "record_exists": record_exists,
    }


def _json_bytes(payload: Any) -> bytes:
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return text.encode("utf-8")


def verify_written_snapshot(
    censo_dir: Path, expected_trees: list[dict[str, Any]], api_dir: Path
) -> None:
    snapshot = cs.load_snapshot(censo_dir)
    if len(snapshot.public_trees) != len(expected_trees):
        raise MergeError("Verificación fallida: conteo de árboles tras el merge no coincide.")
    expected_by_id = {tree["id"]: tree for tree in expected_trees}
    if set(expected_by_id) != {tree["id"] for tree in snapshot.public_trees}:
        raise MergeError("Verificación fallida: IDs tras el merge no coinciden.")
    for tree in snapshot.public_trees:
        if tree != expected_by_id[tree["id"]]:
            raise MergeError(f"Verificación fallida: DTO distinto tras roundtrip para {tree['id']}.")
    index = _loads((api_dir / "index.json").read_text(encoding="utf-8"))
    if index["counts"]["trees"] != len(expected_trees):
        raise MergeError("Verificación fallida: index.json no refleja el total tras el merge.")
    # Rebuild the static API in memory to confirm the generator accepts the snapshot.
    gsa.build_files(censo_dir)


def _sibling(path: Path, label: str, token: str) -> Path:
    return path.parent / f".{path.name}.merge-{label}-{token}"


def _remove_path(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path, ignore_errors=True)
    elif path.exists() or path.is_symlink():
        path.unlink(missing_ok=True)


def _commit_staged(
    pairs: list[tuple[Path, Path]],
    token: str,
    post_commit: Any = None,
) -> None:
    """Swap every staging path into its target; restore all backups on any failure."""
    swapped: list[tuple[Path, Path | None]] = []
    try:
        for staging, target in pairs:
            backup: Path | None = None
            if target.exists() or target.is_symlink():
                backup = _sibling(target, "backup", token)
                _remove_path(backup)
                os.replace(target, backup)
            try:
                os.replace(staging, target)
            except BaseException:
                if backup is not None and backup.exists() and not target.exists():
                    os.replace(backup, target)
                raise
            swapped.append((target, backup))
        if post_commit is not None:
            post_commit()
    except BaseException:
        for target, backup in reversed(swapped):
            _remove_path(target)
            if backup is not None and backup.exists():
                os.replace(backup, target)
        raise
    else:
        for _target, backup in swapped:
            if backup is not None:
                _remove_path(backup)


def _stage_outputs(
    plan: dict[str, Any],
    census_files: dict[str, bytes],
    expected_trees: list[dict[str, Any]],
    staging_censo: Path,
    staging_api: Path,
    staging_catalog: Path,
    staging_openapi: Path,
) -> None:
    censo_dir: Path = plan["censo_dir"]
    shutil.copytree(censo_dir, staging_censo)
    for name, data in census_files.items():
        (staging_censo / name).write_bytes(data)
    staged_snapshot = cs.load_snapshot(staging_censo)
    if {tree["id"]: tree for tree in staged_snapshot.public_trees} != {
        tree["id"]: tree for tree in expected_trees
    }:
        raise MergeError("Verificación fallida: el snapshot preparado no coincide con los DTO esperados.")
    gsa.generate(staging_censo, staging_api)
    staging_catalog.write_bytes(build_worker_catalog.render(staging_censo))
    staging_openapi.write_bytes(build_openapi.render(staging_censo))
    staged_index = _loads((staging_api / "index.json").read_text(encoding="utf-8"))
    if staged_index["counts"]["trees"] != len(expected_trees):
        raise MergeError("Verificación fallida: index.json preparado no refleja el total.")


def apply_merge(
    plan: dict[str, Any],
    api_dir: Path | str | None = None,
    catalog_path: Path | str | None = None,
    openapi_path: Path | str | None = None,
) -> dict[str, Any]:
    censo_dir: Path = plan["censo_dir"]
    api_dir = Path(api_dir) if api_dir else DEFAULT_API_DIR
    catalog_path = Path(catalog_path) if catalog_path else DEFAULT_CATALOG_PATH
    openapi_path = Path(openapi_path) if openapi_path else DEFAULT_OPENAPI_PATH
    batch = plan["batch"]
    snapshot_version = plan["snapshot_version"]
    receipt = {
        "batch_id": batch["batch_id"],
        "checksum": batch["checksum"],
        "tree_count": batch["tree_count"],
        "snapshot_version": snapshot_version,
    }

    if plan["status"] == "already_merged" and plan.get("record_exists"):
        # Batch already registered: true no-op, preserve the original record version and files.
        return receipt

    meta = json.loads(json.dumps(plan["meta"]))
    batches = list((meta.get("aportes") or {}).get("batches") or [])
    record = {
        "id": batch["batch_id"],
        "checksum": batch["checksum"],
        "tree_count": batch["tree_count"],
        "version": snapshot_version,
        "created_at": batch["created_at"],
    }
    batches = [item for item in batches if item.get("id") != batch["batch_id"]]
    batches.append(record)
    batches.sort(key=lambda item: (str(item.get("created_at", "")), str(item.get("id", ""))))

    if plan["status"] == "applicable":
        new_items = plan["new_items"]
        final_trees = list(plan["snapshot"].public_trees) + list(new_items)
        species_entries = cs.recompute_species_entries(plan["species_entries"], final_trees)
        new_trees_doc = cs.encode_compact_v2(plan["trees_doc"], new_items)
        species_by_name = {entry["name"]: entry for entry in species_entries}
        decoded_again = cs.decode_public_trees(new_trees_doc, species_by_name)
        expected_sorted = sorted(final_trees, key=lambda tree: tree["id"])
        if decoded_again != expected_sorted:
            raise MergeError("El snapshot v2 codificado no reconstruye exactamente los DTO esperados.")
        stats = cs.recompute_stats(final_trees, species_entries, plan["existing_stats"])
        species_doc = {
            key: value
            for key, value in _loads((censo_dir / "species.json").read_text(encoding="utf-8")).items()
            if key != "species"
        }
        species_doc["species"] = species_entries

        meta["version"] = snapshot_version
        existing_generado = meta.get("generado")
        meta["generado"] = (
            existing_generado
            if isinstance(existing_generado, str) and existing_generado > snapshot_version
            else snapshot_version
        )
        meta["conteos"] = {
            "total": len(final_trees),
            "identificados": sum(1 for tree in final_trees if tree["sp"] != cs.UNIDENTIFIED),
            "sinIdentificar": sum(1 for tree in final_trees if tree["sp"] == cs.UNIDENTIFIED),
            "especies": len(species_entries),
        }
        aportes = dict(meta.get("aportes") or {})
        aportes["aprobados"] = sum(
            1 for tree in final_trees if tree.get("source") == "aporte_ciudadano"
        )
        previous_export = aportes.get("ultimoExport")
        created_at = batch["created_at"]
        aportes["ultimoExport"] = (
            max(previous_export, created_at) if isinstance(previous_export, str) else created_at
        )
        aportes["batches"] = batches
        meta["aportes"] = aportes
        census_files = {
            "trees.json": _json_bytes(new_trees_doc),
            "species.json": _json_bytes(species_doc),
            "stats.json": _json_bytes(stats),
            "meta.json": _json_bytes(meta),
        }
        expected_trees = final_trees
    else:
        # All items already present but batch was not recorded: only update meta (non-rewinding).
        aportes = dict(meta.get("aportes") or {})
        aportes["batches"] = batches
        meta["aportes"] = aportes
        existing_version = meta.get("version")
        existing_generado = meta.get("generado")
        candidates = [
            value
            for value in (existing_version, existing_generado, snapshot_version)
            if isinstance(value, str) and value
        ]
        new_version = max(candidates)
        meta["version"] = new_version
        meta["generado"] = new_version
        census_files = {"meta.json": _json_bytes(meta)}
        expected_trees = plan["snapshot"].public_trees

    token = f"{os.getpid()}-{uuid.uuid4().hex[:8]}"
    staging_censo = _sibling(censo_dir, "staging", token)
    staging_api = _sibling(api_dir, "staging", token)
    staging_catalog = _sibling(catalog_path, "staging", token)
    staging_openapi = _sibling(openapi_path, "staging", token)
    staging_catalog.parent.mkdir(parents=True, exist_ok=True)
    staging_openapi.parent.mkdir(parents=True, exist_ok=True)
    try:
        _stage_outputs(
            plan,
            census_files,
            expected_trees,
            staging_censo,
            staging_api,
            staging_catalog,
            staging_openapi,
        )
        pairs = [
            (staging_censo, censo_dir),
            (staging_api, api_dir),
            (staging_catalog, catalog_path),
            (staging_openapi, openapi_path),
        ]
        _commit_staged(
            pairs,
            token,
            post_commit=lambda: verify_written_snapshot(censo_dir, expected_trees, api_dir),
        )
    finally:
        for leftover in (staging_censo, staging_api, staging_catalog, staging_openapi):
            _remove_path(leftover)
    return receipt


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batch", required=True, help="NDJSON exportado por GET /api/v1/admin/export")
    parser.add_argument("--censo-dir", default=str(DEFAULT_CENSO_DIR))
    parser.add_argument("--api-dir", default=str(DEFAULT_API_DIR))
    parser.add_argument("--catalog", default=str(DEFAULT_CATALOG_PATH))
    parser.add_argument("--openapi", default=str(DEFAULT_OPENAPI_PATH))
    parser.add_argument("--check", action="store_true", help="Validar sin escribir")
    args = parser.parse_args(argv)
    try:
        plan = plan_merge(args.batch, args.censo_dir)
        batch = plan["batch"]
        if args.check:
            print(
                json.dumps(
                    {
                        "batch_id": batch["batch_id"],
                        "checksum": batch["checksum"],
                        "tree_count": batch["tree_count"],
                        "status": plan["status"],
                        "snapshot_version": plan["snapshot_version"],
                    },
                    ensure_ascii=False,
                )
            )
            return 0
        receipt = apply_merge(plan, args.api_dir, args.catalog, args.openapi)
        print(json.dumps(receipt, ensure_ascii=False))
        return 0
    except MergeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
