"""Shared helpers to decode the census snapshot (compact v1 / forward-compatible v2)
into public tree records for the static API and future export tooling.
"""

from __future__ import annotations

import json
import math
import re
import statistics
import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

GRID_DEGREES = 0.0025
GRID_FORMULA = "floor(lat/0.0025)_floor(lon/0.0025)"
UNIDENTIFIED = "Sin identificar"
DEFAULT_VERSION_FIELD = "generado"

SOURCE_BY_PREFIX = {
    "BAQ": "barrio_abajo_2023",
    "BV": "barranquilla_verde_2026",
    "AP": "aporte_ciudadano",
}
VALID_SOURCES = frozenset(SOURCE_BY_PREFIX.values())
VALID_ORIGINS = frozenset({"Native", "Exotic", "Unknown"})
VALID_FORMS = frozenset({"Tree", "Palm", "Shrub", "Grass"})
VALID_RIESGO = frozenset({"ninguno", "moderado", "severo", "sin_dato"})
VALID_ESTADO = frozenset({"Sano", "Parcialmente seco", "Seco o muerto", "Sin dato"})

EMPTY_ESTADO = "Sin dato"
EMPTY_RIESGO = "sin_dato"
EMPTY_EMPL = "Sin dato"
EMPTY_BARRIO = "Sin barrio"
EMPTY_BARRIO_SLUG = "sin_barrio"

# v2 additive arrays over the compact v1 tree document.
V2_DICT_FIELDS = ("cn", "family", "form", "origin", "source", "submission_id")
V2_ARRAY_FIELDS = ("cn", "family", "form", "origin", "source", "submission_id")


def cell_for(lat: float, lon: float) -> str:
    return f"{math.floor(lat / GRID_DEGREES)}_{math.floor(lon / GRID_DEGREES)}"


def slugify(text: str) -> str:
    normalized = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "-", normalized.lower()).strip("-")


def barrio_slug(name: str) -> str:
    if not name or not name.strip() or name.strip() == EMPTY_BARRIO:
        return EMPTY_BARRIO_SLUG
    slug = slugify(name)
    return slug or EMPTY_BARRIO_SLUG


def normalize_estado(value: str | None) -> str:
    return value if value else EMPTY_ESTADO


def normalize_riesgo(value: str | None) -> str:
    value = value if value else EMPTY_RIESGO
    if value not in VALID_RIESGO:
        raise ValueError(f"Valor de riesgo desconocido: {value!r}")
    return value


def normalize_empl(value: str | None) -> str:
    return value if value else EMPTY_EMPL


def normalize_barrio(value: str | None) -> str:
    return value if value and value.strip() else EMPTY_BARRIO


def source_for(tree_id: str, explicit: str | None = None) -> str:
    prefix = tree_id.split("-", 1)[0]
    try:
        derived = SOURCE_BY_PREFIX[prefix]
    except KeyError as exc:
        raise ValueError(f"Prefijo de ID desconocido en {tree_id!r}") from exc
    if explicit is not None and explicit != "":
        if explicit not in VALID_SOURCES:
            raise ValueError(f"source desconocido para {tree_id!r}: {explicit!r}")
        if explicit != derived:
            raise ValueError(
                f"source {explicit!r} no coincide con el prefijo de ID en {tree_id!r} "
                f"(esperado {derived!r})"
            )
    return derived


def _decode_value(raw: Any, dictionary: dict[str, Any], field: str) -> Any:
    table = dictionary.get(field)
    if isinstance(table, list):
        if raw is None:
            return None
        if not isinstance(raw, int) or isinstance(raw, bool) or raw < 0 or raw >= len(table):
            raise ValueError(f"Índice {raw!r} fuera de dict.{field}")
        return table[raw]
    return raw


def _check_vector_lengths(doc: dict[str, Any], count: int) -> None:
    keys = ["lat", "lon", "id", "sp", "h", "dbh", "trunk", "estado", "riesgo", "empl", "barrio"]
    keys.extend(field for field in V2_ARRAY_FIELDS if field in doc)
    for key in keys:
        values = doc.get(key)
        if not isinstance(values, list):
            raise ValueError(f"Falta el arreglo {key!r} en trees.json")
        if len(values) != count:
            raise ValueError(
                f"El arreglo {key!r} tiene {len(values)} elementos, se esperaban {count}"
            )


