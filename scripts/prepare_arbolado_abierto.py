"""ETL del censo total de Arbolado Abierto BAQ.

Unifica el censo 2023 de Barrio Abajo y el censo 2026 de Barranquilla Verde en un solo
registro y catálogo de especies, sin separar capas por fuente.

Entradas:
  data/processed/barrio_abajo_2023/{barrio_abajo_trees.geojson, species.json}
  data/raw/barranquilla_verde/{capas.json, fase*_arboles_v*.json}
Salidas:
  public/censo/trees.json      registro compacto columnar (todos los árboles)
  public/censo/species.json    catálogo único de especies identificadas
  public/censo/stats.json      resumen del censo total
  public/censo/meta.json       procedencia y conteos
  public/context/mask_fuera_cobertura.geojson
  data/processed/censo/arbolado_abierto.jsonl (registro normalizado completo, insumo DB)

Run: uv run --with shapely --no-project python scripts/prepare_arbolado_abierto.py
"""

from __future__ import annotations

import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

from shapely.geometry import box, mapping, shape

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
sys.path.insert(0, str(SCRIPTS))
import prepare_bv_trees as bv  # noqa: E402

LEGACY = ROOT / "data" / "processed" / "barrio_abajo_2023"
RAW_BV = ROOT / "data" / "raw" / "barranquilla_verde"
OUT = ROOT / "public" / "censo"
OUT.mkdir(parents=True, exist_ok=True)
MASK_OUT = ROOT / "public" / "context" / "mask_fuera_cobertura.geojson"
PROCESSED = ROOT / "data" / "processed" / "censo"
PROCESSED.mkdir(parents=True, exist_ok=True)

BAD_COMMONS = {"Plantas", "dicots"}


def common_for(canon: str, legacy_by_name: dict, fallback: str | None = None) -> str:
    if canon in bv.COMMON_NAMES:
        return bv.COMMON_NAMES[canon]
    legacy = legacy_by_name.get(canon)
    if legacy and legacy.get("common") and legacy["common"] not in BAD_COMMONS:
        return legacy["common"]
    if fallback and fallback.strip():
        return fallback.strip()
    return canon


