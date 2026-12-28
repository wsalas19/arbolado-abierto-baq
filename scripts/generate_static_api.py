"""Generate the static read API under public/api/v1/ from public/censo/.

Usage:
  python scripts/generate_static_api.py           # regenerate public/api/v1/
  python scripts/generate_static_api.py --check   # verify committed output matches (exit 1 on drift)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from census_snapshot import (  # noqa: E402
    EMPTY_BARRIO_SLUG,
    GRID_DEGREES,
    GRID_FORMULA,
    UNIDENTIFIED,
    Snapshot,
    barrio_slug,
    cell_for,
    load_snapshot,
    normalize_barrio,
)

ROOT = SCRIPTS_DIR.parent
DEFAULT_CENSO_DIR = ROOT / "public" / "censo"
DEFAULT_OUT_DIR = ROOT / "public" / "api" / "v1"

SPECIES_INDEX_FIELDS = ("name", "slug", "common", "family", "form", "abundance")

SPECIES_SLUG_RE = re.compile(r"^[a-z0-9]+(?:_[a-z0-9]+)*$")
BARRIO_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
EMPTY_BARRIO_SLUG = "sin_barrio"


def validate_species_slug(slug: Any, source: str = "") -> str:
    if not isinstance(slug, str) or not SPECIES_SLUG_RE.fullmatch(slug):
        raise ValueError(f"Slug de especie inválido {slug!r} ({source})")
    return slug


def validate_barrio_slug(slug: Any, source: str = "") -> str:
    if not isinstance(slug, str):
        raise ValueError(f"Slug de barrio inválido {slug!r} ({source})")
    if slug == EMPTY_BARRIO_SLUG or BARRIO_SLUG_RE.fullmatch(slug):
        return slug
    raise ValueError(f"Slug de barrio inválido {slug!r} ({source})")


def _validate_relpath(relpath: str) -> None:
    if not relpath or relpath.startswith("/") or "\\" in relpath:
        raise ValueError(f"Ruta de artefacto inválida: {relpath!r}")
    parts = relpath.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError(f"Ruta de artefacto inválida: {relpath!r}")


def json_bytes(payload: Any) -> bytes:
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return (text + "\n").encode("utf-8")


def _species_sort_key(entry: dict[str, Any]) -> tuple[int, str]:
    return (-int(entry["abundance"]), entry["name"])


def _build_species_files(snapshot: Snapshot) -> tuple[dict[str, bytes], list[dict[str, Any]]]:
    files: dict[str, bytes] = {}
    by_species: dict[str, list[dict[str, Any]]] = {}
    for tree in snapshot.public_trees:
        if tree["sp"] in snapshot.species_by_name:
            by_species.setdefault(tree["sp"], []).append(tree)

    seen_slugs: dict[str, str] = {}
    summaries: list[dict[str, Any]] = []
    for entry in sorted(snapshot.species_entries, key=_species_sort_key):
        name = entry["name"]
        slug = validate_species_slug(entry.get("slug"), f"especie {name!r}")
        if slug == EMPTY_BARRIO_SLUG:
            raise ValueError(f"El slug de especie {slug!r} está reservado para barrios")
        if slug in seen_slugs:
            raise ValueError(f"Slug de especie duplicado {slug!r}: {seen_slugs[slug]!r} y {name!r}")
        seen_slugs[slug] = name
        trees = by_species.get(name, [])
        abundance = int(entry["abundance"])
        if abundance != len(trees):
            raise ValueError(
                f"abundance de {name!r} ({abundance}) no coincide con árboles encontrados ({len(trees)})"
            )
        files[f"species/{slug}.json"] = json_bytes(
            {"version": snapshot.version, "species": entry, "count": len(trees), "trees": trees}
        )
        summary = {field: entry.get(field) for field in SPECIES_INDEX_FIELDS}
        summaries.append(summary)

    files["species/index.json"] = json_bytes(
        {"version": snapshot.version, "count": len(summaries), "species": summaries}
    )
    return files, summaries


def _build_barrio_files(
    snapshot: Snapshot, species_slugs: set[str]
) -> tuple[dict[str, bytes], list[dict[str, Any]]]:
    files: dict[str, bytes] = {}
    by_name: dict[str, list[dict[str, Any]]] = {}
    for tree in snapshot.public_trees:
        by_name.setdefault(tree["barrio"], []).append(tree)

    slug_to_name: dict[str, str] = {}
    for name in by_name:
        slug = validate_barrio_slug(barrio_slug(name), f"barrio {name!r}")
        if slug in slug_to_name and slug_to_name[slug] != name:
            raise ValueError(
                f"Colisión de slug de barrio {slug!r}: {slug_to_name[slug]!r} y {name!r}"
            )
        if slug in species_slugs:
            raise ValueError(f"El slug de barrio {slug!r} colisiona con una especie")
        slug_to_name[slug] = name

    summaries: list[dict[str, Any]] = []
    for name, trees in sorted(by_name.items(), key=lambda item: (-len(item[1]), item[0])):
        slug = validate_barrio_slug(barrio_slug(name), f"barrio {name!r}")
        barrio = {"name": name, "slug": slug, "count": len(trees)}
        files[f"barrios/{slug}.json"] = json_bytes(
            {"version": snapshot.version, "barrio": barrio, "trees": trees}
        )
        summaries.append(barrio)
    return files, summaries


def build_files(censo_dir: Path | str = DEFAULT_CENSO_DIR) -> dict[str, bytes]:
    censo_dir = Path(censo_dir)
    snapshot = load_snapshot(censo_dir)
    version = snapshot.version
    trees = snapshot.public_trees

    files, species_summaries = _build_species_files(snapshot)
    species_slugs = {summary["slug"] for summary in species_summaries}
    barrio_files, barrio_summaries = _build_barrio_files(snapshot, species_slugs)
    files.update(barrio_files)

    cells: dict[str, list[dict[str, Any]]] = {}
    for tree in trees:
        cells.setdefault(cell_for(tree["lat"], tree["lon"]), []).append(tree)
    cell_counts: dict[str, int] = {}
    for cell in sorted(cells):
        if not re.fullmatch(r"-?[0-9]+_-?[0-9]+", cell):
            raise ValueError(f"Identificador de celda inválido: {cell!r}")
        cell_trees = cells[cell]
        files[f"tiles/{cell}.json"] = json_bytes(
            {"version": version, "cell": cell, "count": len(cell_trees), "trees": cell_trees}
        )
        cell_counts[cell] = len(cell_trees)

    unidentified = sum(1 for tree in trees if tree["sp"] == UNIDENTIFIED)
    identified = len(trees) - unidentified

    index_payload = {
        "api": "v1",
        "version": version,
        "counts": {
            "trees": len(trees),
            "identified": identified,
            "unidentified": unidentified,
            "species": len(snapshot.species_entries),
        },
        "grid": {"degrees": GRID_DEGREES, "formula": GRID_FORMULA},
        "cells": cell_counts,
        "species": [
            {"name": s["name"], "slug": s["slug"], "count": int(s["abundance"])}
            for s in species_summaries
        ],
        "barrios": barrio_summaries,
        "endpoints": {
            "tiles": "/api/v1/tiles/{cell}.json",
            "species": "/api/v1/species/{slug}.json",
            "barrios": "/api/v1/barrios/{slug}.json",
            "additions": "/api/v1/additions",
            "openapi": "/api/openapi.json",
        },
    }
    files["index.json"] = json_bytes(index_payload)

    files["meta.json"] = (censo_dir / "meta.json").read_bytes()
    files["stats.json"] = (censo_dir / "stats.json").read_bytes()
    return files


def _write_files(files: dict[str, bytes], target: Path) -> None:
    root = target.resolve()
    for relpath in sorted(files):
        _validate_relpath(relpath)
        path = (target / relpath).resolve()
        if root not in path.parents:
            raise ValueError(f"Ruta fuera del directorio de salida: {relpath!r}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(files[relpath])


def replace_dir(staging: Path, target: Path) -> None:
    """Replace `target` with `staging`, restoring the backup on failure."""
    backup: Path | None = None
    if target.exists():
        backup = target.parent / f".{target.name}.old-{uuid.uuid4().hex[:8]}"
        os.replace(target, backup)
    try:
        os.replace(staging, target)
    except Exception:
        if backup is not None and backup.exists():
            os.replace(backup, target)
        raise
    if backup is not None:
        shutil.rmtree(backup, ignore_errors=True)


def generate(censo_dir: Path | str = DEFAULT_CENSO_DIR, out_dir: Path | str = DEFAULT_OUT_DIR) -> dict[str, Any]:
    censo_dir = Path(censo_dir)
    out_dir = Path(out_dir)
    files = build_files(censo_dir)
    out_dir.parent.mkdir(parents=True, exist_ok=True)
    staging = out_dir.parent / f".{out_dir.name}.staging-{os.getpid()}-{uuid.uuid4().hex[:8]}"
    try:
        staging.mkdir(parents=True)
        _write_files(files, staging)
        replace_dir(staging, out_dir)
    except Exception:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        raise
    return summarize(files)


def summarize(files: dict[str, bytes]) -> dict[str, Any]:
    tiles = {path: len(data) for path, data in files.items() if path.startswith("tiles/")}
    species = {path: len(data) for path, data in files.items() if path.startswith("species/")}
    barrios = {path: len(data) for path, data in files.items() if path.startswith("barrios/")}
    max_tile = max(tiles.items(), key=lambda item: item[1])
    return {
        "files": len(files),
        "tiles": len(tiles),
        "species_files": len(species) - 1,
        "barrios": len(barrios),
        "total_bytes": sum(len(data) for data in files.values()),
        "index_bytes": len(files["index.json"]),
        "species_index_bytes": len(files["species/index.json"]),
        "max_tile": {"path": max_tile[0], "bytes": max_tile[1]},
        "max_species_bytes": max(species.values()),
        "max_barrio_bytes": max(barrios.values()),
    }


def _list_files(directory: Path) -> dict[str, Path]:
    if not directory.exists():
        return {}
    return {
        path.relative_to(directory).as_posix(): path
        for path in directory.rglob("*")
        if path.is_file()
    }


def compare_dirs(generated: Path, committed: Path) -> tuple[bool, dict[str, list[str]]]:
    generated_files = _list_files(generated)
    committed_files = _list_files(committed)
    missing = sorted(set(generated_files) - set(committed_files))
    extra = sorted(set(committed_files) - set(generated_files))
    differing = sorted(
        relpath
        for relpath in set(generated_files) & set(committed_files)
        if generated_files[relpath].read_bytes() != committed_files[relpath].read_bytes()
    )
    ok = not (missing or extra or differing)
    return ok, {"missing": missing, "extra": extra, "differing": differing}


def check(censo_dir: Path | str = DEFAULT_CENSO_DIR, out_dir: Path | str = DEFAULT_OUT_DIR) -> int:
    censo_dir = Path(censo_dir)
    out_dir = Path(out_dir)
    with tempfile.TemporaryDirectory(prefix="static-api-check-") as tmp:
        temp_out = Path(tmp) / "v1"
        temp_out.mkdir(parents=True)
        files = build_files(censo_dir)
        _write_files(files, temp_out)
        ok, diffs = compare_dirs(temp_out, out_dir)
    if ok:
        print(f"OK: {len(files)} files in {out_dir} match the census snapshot")
        return 0
    counts = {key: len(value) for key, value in diffs.items()}
    print(f"DRIFT: static API at {out_dir} does not match the census snapshot {counts}")
    for key in ("missing", "extra", "differing"):
        for relpath in diffs[key][:20]:
            print(f"  {key}: {relpath}")
        if len(diffs[key]) > 20:
            print(f"  ... {len(diffs[key]) - 20} more {key}")
    return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare generated output with --out")
    parser.add_argument("--censo-dir", default=str(DEFAULT_CENSO_DIR))
    parser.add_argument("--out", default=str(DEFAULT_OUT_DIR))
    args = parser.parse_args(argv)

    if args.check:
        return check(args.censo_dir, args.out)
    summary = generate(args.censo_dir, args.out)
    print(
        "Generated static API: "
        f"{summary['files']} files ({summary['tiles']} tiles, {summary['species_files']} species, "
        f"{summary['barrios']} barrios), total {summary['total_bytes'] / (1024 * 1024):.2f} MiB"
    )
    print(
        f"index.json {summary['index_bytes'] / 1024:.1f} KB; max tile "
        f"{summary['max_tile']['path']} {summary['max_tile']['bytes'] / 1024:.1f} KB; "
        f"max species {summary['max_species_bytes'] / 1024:.1f} KB; "
        f"max barrio {summary['max_barrio_bytes'] / 1024:.1f} KB"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