def decode_public_trees(
    trees_doc: dict[str, Any], species_by_name: dict[str, dict[str, Any]]
) -> list[dict[str, Any]]:
    """Decode compact v1/v2 trees.json into PublicTree dicts ordered by ID."""
    count = trees_doc.get("count")
    if not isinstance(count, int) or isinstance(count, bool):
        raise ValueError("trees.json no tiene un count entero")
    _check_vector_lengths(trees_doc, count)

    dictionary = trees_doc.get("dict") or {}
    has_v2 = {field: isinstance(dictionary.get(field), list) and field in trees_doc
              for field in V2_DICT_FIELDS}
    for field in V2_ARRAY_FIELDS:
        if field in trees_doc and not has_v2[field] and field not in ("submission_id",):
            raise ValueError(f"trees.json trae el arreglo v2 {field!r} sin dict.{field}")

    trees: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for i in range(count):
        tree_id = trees_doc["id"][i]
        if not isinstance(tree_id, str) or not tree_id:
            raise ValueError(f"ID inválido en posición {i}")
        if tree_id in seen_ids:
            raise ValueError(f"ID duplicado en trees.json: {tree_id!r}")
        seen_ids.add(tree_id)
        sp_name = _decode_value(trees_doc["sp"][i], dictionary, "sp")
        if not isinstance(sp_name, str) or not sp_name:
            raise ValueError(f"Especie inválida en {tree_id!r}")
        entry = species_by_name.get(sp_name)
        if entry is None and sp_name != UNIDENTIFIED:
            raise ValueError(
                f"Especie desconocida en {tree_id!r}: {sp_name!r} (no está en species.json)"
            )

        if entry is None:
            cn, family, form, origin = UNIDENTIFIED, None, "Tree", "Unknown"
        else:
            cn = entry.get("common") or sp_name
            family = entry.get("family") or None
            form = entry.get("form") or "Tree"
            origin = entry.get("origin") or "Unknown"

        if entry is not None:
            if has_v2["cn"]:
                override = _decode_value(trees_doc["cn"][i], dictionary, "cn")
                if override:
                    cn = override
            if has_v2["family"]:
                override = _decode_value(trees_doc["family"][i], dictionary, "family")
                if override is not None:
                    family = override or None
            if has_v2["form"]:
                override = _decode_value(trees_doc["form"][i], dictionary, "form")
                if override:
                    form = override
            if has_v2["origin"]:
                override = _decode_value(trees_doc["origin"][i], dictionary, "origin")
                if override:
                    origin = override
        elif has_v2["form"]:
            override = _decode_value(trees_doc["form"][i], dictionary, "form")
            if override:
                form = override
        if origin not in VALID_ORIGINS:
            raise ValueError(f"origin inválido para {tree_id!r}: {origin!r}")
        if form not in VALID_FORMS:
            raise ValueError(f"form inválido para {tree_id!r}: {form!r}")

        explicit_source = None
        if has_v2["source"]:
            explicit_source = _decode_value(trees_doc["source"][i], dictionary, "source")
        source = source_for(tree_id, explicit_source)

        submission_id = None
        if "submission_id" in trees_doc:
            if has_v2["submission_id"]:
                submission_id = _decode_value(
                    trees_doc["submission_id"][i], dictionary, "submission_id"
                )
            else:
                submission_id = trees_doc["submission_id"][i]
            if submission_id == "":
                submission_id = None
            if submission_id is not None and not isinstance(submission_id, str):
                raise ValueError(f"submission_id inválido para {tree_id!r}: {submission_id!r}")

        if source == "aporte_ciudadano":
            if not submission_id:
                raise ValueError(
                    f"Aporte ciudadano {tree_id!r} sin submission_id (obligatorio)"
                )
        elif submission_id is not None:
            raise ValueError(
                f"Registro base {tree_id!r} no debe tener submission_id: {submission_id!r}"
            )

        estado = normalize_estado(_decode_value(trees_doc["estado"][i], dictionary, "estado"))
        if estado not in VALID_ESTADO:
            raise ValueError(f"estado inválido para {tree_id!r}: {estado!r}")
        riesgo = normalize_riesgo(_decode_value(trees_doc["riesgo"][i], dictionary, "riesgo"))
        empl = normalize_empl(_decode_value(trees_doc["empl"][i], dictionary, "empl"))
        barrio = normalize_barrio(_decode_value(trees_doc["barrio"][i], dictionary, "barrio"))

        public_tree: dict[str, Any] = {
            "id": tree_id,
            "lat": trees_doc["lat"][i],
            "lon": trees_doc["lon"][i],
            "sp": sp_name,
            "cn": cn,
            "family": family,
            "form": form,
            "origin": origin,
            "h": trees_doc["h"][i],
            "dbh": trees_doc["dbh"][i],
            "trunk": trees_doc["trunk"][i],
            "estado": estado,
            "riesgo": riesgo,
            "empl": empl,
            "barrio": barrio,
            "source": source,
        }
        if source == "aporte_ciudadano":
            public_tree["submission_id"] = submission_id
        trees.append(public_tree)

    trees.sort(key=lambda tree: tree["id"])
    return trees