def main():
    legacy_species_raw = json.loads((LEGACY / "species.json").read_text(encoding="utf-8"))["species"]
    legacy_trees = json.loads((LEGACY / "barrio_abajo_trees.geojson").read_text(encoding="utf-8"))["features"]

    legacy_by_name: dict[str, dict] = {}
    for entry in legacy_species_raw:
        canon, _ = bv.canonical_species(entry["name"])
        item = {**entry, "name": canon}
        legacy_by_name[canon] = item

    capas = json.loads((RAW_BV / "capas.json").read_text(encoding="utf-8"))
    bv_city, _bv_inside, phase_info = bv.normalize_records(capas)
    bv.enrich(bv_city, legacy_by_name)

    records: list[dict] = []

    # Censo 2023 de Barrio Abajo (puntos + DAP, troncos, sector/manzana)
    for feature in legacy_trees:
        props = feature.properties if hasattr(feature, "properties") else feature["properties"]
        lon, lat = feature["geometry"]["coordinates"]
        canon, _ = bv.canonical_species(props.get("sp") or "")
        legacy = legacy_by_name.get(canon)
        rec = {
            "sp": canon,
            "cn": common_for(canon, legacy_by_name, props.get("cn")),
            "family": bv.title_family(props.get("family")) or (legacy or {}).get("family"),
            "form": (legacy or {}).get("form") or props.get("form") or "Tree",
            "origin": (legacy or {}).get("origin") or props.get("origin") or "Unknown",
            "h": props.get("h"),
            "dbh": props.get("dbh"),
            "trunk": props.get("trunk"),
            "estado": "",
            "riesgo": "",
            "emplazamiento": "",
            "barrio": "BARRIO ABAJO",
            "codigo": "BQ_NCH_BABJ",
            "concepto": [],
            "fecha": "2023",
            "lat": round(float(lat), 7),
            "lon": round(float(lon), 7),
            "sector": props.get("sector"),
            "manzana": props.get("manzana"),
            "id": f"BAQ-{props.get('id')}",
            "source": "barrio_abajo_2023",
        }
        records.append(rec)

    # Censo 2026 de Barranquilla Verde (fases 1 y 2)
    for r in bv_city:
        existing = legacy_by_name.get(r["sp"])
        rec = {
            "sp": r["sp"],
            "cn": common_for(r["sp"], legacy_by_name, r.get("cn")),
            "family": r.get("family") or (existing or {}).get("family"),
            "form": r.get("form") or (existing or {}).get("form") or "Tree",
            "origin": (existing or {}).get("origin") or "Unknown",
            "h": r.get("altura"),
            "dbh": None,
            "trunk": None,
            "estado": r.get("estado") or "",
            "riesgo": bv.risk_level(r.get("riesgo")),
            "emplazamiento": r.get("emplazamiento") or "",
            "barrio": r.get("barrio") or "",
            "codigo": r.get("codigo") or "",
            "concepto": r.get("concepto") or [],
            "fecha": r.get("fecha") or "",
            "lat": round(float(r["lat"]), 7),
            "lon": round(float(r["lon"]), 7),
            "sector": None,
            "manzana": None,
            "id": f"BV-{r['fase']}-{r['n']:05d}",
            "source": "barranquilla_verde_2026",
        }
        records.append(rec)

    # Unified species metadata: 2023 catalogue traits/services + BV derived fields.
    derived: dict[str, dict] = {}
    for r in records:
        if r["sp"] == "Sin identificar":
            continue
        d = derived.setdefault(r["sp"], {"family": None, "form": r["form"], "genus": None})
        if d["family"] is None and r["family"]:
            d["family"] = r["family"]
        if d["genus"] is None and r["sp"] != "Sin identificar":
            d["genus"] = r["sp"].split()[0]

    counts = Counter(r["sp"] for r in records)
    species_list: list[dict] = []
    for canon, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        if canon == "Sin identificar":
            continue
        legacy = legacy_by_name.get(canon)
        d = derived.get(canon, {})
        if legacy:
            traits = {k: legacy.get(k) for k in ("origin", "leaf", "growth", "matHeightM", "uses", "uicn", "services")}
            if not traits.get("uses"):
                traits["uses"] = []
            family = legacy.get("family") or d.get("family")
            genus = legacy.get("genus") or d.get("genus") or canon.split()[0]
            form = legacy.get("form") or d.get("form") or "Tree"
            model = legacy.get("model") or bv.slugify(canon)
        else:
            traits = {
                "origin": "Unknown",
                "leaf": None,
                "growth": None,
                "matHeightM": None,
                "uses": [],
                "uicn": None,
                "services": None,
            }
            family = d.get("family")
            genus = d.get("genus") or canon.split()[0]
            form = d.get("form") or "Tree"
            model = bv.slugify(canon)
        species_list.append({
            "name": canon,
            "slug": bv.slugify(canon),
            "model": model,
            "common": common_for(canon, legacy_by_name),
            "family": family,
            "genus": genus,
            "abundance": int(count),
            "origin": traits["origin"] or "Unknown",
            "form": form,
            "leaf": traits["leaf"],
            "growth": traits["growth"],
            "matHeightM": traits["matHeightM"],
            "uses": traits["uses"],
            "uicn": traits["uicn"],
            "services": traits["services"],
        })

    common_by_sp = {s["name"]: s["common"] for s in species_list}
    common_by_sp["Sin identificar"] = "Sin identificar"
    for r in records:
        r["cn"] = common_by_sp.get(r["sp"], r["cn"])

    # Compact columnar dataset for the map / 3D layer
    def dic(values: list[str]):
        uniq: list[str] = []
        idx: dict[str, int] = {}
        out: list[int] = []
        for v in values:
            if v not in idx:
                idx[v] = len(uniq)
                uniq.append(v)
            out.append(idx[v])
        return uniq, out

    sp_dict, sp_arr = dic([r["sp"] for r in records])
    estado_dict, estado_arr = dic([r["estado"] for r in records])
    riesgo_dict, riesgo_arr = dic([r["riesgo"] for r in records])
    empl_dict, empl_arr = dic([r["emplazamiento"] for r in records])
    barrio_dict, barrio_arr = dic([r["barrio"] for r in records])
    compact = {
        "count": len(records),
        "dict": {
            "sp": sp_dict,
            "estado": estado_dict,
            "riesgo": riesgo_dict,
            "empl": empl_dict,
            "barrio": barrio_dict,
        },
        "lat": [round(r["lat"], 6) for r in records],
        "lon": [round(r["lon"], 6) for r in records],
        "sp": sp_arr,
        "h": [r["h"] for r in records],
        "dbh": [r["dbh"] for r in records],
        "trunk": [r["trunk"] for r in records],
        "estado": estado_arr,
        "riesgo": riesgo_arr,
        "empl": empl_arr,
        "barrio": barrio_arr,
    }

    def target_total():
        return len(records)

    # Unified stats
    identified_count = sum(1 for r in records if r["sp"] != "Sin identificar")
    unidentified_count = target_total() - identified_count
    heights = [r["h"] for r in records if isinstance(r["h"], (int, float))]
    dbhs = [r["dbh"] for r in records if isinstance(r["dbh"], (int, float))]
    coords = Counter((round(r["lat"], 6), round(r["lon"], 6)) for r in records)
    form_by_sp = {s["name"]: s["form"] for s in species_list}
    forms = Counter(form_by_sp.get(r["sp"], "Tree") for r in records)
    estado_counter = Counter(r["estado"] or "Sin dato" for r in records)
    riesgo_counter = Counter(r["riesgo"] or "sin_dato" for r in records)
    empl_counter = Counter(r["emplazamiento"] or "Sin dato" for r in records)
    stats = {
        "fuente": "Censo total de Arbolado Abierto BAQ",
        "individuals": target_total(),
        "identified": identified_count,
        "unidentified": unidentified_count,
        "species": len(species_list),
        "genera": len({s["genus"] for s in species_list if s["genus"]}),
        "families": len({s["family"] for s in species_list if s["family"]}),
        "native": sum(1 for s in species_list if s["origin"] == "Native"),
        "exotic": sum(1 for s in species_list if s["origin"] == "Exotic"),
        "forms": dict(forms),
        "estado": dict(estado_counter),
        "riesgo": dict(riesgo_counter),
        "emplazamiento": dict(empl_counter),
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
            "grupos": sum(1 for v in coords.values() if v > 1),
            "arboles": sum(v for v in coords.values() if v > 1),
            "maxGrupo": max(coords.values()) if coords else 0,
        },
        "fuentes": {
            "barrio_abajo_2023": sum(1 for r in records if r["source"] == "barrio_abajo_2023"),
            "barranquilla_verde_2026": sum(1 for r in records if r["source"] == "barranquilla_verde_2026"),
        },
        "topSpecies": [
            {"name": s["name"], "common": s["common"], "count": s["abundance"], "form": s["form"]}
            for s in species_list[:12]
        ],
    }

    # Coverage enclosure + gradient mask from the full unified cloud (robust to isolated outliers)
    all_points = [bv.to_m(r["lon"], r["lat"]) for r in records]
    enclosure_m, dropped = bv.coverage_enclosure(all_points)
    mask_nodes = bv.write_gradient_mask(enclosure_m, MASK_OUT)
    area_ha = round(enclosure_m.area / 10000, 1)

    meta = {
        "nombre": "Censo total de Arbolado Abierto BAQ",
        "descripcion": "Registro unificado de árboles urbanos de Barranquilla: censo Barrio Abajo 2023 + censo Barranquilla Verde Fases 1 y 2 (2026-10).",
        "fuentes": [
            {
                "nombre": "Censo Barrio Abajo 2023",
                "referencia": "genbiodiv/BarrioAbajoTrees_v4",
                "url": "https://github.com/genbiodiv/BarrioAbajoTrees_v4",
                "registros": 1256,
            },
            {
                "nombre": "Censo arbóreo Barranquilla Verde 2026 (Fases 1 y 2)",
                "referencia": "EPA Barranquilla Verde - Observatorio Ambiental",
                "url": "https://observatorio.barranquillaverde.gov.co/maps",
                "registros": 38156,
            },
        ],
        "generado": date.today().isoformat(),
        "fasesBarranquillaVerde": phase_info,
        "conteos": {
            "total": target_total(),
            "identificados": identified_count,
            "sinIdentificar": unidentified_count,
            "especies": len(species_list),
        },
        "cobertura": {
            "areaHa": area_ha,
            "puntosAtipicosExcluidos": dropped,
            "partes": len(enclosure_m.geoms) if enclosure_m.geom_type == "MultiPolygon" else 1,
            "archivoMascara": "context/mask_fuera_cobertura.geojson",
        },
        "archivos": {
            "trees": "public/censo/trees.json",
            "species": "public/censo/species.json",
            "stats": "public/censo/stats.json",
            "meta": "public/censo/meta.json",
        },
    }

    def write_json(name: str, obj):
        text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        (OUT / name).write_text(text, encoding="utf-8")
        print(f"  {name:20s} {len(text) / 1024:8.1f} KB")

    print(f"Registro unificado: {len(records)} árboles; identificados {identified_count}; sin identificar {unidentified_count}")
    print(f"Catálogo: {len(species_list)} especies; área cobertura {area_ha} ha; atípicos excluidos {dropped}; máscara {mask_nodes} nodos")
    write_json("trees.json", compact)
    write_json("species.json", {"species": species_list})
    write_json("stats.json", stats)
    write_json("meta.json", meta)

    # Full normalized JSONL as input for future DB/D1/WASM experiments (not served by the app)
    jsonl = PROCESSED / "arbolado_abierto.jsonl"
    with jsonl.open("w", encoding="utf-8") as fh:
        for r in records:
            fh.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"  jsonl               {jsonl.stat().st_size / 1024:8.1f} KB ({jsonl.name})")

    # Validation gates
    assert compact["count"] == len(records)
    assert len(compact["lat"]) == len(compact["lon"]) == len(compact["sp"]) == len(records)
    assert sum(s["abundance"] for s in species_list) == identified_count
    assert all(s["common"] and s["form"] and s["family"] and s["genus"] for s in species_list)
    assert all(r["cn"] for r in records)
    assert all(r["sp"] in common_by_sp for r in records)
    assert len({r["id"] for r in records}) == len(records)
    assert MASK_OUT.exists()
    print("OK validaciones")


if __name__ == "__main__":
    main()