@dataclass(frozen=True)
class Snapshot:
    version: str
    public_trees: list[dict[str, Any]]
    species_entries: list[dict[str, Any]]
    species_by_name: dict[str, dict[str, Any]]


def _read_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def load_snapshot(censo_dir: Path | str) -> Snapshot:
    censo_dir = Path(censo_dir)
    meta = _read_json(censo_dir / "meta.json")
    species_doc = _read_json(censo_dir / "species.json")
    trees_doc = _read_json(censo_dir / "trees.json")

    species_entries = species_doc.get("species")
    if not isinstance(species_entries, list):
        raise ValueError("species.json no tiene la lista 'species'")
    species_by_name: dict[str, dict[str, Any]] = {}
    for entry in species_entries:
        name = entry.get("name")
        if not isinstance(name, str) or not name:
            raise ValueError(f"Entrada de especie sin nombre: {entry!r}")
        if name in species_by_name:
            raise ValueError(f"Especie duplicada en species.json: {name!r}")
        species_by_name[name] = entry

    version = meta.get("version") or meta.get(DEFAULT_VERSION_FIELD)
    if not isinstance(version, str) or not version:
        raise ValueError("meta.json no tiene 'version' ni 'generado'")

    public_trees = decode_public_trees(trees_doc, species_by_name)
    return Snapshot(
        version=version,
        public_trees=public_trees,
        species_entries=species_entries,
        species_by_name=species_by_name,
    )


def _dict_index(table: list[Any], value: Any) -> int:
    try:
        return table.index(value)
    except ValueError:
        table.append(value)
        return len(table) - 1


def encode_compact_v2(existing_doc: dict[str, Any], new_trees: list[dict[str, Any]]) -> dict[str, Any]:
    """Append citizen additions to a compact v1/v2 trees document as v2.

    Existing legacy arrays and values stay untouched; v2 additive arrays get
    ``None`` for base records and explicit indices for the appended additions.
    """
    out: dict[str, Any] = {key: value for key, value in existing_doc.items() if key not in ("dict", "count")}
    for key in ("lat", "lon", "id", "sp", "h", "dbh", "trunk", "estado", "riesgo", "empl", "barrio"):
        out[key] = list(existing_doc[key])
    count = int(existing_doc["count"])
    dictionary = {key: list(values) for key, values in existing_doc["dict"].items()}
    for field in V2_DICT_FIELDS:
        dictionary.setdefault(field, [])
        if field in existing_doc:
            out[field] = list(existing_doc[field])
        else:
            out[field] = [None] * count
        if len(out[field]) != count:
            raise ValueError(f"El arreglo v2 {field!r} no coincide con count={count}")

    for tree in new_trees:
        if tree.get("source") != "aporte_ciudadano":
            raise ValueError(f"Solo se agregan aportes ciudadanos: {tree.get('id')!r}")
        submission_id = tree.get("submission_id")
        if not isinstance(submission_id, str) or not submission_id:
            raise ValueError(f"Aporte sin submission_id: {tree.get('id')!r}")
        out["id"].append(tree["id"])
        out["lat"].append(tree["lat"])
        out["lon"].append(tree["lon"])
        out["h"].append(tree.get("h"))
        out["dbh"].append(tree.get("dbh"))
        out["trunk"].append(tree.get("trunk"))
        out["sp"].append(_dict_index(dictionary["sp"], tree["sp"]))
        estado_raw = "" if tree["estado"] == EMPTY_ESTADO else tree["estado"]
        out["estado"].append(_dict_index(dictionary["estado"], estado_raw))
        riesgo_raw = "" if tree["riesgo"] == EMPTY_RIESGO else tree["riesgo"]
        out["riesgo"].append(_dict_index(dictionary["riesgo"], riesgo_raw))
        empl_raw = "" if tree["empl"] == EMPTY_EMPL else tree["empl"]
        out["empl"].append(_dict_index(dictionary["empl"], empl_raw))
        barrio_raw = "" if tree["barrio"] == EMPTY_BARRIO else tree["barrio"]
        out["barrio"].append(_dict_index(dictionary["barrio"], barrio_raw))

        out["cn"].append(_dict_index(dictionary["cn"], tree["cn"]))
        out["family"].append(
            None if tree.get("family") is None else _dict_index(dictionary["family"], tree["family"])
        )
        out["form"].append(_dict_index(dictionary["form"], tree["form"]))
        out["origin"].append(_dict_index(dictionary["origin"], tree["origin"]))
        out["source"].append(_dict_index(dictionary["source"], tree["source"]))
        out["submission_id"].append(_dict_index(dictionary["submission_id"], submission_id))
        count += 1

    out["count"] = count
    out["dict"] = dictionary
    return out


def recompute_stats(
    public_trees: list[dict[str, Any]],
    species_entries: list[dict[str, Any]],
    existing_stats: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Recompute stats.json from the decoded snapshot, matching the ETL shape."""
    species_by_name = {entry["name"]: entry for entry in species_entries}
    unidentified = sum(1 for tree in public_trees if tree["sp"] == UNIDENTIFIED)
    identified = len(public_trees) - unidentified
    for tree in public_trees:
        if tree["sp"] != UNIDENTIFIED and tree["sp"] not in species_by_name:
            raise ValueError(f"Especie fuera de species.json: {tree['sp']!r}")

    heights = [tree["h"] for tree in public_trees if isinstance(tree["h"], (int, float))]
    dbhs = [tree["dbh"] for tree in public_trees if isinstance(tree["dbh"], (int, float))]
    coords = Counter((tree["lat"], tree["lon"]) for tree in public_trees)
    duplicate_groups = [count for count in coords.values() if count > 1]

    sorted_species = sorted(
        species_entries, key=lambda entry: (-int(entry["abundance"]), entry["name"])
    )
    base_fuentes = {
        key: value
        for key, value in ((existing_stats or {}).get("fuentes") or {}).items()
        if key != "aporte_ciudadano"
    }
    base_fuentes["aporte_ciudadano"] = sum(
        1 for tree in public_trees if tree["source"] == "aporte_ciudadano"
    )

    return {
        "fuente": (existing_stats or {}).get("fuente", "Censo total de Arbolado Abierto BAQ"),
        "individuals": len(public_trees),
        "identified": identified,
        "unidentified": unidentified,
        "species": len(species_entries),
        "genera": len({entry["genus"] for entry in species_entries if entry.get("genus")}),
        "families": len({entry["family"] for entry in species_entries if entry.get("family")}),
        "native": sum(1 for entry in species_entries if entry.get("origin") == "Native"),
        "exotic": sum(1 for entry in species_entries if entry.get("origin") == "Exotic"),
        "forms": dict(Counter(tree["form"] for tree in public_trees)),
        "estado": dict(Counter(tree["estado"] for tree in public_trees)),
        "riesgo": dict(Counter(tree["riesgo"] for tree in public_trees)),
        "emplazamiento": dict(Counter(tree["empl"] for tree in public_trees)),
        "altura": {
            "min": min(heights) if heights else None,
            "max": max(heights) if heights else None,
            "mediana": statistics.median(heights) if heights else None,
        },
        "dap": {
            "registros": len(dbhs),
            "min": min(dbhs) if dbhs else None,
            "max": max(dbhs) if dbhs else None,
            "mediana": statistics.median(dbhs) if dbhs else None,
        },
        "coordenadasDuplicadas": {
            "grupos": len(duplicate_groups),
            "arboles": sum(duplicate_groups),
            "maxGrupo": max(duplicate_groups) if duplicate_groups else 0,
        },
        "fuentes": base_fuentes,
        "topSpecies": [
            {
                "name": entry["name"],
                "common": entry["common"],
                "count": int(entry["abundance"]),
                "form": entry["form"],
            }
            for entry in sorted_species[:12]
        ],
    }


def recompute_species_entries(
    species_entries: list[dict[str, Any]], public_trees: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    counts = Counter(tree["sp"] for tree in public_trees)
    updated: list[dict[str, Any]] = []
    for entry in species_entries:
        copy = dict(entry)
        copy["abundance"] = int(counts.get(entry["name"], 0))
        updated.append(copy)
    updated.sort(key=lambda entry: (-int(entry["abundance"]), entry["name"]))
    return updated
